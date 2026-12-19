"""Digital-twin simulator (PRD §8.1, S1–S10).

Physics per tick: demand -> tank (float valve) -> inlet flows -> leaks -> meters -> pressure -> noise -> sensor faults.
`rng` draws the same numbers every tick whatever the faults are, so a run with a fault and a run
without one differ ONLY by that fault. Benchmarks and checks rely on this.
"""
import math
import argparse
import random
import time
from datetime import timedelta

import network as N

DEFAULTS = {"leak": 20.0, "burst": 500.0, "tap_left_open": 8.0, "supply_cut": 0.4}
TARGETS = {"leak": N.PIPES, "burst": N.PIPES, "overflow": {b["id"] for b in N.BUILDINGS},
           "tap_left_open": {b["id"] for b in N.BUILDINGS}, "sensor_fault": N.SENSOR_BY_ID, "supply_cut": {None}}
SENSOR_KINDS = {"flatline", "spike", "dropout"}


def demand_shape(kind, hour):
    """Hourly shape, linearly interpolated so curves are smooth at 5-minute ticks."""
    s = N.SHAPES[kind]
    h, frac = int(hour) % 24, hour - int(hour)
    return s[h] * (1 - frac) + s[(h + 1) % 24] * frac


def allocate(req, cap, fair, need=None):
    """Share `cap` L/min between the tanks asking for water.
    Not fair: nearest to the pump first, the tail end gets what is left (how real intermittent supply behaves).
    Fair: in proportion to each building's recent use (`need`, a 1-day average), never more than it asks for,
    so every building ends up with the same share of what it needs."""
    if sum(req.values()) <= cap:
        return dict(req)
    out = {i: 0.0 for i in req}
    if not fair:
        for i in N.SUPPLY_ORDER:
            out[i] = min(req[i], cap)
            cap -= out[i]
        return out
    need = need or {b["id"]: b["mean_lpm"] for b in N.BUILDINGS}
    open_ = {i for i, r in req.items() if r > 0}
    while open_ and cap > 1e-9:
        w = sum(need[i] for i in open_)
        share = {i: cap * need[i] / w for i in open_}
        full = {i for i in open_ if out[i] + share[i] >= req[i]}
        if not full:
            for i in open_:
                out[i] += share[i]
            break
        for i in full:                       # satisfied buildings drop out; their leftover is shared again
            cap -= req[i] - out[i]
            out[i] = req[i]
        open_ -= full
    return out


