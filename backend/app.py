"""Live API (PRD §10–11, CONTRACT.md). Run from backend/:  uvicorn app:app --port 8000

The simulator and the brain run inside this process. One asyncio task ticks them and pushes each tick
to every WebSocket client. A background thread writes readings, alerts, actions and faults to the DB
in ~1 s batches, so a slow network never slows the twin down.
"""
import asyncio
import copy
import os
import queue
import threading
import time
import traceback
from collections import deque
from contextlib import asynccontextmanager
from datetime import datetime, timedelta

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

os.environ.setdefault("PUMP_SCHEDULE", "1")   # the live app runs the timed pump; network.py reads this to size the tanks (before anything imports it)
import db
import network as N
import notify
from brain import TARIFF_PER_KL, Brain, public

# Frames pushed to browsers per second. The sim still ticks at speed.
PUSH_HZ = 10
from insights import Insights
from simulator import Simulator
from quality import QualityStation

FLUSH_S = 1.0
RECENT_TICKS = 24 * 60 // N.DT_MIN
MIN_SPEED, MAX_SPEED = 0.5, 120.0           # ticks per real second


def iso(d):
    return d.isoformat() if d else None


def fault_json(f):
    return {**f, "start": iso(f["start"]), "end": iso(f["end"])}


def action_json(a):
    return {**a, "ts": iso(a["ts"])}


class Writer(threading.Thread):
    """Owns its own DB connection and writes queued jobs in order, batched about once a second."""

    def __init__(self):
        super().__init__(daemon=True)
        self.q = queue.Queue()
        self.idle = threading.Event()

    def run(self):
        conn = None
        while True:
            jobs = [self.q.get()]
            self.idle.clear()
            time.sleep(FLUSH_S)
            while not self.q.empty():
                jobs.append(self.q.get_nowait())
            try:
                conn = conn or db.connect()
                buf = dict(rows=[], alerts={}, actions=[], faults={}, quality=[])
                for kind, x in jobs:
                    if kind == "reset":
                        self._flush(conn, buf)
                        db.delete_live(conn, x)
                    elif kind in ("rows", "quality"):
                        buf[kind] += x
                    elif kind == "actions":
                        buf["actions"] += x
                    else:                                  # alerts / faults: keep the latest version of each id
                        buf[kind].update({i["id"]: i for i in x})
                self._flush(conn, buf)
            except Exception:                              # never kill the writer; reconnect next round
                traceback.print_exc()
                if conn is not None:
                    try:
                        conn.rollback()
                    finally:
                        conn.close()
                conn = None
            if self.q.empty():
                self.idle.set()

    @staticmethod
    def _flush(conn, buf):
        if buf["quality"]:
            db.insert_quality(conn, buf["quality"])
        if buf["rows"]:
            db.insert_readings(conn, buf["rows"])
        if buf["alerts"]:
            db.upsert_alerts(conn, list(buf["alerts"].values()))
        if buf["actions"]:
            db.insert_actions(conn, buf["actions"])
        if buf["faults"]:
            db.insert_faults(conn, list(buf["faults"].values()))
        for v in buf.values():
            v.clear()


