"""Live API (PRD §10–11, CONTRACT.md). Run from backend/:  uvicorn app:app --port 8000

The simulator and the brain run inside this process. One asyncio task ticks them and pushes each tick
to every WebSocket client. A background thread writes readings, alerts, actions and faults to the DB
in ~1 s batches, so a slow network never slows the twin down.
"""
import asyncio
import copy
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
        self.speed, self.paused = 12.0, False
        self.pending_alerts, self.pending_actions = [], []
        self.writer.q.put(("reset", N.LIVE_START.isoformat()))
        self.last = self.message(self.sim.t, self.recent[-1][1], [], [])

    # ---- ticking ---------------------------------------------------------
    def tick(self):
        self.quality.step(iso(self.sim.t))
        self.sim.quality_open = self.quality.valve == "OPEN"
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

    def message(self, ts, r, new, acts):
        return dict(sim_time=iso(ts), speed=self.speed, paused=self.paused, readings=r,
                    valves=dict(self.sim.valves), pump="ON" if self.sim.pump_on else "OFF",
                    new_alerts=[public(a) for a in new], new_actions=[action_json(a) for a in acts],
                    open_alerts=[public(a) for a in self.brain.open.values()],
                    quality={k: v for k, v in self.quality.snapshot().items() if k != "history"}, faults=[fault_json(f) for f in self.sim.active], totals=self.totals(), supply=self.supply())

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


app = FastAPI(title="AquaTwin", lifespan=lifespan)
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
    on: bool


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
    a = twin.brain.resolve(alert_id)
    if a is None:
        raise HTTPException(404, "no open alert with that id")
    twin.writer.q.put(("alerts", [public(a)]))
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
    return fault_json(f)


@app.post("/api/valves/{valve}")
async def valve(valve: str, req: ValveReq):
    try:
        twin.sim.set_valve(valve, req.state)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return action_json(twin.manual_action("open_valve" if req.state == "OPEN" else "close_valve", valve))


@app.post("/api/pump")
async def pump(req: PumpReq):
    twin.sim.set_pump(req.on)
    return action_json(twin.manual_action("start_pump" if req.on else "stop_pump", N.PUMP["id"]))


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
    # Controls work while paused; readings retain their sample timestamps.
    twin.last = {**twin.last, "quality": {k: v for k, v in out.items() if k != "history"}}
    twin.writer.q.put(("quality", [(iso(twin.sim.t), out)]))
    return out