class Simulator:
    def __init__(self, seed=N.SEED, start=N.START):
        self.rng = random.Random(seed)          # physics + meter noise
        self.frng = random.Random(seed + 1)     # fault randomness only
        self.t = start
        self.level = {b["id"]: 0.6 * b["tank_l"] for b in N.BUILDINGS}
        self.float_open = {b["id"]: True for b in N.BUILDINGS}
        self.valves = {v: "OPEN" for v in N.VALVES}
        self.auto_controls = {}  # control -> alert that owns its automatic isolation
        self.pump_enabled = True                 # the operator's (or the brain's) switch
        self.schedule = False                    # True: the pump also has to be inside a supply window (network.SUPPLY_WINDOWS)
        self.pump_on = True
        self.quality_open = True
        self.supply_limit, self.fair = None, True   # limit = fraction of campus average demand (M4 fair supply)
        self.recent_use = {b["id"]: b["mean_lpm"] for b in N.BUILDINGS}   # 1-day moving average of demand
        self.active, self.log = [], []           # active faults / every fault ever (ground truth)
        self._next_id, self._held = 1, {}
        self.truth = {}                          # hidden physical state of the last tick
        self._new_day()

    def _new_day(self):
        self.dayf = {b["id"]: self.rng.gauss(1, 0.05) for b in N.BUILDINGS}

    # ---- controls -------------------------------------------------------
    def inject(self, type, target=None, magnitude=None, duration_min=None, kind=None):
        if type not in TARGETS:
            raise ValueError(f"unknown fault type {type!r}")
        if target not in TARGETS[type]:
            raise ValueError(f"bad target {target!r} for {type}")
        if type == "sensor_fault" and kind not in SENSOR_KINDS:
            raise ValueError(f"sensor_fault needs kind in {sorted(SENSOR_KINDS)}")
        magnitude = DEFAULTS.get(type) if magnitude is None else float(magnitude)
        if magnitude is not None and (not math.isfinite(magnitude) or magnitude < 0):
            raise ValueError("magnitude must be finite and non-negative")
        if type == "supply_cut" and magnitude > 1:
            raise ValueError("supply cut must be between 0 and 1")
        if duration_min is not None and (not math.isfinite(duration_min) or duration_min <= 0):
            raise ValueError("duration_min must be finite and positive")
        f = dict(id=self._next_id, type=type, target=target, magnitude=magnitude, kind=kind, start=self.t,
                 end=self.t + timedelta(minutes=duration_min) if duration_min else None)
        self._next_id += 1
        if type == "overflow":                     # the float valve sticks open on a tank that is already nearly full, so the overflow shows within the supply window
            self.level[target] = max(self.level[target], 0.97 * next(b["tank_l"] for b in N.BUILDINGS if b["id"] == target))
        self.active.append(f)
        self.log.append(f)
        return f

    def clear(self, fault_id):
        for f in self.active:
            if f["id"] == fault_id:
                f["end"] = self.t
                self.active.remove(f)
                return f

    def set_valve(self, valve, state, owner=None):
        if valve not in self.valves or state not in ("OPEN", "CLOSED"):
            raise ValueError(f"bad valve command {valve} {state}")
        if owner is None:
            self.auto_controls.pop(valve, None)
        if owner is not None and self.valves[valve] != state:
            self.auto_controls[valve] = owner
        self.valves[valve] = state

    def set_pump(self, on, owner=None):
        if owner is None:
            self.auto_controls.pop("P1", None)
        if owner is not None and self.pump_enabled != bool(on):
            self.auto_controls["P1"] = owner
        self.pump_enabled = bool(on)
        self.pump_on = self.pump_enabled and (not self.schedule or N.in_supply_window(self.t))

    # ---- one tick -------------------------------------------------------
    def step(self):
        """Advance one tick. Returns (timestamp, {sensor_id: value or None})."""
        t, dt = self.t, N.DT_MIN
        if self.schedule:                          # the timetable decides; without it pump_on is set directly by set_pump()
            self.pump_on = self.pump_enabled and N.in_supply_window(t)
        if t.hour == 0 and t.minute == 0 and t != N.START:
            self._new_day()
        for f in [f for f in self.active if f["end"] and t >= f["end"]]:
            self.active.remove(f)

        def faults(typ):
            return [f for f in self.active if f["type"] == typ]

        # who is pressurised
        zone_open = {k: self.pump_on and self.quality_open and self.valves[z["valve"]] == "OPEN" for k, z in N.ZONES.items()}
        bldg_open = {b["id"]: zone_open[b["zone"]] and self.valves[b["valve"]] == "OPEN" for b in N.BUILDINGS}
        pipe_open = {"T1": self.pump_on and self.quality_open, **{z["pipe"]: zone_open[k] for k, z in N.ZONES.items()},
                     **{b["pipe"]: bldg_open[b["id"]] for b in N.BUILDINGS}}

        # demand (rng drawn for every building every tick, faults or not)
        hour = t.hour + t.minute / 60
        weekend = t.weekday() >= 5
        want = {}
        for b in N.BUILDINGS:
            base = b["mean_lpm"] * demand_shape(b["type"], hour) * (N.WEEKEND[b["type"]] if weekend else 1)
            want[b["id"]] = base * self.dayf[b["id"]] * max(0.0, self.rng.gauss(1, 0.08))
        for f in faults("tap_left_open"):
            want[f["target"]] += f["magnitude"]
        for i, w in want.items():
            self.recent_use[i] += (w - self.recent_use[i]) / (24 * 60 / N.DT_MIN)

        # float valves and requested inlet
        stuck = {f["target"] for f in faults("overflow")}
        req = {}
        for b in N.BUILDINGS:
            i = b["id"]
            pct = 100 * self.level[i] / b["tank_l"]
            if i in stuck:
                self.float_open[i] = True
            elif pct >= N.FLOAT_CLOSE:
                self.float_open[i] = False
            elif pct <= N.FLOAT_OPEN:
                self.float_open[i] = True
            req[i] = b["fill_lpm"] * (N.SCHED_BOOST if self.schedule else 1) if self.float_open[i] and bldg_open[i] else 0.0

        # leaks only flow while their pipe is pressurised
        leak = {p: 0.0 for p in N.PIPES}
        for f in faults("leak") + faults("burst"):
            if pipe_open[f["target"]]:
                leak[f["target"]] += f["magnitude"]

        # supply available to the tanks. ponytail: leaks are not capped by supply; add a pump curve if that matters.
        cap = N.PUMP_CAP if self.supply_limit is None else self.supply_limit * N.MEAN_DEMAND
        if self.schedule:
            cap *= N.SCHED_BOOST
        for f in faults("supply_cut"):
            cap *= 1 - f["magnitude"]
        # A damaged segment loses delivery capacity as well as leaking. This is
        # a scoped demonstrator model, not a calibrated hydraulic solver: damage
        # consumes a fraction of that segment's design capacity, clamped at zero.
        design = {"T1": sum(b["fill_lpm"] for b in N.BUILDINGS)}
        design.update({z["pipe"]: sum(b["fill_lpm"] for b in N.BUILDINGS if b["zone"] == k)
                       for k, z in N.ZONES.items()})
        design.update({b["pipe"]: b["fill_lpm"] for b in N.BUILDINGS})
        damage = {p: 0.0 for p in N.PIPES}
        for f in faults("leak") + faults("burst"):
            damage[f["target"]] += f["magnitude"]
        delivery = {p: max(0.0, 1 - damage[p] / design[p]) for p in N.PIPES}
        delivered_req = {b["id"]: req[b["id"]] * delivery["T1"] * delivery[N.ZONES[b["zone"]]["pipe"]] * delivery[b["pipe"]]
                         for b in N.BUILDINGS}
        inflow = allocate(delivered_req, cap, self.fair, self.recent_use)

        # tanks
        cons, spill = {}, {}
        for b in N.BUILDINGS:
            i = b["id"]
            avail = self.level[i] + inflow[i] * dt
            used = min(want[i] * dt, avail)          # taps run dry when the tank is empty
            level = avail - used
            spill[i] = max(0.0, level - b["tank_l"]) / dt
            self.level[i] = min(level, b["tank_l"])
            cons[i] = used / dt

        # meters
        true = {}
        for b in N.BUILDINGS:
            i = b["id"]
            true["B" + i] = inflow[i] + leak[b["pipe"]]
            true["C" + i] = cons[i]
            true["L" + i] = 100 * self.level[i] / b["tank_l"]
        for k, z in N.ZONES.items():
            true[z["meter"]] = sum(true["B" + b["id"]] for b in N.BUILDINGS if b["zone"] == k) + leak[z["pipe"]]
        true["M0"] = sum(true[z["meter"]] for z in N.ZONES.values()) + leak["T1"]

        # pressure: P = P_upstream - k * Q^2, zero where the pipe is shut
        p_m0 = max(0.0, (N.P_SOURCE if self.pump_on and self.quality_open else 0.0) - N.K_TRUNK * true["M0"] ** 2)
        true["PR_M0"] = p_m0
        for k, z in N.ZONES.items():
            true["PR_" + z["meter"]] = max(0.0, p_m0 - N.K_ZONE * true[z["meter"]] ** 2) if zone_open[k] else 0.0
        for b in N.BUILDINGS:
            pz = true["PR_" + N.ZONES[b["zone"]]["meter"]]
            true["PR_B" + b["id"]] = max(0.0, pz - N.K_SERVICE * true["B" + b["id"]] ** 2) if bldg_open[b["id"]] else 0.0

        # noise (always drawn, same order) then sensor faults
        out = {}
        for s in N.SENSORS:
            v, g = true[s["id"]], self.rng.gauss(0, 1)
            if s["type"] == "flow":
                v = max(0.0, v * (1 + 0.005 * g))
            elif s["type"] == "level":
                v = min(100.0, max(0.0, v + 0.2 * g))
            else:
                v = max(0.0, v + 0.01 * g)
            out[s["id"]] = round(v, 3)
        for f in faults("sensor_fault"):
            sid = f["target"]
            if f["kind"] == "flatline":
                out[sid] = self._held.setdefault(f["id"], out[sid])
            elif f["kind"] == "spike" and self.frng.random() < 0.3:
                out[sid] = round(out[sid] * self.frng.uniform(3, 6), 3)
            elif f["kind"] == "dropout":
                out[sid] = None

        self.truth = dict(true=true, spill=spill, leak=leak, inflow=inflow, want=want,
                          float_open=dict(self.float_open), valves=dict(self.valves))
        self.t = t + timedelta(minutes=dt)
        return t, out

    def run_until(self, when):
        while self.t < when:
            self.step()