class Twin:
    def __init__(self):
        sim = Simulator()
        brain, ins = Brain(sim), Insights()
        recent = deque(maxlen=RECENT_TICKS)                # last 24 h in memory: instant charts, no DB lag
        while sim.t < N.LIVE_START:                        # same seed as seed.py -> matches the DB history
            ts, r = sim.step()
            brain.observe(ts, r)
            ins.observe(ts, r, brain)
            recent.append((ts, r))
        self.warm = (sim, brain, ins, recent)
        self.clients = set()
        self.writer = Writer()
        self.writer.start()
        self._rconn, self._rlock = None, threading.Lock()
        self.reset()

    def reset(self):
        self.sim, self.brain, self.ins, self.recent = copy.deepcopy(self.warm)
        self.quality = QualityStation()
        self.sim.quality_open = True
        self.community_notice, self._qvalve = None, "OPEN"
        self.sim.schedule = os.environ.get("PUMP_SCHEDULE", "1") != "0"   # live run: the pump only supplies in the timed windows (PUMP_SCHEDULE=0 turns the timetable off)
        self.sim.set_pump(self.sim.pump_enabled)
        self.speed, self.paused = 2.0, False     # ticks per real second: one tick is 5 simulated minutes, so 2 = a day in 2.4 minutes (12 was an hour per second, too fast to read)
        self.pending_alerts, self.pending_actions = [], []
        self.writer.q.put(("reset", N.LIVE_START.isoformat()))
        self.last = self.message(self.sim.t, self.recent[-1][1], [], [])

    def refresh_physics(self):
        """Recompute delivery after a command without consuming water or time.
        A copy provides the next instantaneous flows; keep current stored volumes.
        Sensor history remains measured, not rewritten with synthetic samples.
        """
        preview = copy.deepcopy(self.sim)
        preview.step()
        physical = dict(preview.truth['true'])
        for b in N.BUILDINGS:
            physical['L' + b['id']] = 100 * self.sim.level[b['id']] / b['tank_l']
        self.sim.truth = {**preview.truth, 'true': physical}
        previous = self.last
        self.last = self.message(datetime.fromisoformat(previous['sim_time']), previous['readings'], [], [])

    def repair_fault(self, f):
        """Clear matching incident state and release only its automatic controls."""
        related = [x for x in self.sim.active if x['target'] == f['target'] and x['type'] == f['type']]
        if related:
            return
        types = {'tap_left_open': {'night_flow', 'waste'}}.get(f['type'], {f['type']})
        repaired = [a for a in list(self.brain.open.values()) if a['location'] == f['target'] and a['type'] in types]
        for a in repaired:
            self.brain.resolve(a['id'])
            a['end'] = self.sim.t
            self.writer.q.put(('alerts', [public(a)]))
        repaired_ids = {a['id'] for a in repaired}
        for control, owner in list(self.sim.auto_controls.items()):
            if owner not in repaired_ids and any(a['id'] == owner for a in self.brain.open.values()):
                continue
            # Do not reopen through another active damaging/overflow fault.
            if control == 'P1':
                blocked = any(x['type'] in ('burst', 'leak') for x in self.sim.active)
            else:
                zone = next((k for k, z in N.ZONES.items() if z['valve'] == control), None)
                targets = ({N.ZONES[zone]['pipe']} | {b['pipe'] for b in N.BUILDINGS if b['zone'] == zone} | {b['id'] for b in N.BUILDINGS if b['zone'] == zone}) if zone else {b[k] for b in N.BUILDINGS if b['valve'] == control for k in ('pipe', 'id')}
                blocked = any(x['target'] in targets and x['type'] in ('burst', 'leak', 'overflow') for x in self.sim.active)
            if not blocked:
                self.sim.set_pump(True) if control == 'P1' else self.sim.set_valve(control, 'OPEN')
                self.manual_action('start_pump' if control == 'P1' else 'open_valve', control)
        # Old balance windows must not carry a repaired fault into a new alert.
        self.brain._forget_recent()

    def notify_community(self, ts):
        """The source-water check shut (or reopened) the V-Q valve: tell the community, in each person's language."""
        snap = self.quality.snapshot()
        if snap["valve"] == self._qvalve:
            return
        self._qvalve = snap["valve"]
        kind = "notice" if snap["valve"] == "CLOSED" else "clear"
        text = notify.quality_notice(kind, snap, ts)
        self.community_notice = dict(kind=kind, ts=ts, text=text)

    # ---- ticking ---------------------------------------------------------
    def tick(self):
        self.quality.step(iso(self.sim.t))
        self.sim.quality_open = self.quality.valve == "OPEN"
        self.notify_community(iso(self.sim.t))
        expired = [f for f in self.sim.active if f['end'] and self.sim.t >= f['end']]
        for f in expired:
            self.sim.clear(f['id'])
            self.repair_fault(f)
        ts, r = self.sim.step()
        self.writer.q.put(("quality", [(iso(ts), self.quality.snapshot())]))
        new, acts = self.brain.observe(ts, r)
        self.ins.observe(ts, r, self.brain)
        self.recent.append((ts, r))
        for a in new:
            notify.alert({**public(a), "rate": a["rate"]})
        q = self.writer.q
        q.put(("rows", [(ts.isoformat(), k, v) for k, v in r.items()]))
        touched = [public(a) for a in self.brain.alerts if a["end"] == ts]   # open ones + any resolved this tick
        if touched:
            q.put(("alerts", touched))
        if acts:
            q.put(("actions", [dict(a) for a in acts]))
        self.pending_alerts.extend(public(a) for a in new)
        self.pending_actions.extend(action_json(a) for a in acts)
        return ts, r, new, acts

    def inlet_states(self):
        truth = self.sim.truth
        out = {}
        for b in N.BUILDINGS:
            i = b['id']
            isolated = not self.sim.pump_on or not self.sim.quality_open or self.sim.valves[b['valve']] == 'CLOSED' or self.sim.valves[N.ZONES[b['zone']]['valve']] == 'CLOSED'
            filling = truth.get('inflow', {}).get(i, 0) > .01
            float_open = truth.get('float_open', self.sim.float_open).get(i, False)
            out[i] = 'isolated' if isolated else 'refilling' if filling else 'tank_supply' if not float_open else 'no_delivery'
        return out

    def message(self, ts, r, new, acts):
        return dict(sim_time=iso(ts), speed=self.speed, paused=self.paused, readings=r,
                    physical_readings={**self.sim.truth.get("true", {}),
                                       **{"B" + i: flow for i, flow in self.sim.truth.get("inflow", {}).items()}},
                    inlets=self.inlet_states(), valves=dict(self.sim.valves), pump="ON" if self.sim.pump_on else "OFF", pump_plan=self.pump_plan(ts), community_notice=self.community_notice,
                    new_alerts=[public(a) for a in new], new_actions=[action_json(a) for a in acts],
                    open_alerts=[public(a) for a in self.brain.open.values()],
                    quality={k: v for k, v in self.quality.snapshot().items() if k != "history"}, faults=[fault_json(f) for f in self.sim.active], totals=self.totals(), supply=self.supply())

    def pump_plan(self, ts=None):
        """The pump timetable: the windows, whether it is following them, and when it next switches (simulation time)."""
        ts = ts or self.sim.t
        mins, on = N.next_supply_change(ts)
        return dict(scheduled=self.sim.schedule, windows=[f"{a[0]:02d}:{a[1]:02d}-{b[0]:02d}:{b[1]:02d}" for a, b in N.SUPPLY_WINDOWS],
                    in_window=N.in_supply_window(ts), next_change_min=mins, next_is_on=on)

    def supply(self):
        return dict(limit=self.sim.supply_limit, fair=self.sim.fair, index=self.ins.supply_index())

    def totals(self):
        lost = sum(a["litres_lost"] for a in self.brain.alerts)
        return dict(litres_lost=round(lost), rupees_lost=round(lost / 1000 * TARIFF_PER_KL, 2),
                    litres_saved=sum(x["saved_l"] for x in self.brain.actions))

    async def broadcast(self, msg):
        self.last = msg
        for ws in list(self.clients):
            try:
                await asyncio.wait_for(ws.send_json(msg), timeout=0.25)
            except Exception:
                self.clients.discard(ws)

    async def loop(self):
        while True:
            if self.paused:
                await asyncio.sleep(0.05)
                continue
            t0 = time.perf_counter()
            self.last = self.message(*self.tick())
            await asyncio.sleep(max(0.0, 1 / self.speed - (time.perf_counter() - t0)))

    async def broadcaster(self):
        """A fixed-rate transport, independent of ticks. Never discard one-off events."""
        while True:
            await asyncio.sleep(1 / PUSH_HZ)
            msg = {**self.last, "speed": self.speed, "paused": self.paused,
                   "new_alerts": self.pending_alerts, "new_actions": self.pending_actions}
            self.pending_alerts, self.pending_actions = [], []
            await self.broadcast(msg)

    def jump(self, hhmm):
        """Fast-forward to the next HH:MM with the brain watching every tick (no gaps)."""
        h, m = map(int, hhmm.split(":"))
        target = self.sim.t.replace(hour=h, minute=m - m % N.DT_MIN)
        if target <= self.sim.t:
            target += timedelta(days=1)
        new_all, acts_all, ts, r = [], [], self.sim.t, {}
        while self.sim.t < target:
            ts, r, new, acts = self.tick()
            new_all += new
            acts_all += acts
        return self.message(ts, r, new_all, acts_all)

    def manual_action(self, action, target):
        b = self.brain
        act = dict(id=b._ids[1], ts=self.sim.t, alert_id=None, action=action, target=target, saved_l=0)
        b._ids[1] += 1
        b.actions.append(act)
        self.writer.q.put(("actions", [dict(act)]))
        return act

    def nrw(self):
        """Non-revenue water over the last 24 h in memory: water pumped in that was neither used at a tap
        nor is still sitting in a tank. Covers every pipe (trunk, zones, service pipes) and tank overflow."""
        bids = [b["id"] for b in N.BUILDINGS]
        # A meter the brain has flagged as faulty can't be trusted: count that building from its inlet meter
        # instead (so its own pipe and tank count as balanced) rather than turn a stuck meter into "lost water".
        bad = set()
        for a in self.brain.open.values():
            if a["type"] == "sensor_fault":
                bad |= {a["location"], *a.get("sensors", [])} & set(N.SENSOR_BY_ID)
        main = "M0" if "M0" not in bad else None
        need = ([main] if main else ["Z1", "Z2"]) + ["B" + i for i in bids] + \
               [k for i in bids for k in ("C" + i, "L" + i) if k not in bad]
        rows = [(ts, r) for ts, r in list(self.recent) if all(r.get(k) is not None for k in need)]
        if len(rows) < 2:
            return dict(hours=0, input_l=0, used_l=0, storage_l=0, nrw_l=0, nrw_pct=None, now_lpm=None, hourly=[],
                        excluded=sorted(bad))
        dt, tank = N.DT_MIN, {b["id"]: b["tank_l"] for b in N.BUILDINGS}
        inp = used = store = 0.0
        hourly, now = {}, 0.0

        def building(i, r0, r1):
            """(used, stored) litres this tick for building i, from whichever of its meters are trusted."""
            c_ok, l_ok = "C" + i not in bad, "L" + i not in bad
            ds = (r1["L" + i] - r0["L" + i]) / 100 * tank[i] if l_ok else None
            if c_ok and l_ok:
                return r1["C" + i] * dt, ds
            inlet = r1["B" + i] * dt
            return (inlet - ds, ds) if l_ok else (r1["C" + i] * dt, inlet - r1["C" + i] * dt) if c_ok else (inlet, 0.0)

        for (_, r0), (ts, r1) in zip(rows, rows[1:]):
            i_ = (r1["M0"] if main else r1["Z1"] + r1["Z2"]) * dt
            parts = [building(i, r0, r1) for i in bids]
            u_ = sum(p[0] for p in parts)
            s_ = sum(p[1] for p in parts)
            inp, used, store = inp + i_, used + u_, store + s_
            h = ts.replace(minute=0).isoformat()
            hourly.setdefault(h, []).append((i_ - u_ - s_) / dt)
        tail = [v for vs in list(hourly.values())[-2:] for v in vs][-12:]     # last hour: tank-level noise cancels out
        now = max(0.0, sum(tail) / len(tail)) if tail else 0.0
        lost = max(0.0, inp - used - store)
        return dict(hours=round((rows[-1][0] - rows[0][0]).total_seconds() / 3600, 1), input_l=round(inp),
                    used_l=round(used), storage_l=round(store), nrw_l=round(lost),
                    nrw_pct=round(100 * lost / inp, 1) if inp > 0 else None, now_lpm=round(now, 1),
                    rupees_per_day=round(lost / 1000 * TARIFF_PER_KL * 24 / max(1.0, (rows[-1][0] - rows[0][0]).total_seconds() / 3600), 2),
                    hourly=[dict(ts=h, lpm=round(max(0.0, sum(v) / len(v)), 1)) for h, v in hourly.items()],
                    excluded=sorted(bad))

    @staticmethod
    def project_supply(base, limit, hours=24):
        """What-if for a supply shortage: run copies of the simulator for `hours` with no limit, with the limit
        and nearest-first delivery, and with the limit shared fairly. Same random demand in all three runs.
        Returns each building's water used as a share of what it would use with no limit."""
        # Only the shortage is under test: drop other faults and reopen valves, so a burst or an overflow
        # earlier in the demo doesn't decide which building looks worst served.
        base.active = [f for f in base.active if f["type"] == "supply_cut"]
        base.valves = {v: "OPEN" for v in base.valves}
        base.pump_enabled, base.pump_on, base.schedule = True, True, False   # the shortage what-if is about water volume, not the timetable

        def run(lim, fair):
            s = copy.deepcopy(base)
            s.supply_limit, s.fair = lim, fair
            tot = {b["id"]: 0.0 for b in N.BUILDINGS}
            for _ in range(hours * 60 // N.DT_MIN):
                _, r = s.step()
                for i in tot:
                    tot[i] += r["C" + i] or 0.0
            return tot
        ref, unfair, fair = run(None, False), run(limit, False), run(limit, True)

        def share(t):
            return {i: round(min(1.0, t[i] / ref[i]), 3) if ref[i] > 0 else None for i in ref}
        return dict(limit=limit, hours=hours, unfair=share(unfair), fair=share(fair))

    def history(self, ids, frm, to):
        """Readings for `ids` between frm..to (ISO). From memory when the window is in the last 24 h, else the DB."""
        snap = list(self.recent)                           # one C-level copy: safe while the twin keeps ticking
        if snap and frm >= snap[0][0].isoformat():
            return {i: [(ts.isoformat(), r[i]) for ts, r in snap if frm <= ts.isoformat() <= to] for i in ids}
        return self.read(db.read_readings, ids, frm, to)

    # ---- DB reads (shared connection, one at a time) -----------------------
    def read(self, fn, *args):
        with self._rlock:
            for attempt in (1, 2):
                try:
                    self._rconn = self._rconn or db.connect()
                    return fn(self._rconn, *args)
                except Exception:
                    self._rconn = None                     # dropped Neon connection: reconnect once
                    if attempt == 2:
                        raise


twin: Twin = None


@asynccontextmanager
async def lifespan(_):
    global twin
    twin = Twin()
    print("phone alerts:", ", ".join(notify.channels()) or "off (no Telegram/WhatsApp settings in .env)", flush=True)
    task = asyncio.create_task(twin.loop())
    broadcaster = asyncio.create_task(twin.broadcaster())
    try:
        yield
    finally:
        task.cancel()
        broadcaster.cancel()
        await asyncio.gather(task, broadcaster, return_exceptions=True)


app = FastAPI(title="PureIT", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


# ---- request bodies ----------------------------------------------------------
class InjectReq(BaseModel):
    type: str
    target: str | None = None
    magnitude: float | None = None
    duration_min: float | None = None
    kind: str | None = None


class ValveReq(BaseModel):
    state: str


class PumpReq(BaseModel):
    on: bool | None = None
    schedule: bool | None = None


class SupplyReq(BaseModel):
    limit: float | None = None        # fraction of campus average demand; null = no limit
    fair: bool | None = None


class SimReq(BaseModel):
    speed: float | None = None
    paused: bool | None = None
    jump_to: str | None = None


# ---- live ---------------------------------------------------------------------
@app.websocket("/ws/live")
async def ws_live(ws: WebSocket):
    await ws.accept()
    twin.clients.add(ws)
    await ws.send_json(twin.last)
    try:
        while True:
            await ws.receive_text()                        # we don't expect messages; this notices disconnects
    except WebSocketDisconnect:
        twin.clients.discard(ws)


@app.get("/api/network")
async def network():
    return N.layout()


@app.get("/api/state")
async def state():
    return twin.last


# ---- history ------------------------------------------------------------------
@app.get("/api/readings")
async def readings(sensor: str, frm: str | None = None, to: str | None = None, res: int | None = None):
    """History for one or more sensors (comma-separated). Default: last 24 sim-hours. res = bucket minutes."""
    ids = sensor.split(",")
    if bad := [s for s in ids if s not in N.SENSOR_BY_ID]:
        raise HTTPException(404, f"unknown sensor {bad}")
    to = to or twin.sim.t.isoformat()
    frm = frm or (datetime.fromisoformat(to) - timedelta(hours=24)).isoformat()
    data = await asyncio.to_thread(twin.history, ids, frm, to)
    if res and res > N.DT_MIN:                             # average into res-minute buckets
        for sid, rows in data.items():
            b = {}
            for ts, v in rows:
                if v is not None:
                    d = datetime.fromisoformat(ts)
                    k = d - timedelta(minutes=(d.hour * 60 + d.minute) % res)    # res should divide a day
                    b.setdefault(k, []).append(v)
            data[sid] = [(k.isoformat(), round(sum(v) / len(v), 3)) for k, v in sorted(b.items())]
    return {sid: [dict(ts=t, value=v) for t, v in rows] for sid, rows in data.items()}


@app.get("/api/alerts")
async def alerts(status: str | None = None):
    out = [public(a) for a in reversed(twin.brain.alerts) if a["start"] >= N.LIVE_START]
    return [a for a in out if status is None or a["status"] == status]


@app.get("/api/alerts/{alert_id}")
async def alert(alert_id: int):
    a = next((a for a in twin.brain.alerts if a["id"] == alert_id), None)
    if a is None:
        raise HTTPException(404, "no such alert")
    frm, to = (a["start"] - timedelta(hours=2)).isoformat(), max(a["end"], a["start"] + timedelta(hours=1)).isoformat()
    hist = await asyncio.to_thread(twin.history, a["sensors"], frm, to)
    return {**public(a), "history": {s: [dict(ts=t, value=v) for t, v in rows] for s, rows in hist.items()},
            "actions": [action_json(x) for x in twin.brain.actions if x["alert_id"] == alert_id]}


@app.post("/api/alerts/{alert_id}/resolve")
async def resolve(alert_id: int):
    a = next((a for a in twin.brain.open.values() if a['id'] == alert_id), None)
    if a is None:
        raise HTTPException(404, "no open alert with that id")
    kinds = {'night_flow': {'tap_left_open'}, 'waste': {'tap_left_open'}}.get(a['type'], {a['type']})
    for f in list(twin.sim.active):
        if f['target'] == a['location'] and f['type'] in kinds:
            twin.sim.clear(f['id'])
            twin.writer.q.put(('faults', [dict(f)]))
            twin.repair_fault(f)
    twin.brain.resolve(alert_id)
    twin.writer.q.put(("alerts", [public(a)]))
    twin.refresh_physics()
    return public(a)


@app.get("/api/score")
async def score():
    res = await asyncio.to_thread(twin.read, db.latest_benchmark)
    if res is None:
        raise HTTPException(404, "no benchmark yet: run python benchmark.py")
    return res


# ---- chaos panel & controls -----------------------------------------------------
@app.post("/api/inject")
async def inject(req: InjectReq):
    try:
        f = twin.sim.inject(req.type, req.target, req.magnitude, req.duration_min, req.kind)
    except ValueError as e:
        raise HTTPException(400, str(e))
    twin.writer.q.put(("faults", [dict(f)]))
    twin.refresh_physics()
    return fault_json(f)


@app.get("/api/faults")
async def faults():
    return dict(active=[fault_json(f) for f in twin.sim.active], all=[fault_json(f) for f in twin.sim.log])


@app.post("/api/faults/{fault_id}/clear")
async def clear_fault(fault_id: int):
    f = twin.sim.clear(fault_id)
    if f is None:
        raise HTTPException(404, "no active fault with that id")
    twin.writer.q.put(("faults", [dict(f)]))
    twin.repair_fault(f)
    twin.refresh_physics()
    return fault_json(f)


@app.post("/api/valves/{valve}")
async def valve(valve: str, req: ValveReq):
    try:
        twin.sim.set_valve(valve, req.state)
    except ValueError as e:
        raise HTTPException(400, str(e))
    act = twin.manual_action("open_valve" if req.state == "OPEN" else "close_valve", valve)
    twin.refresh_physics()
    return action_json(act)


@app.post("/api/buildings/{building}/refill")
async def refill_building(building: str):
    b = next((b for b in N.BUILDINGS if b['id'] == building), None)
    if b is None:
        raise HTTPException(404, 'no such building')
    if not twin.sim.pump_on or not twin.sim.quality_open or twin.sim.valves[b['valve']] == 'CLOSED' or twin.sim.valves[N.ZONES[b['zone']]['valve']] == 'CLOSED':
        raise HTTPException(409, 'Open the supply route before requesting refill')
    if 100 * twin.sim.level[building] / b['tank_l'] >= N.FLOAT_CLOSE:
        raise HTTPException(409, 'Tank is at the refill cutoff (95%)')
    twin.sim.float_open[building] = True
    twin.manual_action('request_refill', building)
    twin.refresh_physics()
    return dict(building=building, state=twin.inlet_states()[building])


@app.post("/api/pump")
async def pump(req: PumpReq):
    if req.schedule is not None:
        twin.sim.schedule = req.schedule
        twin.sim.set_pump(twin.sim.pump_enabled)
        twin.refresh_physics()
        if req.on is None:
            return twin.pump_plan()
    if req.on is None:
        raise HTTPException(400, "send on and/or schedule")
    twin.sim.set_pump(req.on)
    act = twin.manual_action("start_pump" if req.on else "stop_pump", N.PUMP["id"])
    twin.refresh_physics()
    return action_json(act)


@app.post("/api/sim")
async def sim_control(req: SimReq):
    if req.speed is not None:
        if not MIN_SPEED <= req.speed <= MAX_SPEED:
            raise HTTPException(400, f"speed must be {MIN_SPEED}-{MAX_SPEED} ticks/s")
        twin.speed = req.speed
    if req.paused is not None:
        twin.paused = req.paused
    if req.jump_to:
        try:
            twin.last = twin.jump(req.jump_to)
        except ValueError:
            raise HTTPException(400, "jump_to must be HH:MM")
    return dict(sim_time=iso(twin.sim.t), speed=twin.speed, paused=twin.paused)


@app.post("/api/reset")
async def reset():
    twin.reset()
    return dict(sim_time=iso(twin.sim.t), speed=twin.speed, paused=twin.paused)


# ---- insights (M4) ----------------------------------------------------------------
@app.get("/api/forecast")
async def forecast(building: str = "campus"):
    if building != "campus" and building not in {b["id"] for b in N.BUILDINGS}:
        raise HTTPException(404, "building must be 'campus' or 1-6")
    f = twin.ins.forecast(building)
    if f is None:
        raise HTTPException(409, "not enough history yet")
    return f


@app.get("/api/ml/demand")
def ml_demand():
    """Next 7 days of water demand per building and for the campus, from the trained model."""
    try:
        from ml_forecast import demand_7d
        return demand_7d()
    except FileNotFoundError:
        raise HTTPException(503, "demand model missing: run python ml_forecast.py")
    except Exception as e:
        raise HTTPException(503, f"demand forecast unavailable: {e}")


@app.get("/api/ml/forecast")
def ml_forecast(points: int = 48):
    """24-hour tank-level forecast per building from the trained model (ml_forecast.py)."""
    try:
        from ml_forecast import forecast_24h
        return forecast_24h(points=max(12, min(points, 96)))
    except FileNotFoundError:
        raise HTTPException(503, "forecast model missing: run python ml_forecast.py")
    except Exception as e:                       # never take the dashboard down for a forecast
        raise HTTPException(503, f"forecast unavailable: {e}")


@app.get("/api/patterns")
async def patterns(days: int = 30):
    p = twin.ins.patterns(max(7, min(days, 60)))
    if p is None:
        raise HTTPException(409, "not enough history yet")
    return p


@app.get("/api/recommendations")
async def recommendations():
    return twin.ins.recommendations(twin.brain, twin.sim)


@app.get("/api/scores")
async def scores():
    return twin.ins.scores(twin.brain)


@app.get("/api/supply")
async def get_supply():
    return twin.supply()


@app.get("/api/supply/compare")
async def supply_compare(limit: float = 0.6, hours: int = 24):
    """Projected share of normal use per building over the next `hours`, without and with fair sharing."""
    if not 0.2 <= limit <= 1.5:
        raise HTTPException(400, "limit must be 0.2-1.5 (share of average demand)")
    base = copy.deepcopy(twin.sim)                     # snapshot here, between ticks; simulate off the event loop
    return await asyncio.to_thread(Twin.project_supply, base, limit, max(1, min(hours, 48)))


@app.get("/api/nrw")
async def nrw():
    """Non-revenue water, last 24 h: {input_l, used_l, storage_l, nrw_l, nrw_pct, now_lpm, rupees_per_day, hourly}."""
    return twin.nrw()


@app.get("/api/nightflow")
async def nightflow():
    """Minimum night flow (02:00-04:00 mean use) per building and campus: last night vs the usual night."""
    return twin.ins.night_flow(twin.brain)


@app.post("/api/supply")
async def set_supply(req: SupplyReq):
    if "limit" in req.model_fields_set:
        if req.limit is not None and not 0.2 <= req.limit <= 1.5:
            raise HTTPException(400, "limit must be 0.2-1.5 (share of average demand) or null")
        twin.sim.supply_limit = req.limit
    if req.fair is not None:
        twin.sim.fair = req.fair
    return twin.supply()


class QualityReq(BaseModel):
    operation: str
    value: str | None = None


@app.get("/api/quality")
async def quality_state():
    return twin.quality.snapshot()


@app.post("/api/quality")
async def quality_control(req: QualityReq):
    try:
        out = twin.quality.command(req.operation, req.value, iso(twin.sim.t))
    except ValueError as e:
        raise HTTPException(400, str(e))
    twin.sim.quality_open = twin.quality.valve == "OPEN"
    twin.notify_community(iso(twin.sim.t))
    # Controls work while paused; readings retain their sample timestamps.
    twin.last = {**twin.last, "quality": {k: v for k, v in out.items() if k != "history"}}
    twin.writer.q.put(("quality", [(iso(twin.sim.t), out)]))
    return out