def payloads(ts, readings):
    """MQTT-shaped JSON payloads, one per sensor (CONTRACT.md)."""
    iso = ts.isoformat()
    return [dict(sensor_id=k, type=N.SENSOR_BY_ID[k]["type"], node=N.SENSOR_BY_ID[k]["node"],
                 ts=iso, value=v, unit=N.SENSOR_BY_ID[k]["unit"]) for k, v in readings.items()]


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description="Run the twin live in the terminal.")
    ap.add_argument("--live", action="store_true", help="continue after the 30-day history, printing each tick")
    ap.add_argument("--speed", type=float, default=12, help="ticks per real second")
    ap.add_argument("--ticks", type=int, default=0, help="stop after N ticks (0 = forever)")
    ap.add_argument("--inject", action="append", default=[],
                    help="type:target[:magnitude], e.g. leak:ZA:20  burst:T1  overflow:3  supply_cut::0.5")
    a = ap.parse_args()
    sim = Simulator()
    sim.run_until(N.LIVE_START)
    for spec in a.inject:
        typ, tgt, *mag = spec.split(":") + [None]
        print("injected", sim.inject(typ, tgt or None, mag[0] or None))
    n = 0
    while not a.ticks or n < a.ticks:
        ts, r = sim.step()
        print(f"{ts:%a %H:%M}  M0 {r['M0']:6.1f}  Z1 {r['Z1']:6.1f}  Z2 {r['Z2']:6.1f}  "
              f"PR_M0 {r['PR_M0']:.2f}  tanks " + " ".join(f"{r['L' + b['id']]:5.1f}" for b in N.BUILDINGS))
        n += 1
        if a.live:
            time.sleep(1 / a.speed)
