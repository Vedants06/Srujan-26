"""M3 done checks (PRD §18). Usage: python check_m3.py -> PASS/FAIL per check, exit 1 on any failure.
Runs the real app in-process against a throwaway SQLite file seeded with the 30-day history."""
import os
import sys
import tempfile
import time

os.environ["DATABASE_URL"] = ""
os.environ["SQLITE_PATH"] = os.path.join(tempfile.mkdtemp(), "check.db")
sys.stdout.reconfigure(encoding="utf-8")

from fastapi.testclient import TestClient  # noqa: E402

import db  # noqa: E402
import network as N  # noqa: E402
from app import app  # noqa: E402
from seed import seed  # noqa: E402
import notify  # noqa: E402

notify.disable()                                   # never message a real phone from the checks (after .env loads)

failed = []


def check(name, ok, detail=""):
    print(f"{'PASS' if ok else 'FAIL'}  {name}  {detail}")
    if not ok:
        failed.append(name)


def until(ws, pred, timeout):
    """Read live messages until pred(msg) is true; -> (msg or None, seconds waited)."""
    t0 = time.time()
    while time.time() - t0 < timeout:
        m = ws.receive_json()
        if pred(m):
            return m, time.time() - t0
    return None, time.time() - t0


def settle():
    """Wait for the background writer to finish its queue (it batches ~1 s)."""
    time.sleep(0.2)
    import app as A
    A.twin.writer.idle.wait(10)


seed(db.connect())
KEYS = {"sim_time", "speed", "readings", "valves", "pump", "new_alerts", "new_actions", "open_alerts", "faults", "totals"}

with TestClient(app) as c:
    net = c.get("/api/network").json()
    check("GET /api/network", len(net["buildings"]) == 6 and len(net["sensors"]) == 30)

    with c.websocket_connect("/ws/live") as ws:
        ws.receive_json()                                            # snapshot on connect
        t0, n = time.time(), 0
        while time.time() - t0 < 1.0:
            m = ws.receive_json()
            n += 1
        check("WebSocket: capped updates at 12x, contract shape", 7 <= n <= 11 and KEYS <= set(m) and len(m["readings"]) == 30,
              f"{n} msgs/s")
        c.post("/api/sim", json=dict(speed=60))
        ws.receive_json()
        t0, n = time.time(), 0
        while time.time() - t0 < 1.0:
            ws.receive_json()
            n += 1
        check("WebSocket remains capped at 60x", 7 <= n <= 11, f"{n} msgs/s")
        c.post("/api/sim", json=dict(speed=12))
        st = c.get("/api/state").json()
        check("GET /api/state = latest tick", KEYS <= set(st))

        t0 = time.time()
        f = c.post("/api/inject", json=dict(type="burst", target="ZA")).json()
        m, waited = until(ws, lambda m: any(a["type"] == "burst" for a in m["new_alerts"]), 5)
        burst_s = time.time() - t0
        check("inject burst -> alert on the WebSocket in < 5 s", m is not None, f"{burst_s:.2f}s")
        check("...with V-A closed and the action in the same message",
              m is not None and m["valves"]["V-A"] == "CLOSED" and m["new_actions"][0]["target"] == "V-A")
        aid = m["new_alerts"][0]["id"] if m else None

        settle()
        det = c.get(f"/api/alerts/{aid}").json()
        check("GET /api/alerts/{id} has the triggering history from the DB",
              det.get("history") and len(det["history"]["Z1"]) > 20 and det["actions"], f"{len(det.get('history', {}).get('Z1', []))} Z1 points")
        check("GET /api/alerts lists it", c.get("/api/alerts").json()[0]["id"] == aid)
        check("GET /api/faults shows the active burst", c.get("/api/faults").json()["active"][0]["id"] == f["id"])

        c.post("/api/valves/V-B", json=dict(state="CLOSED"))
        m, _ = until(ws, lambda m: m["valves"].get("V-B") == "CLOSED" and m["readings"], 3)
        check("manual valve close -> zone B flow 0", m is not None and m["readings"]["Z2"] == 0)

        c.post("/api/reset")
        m, _ = until(ws, lambda m: not m["open_alerts"] and all(v == "OPEN" for v in m["valves"].values()), 3)
        check("POST /api/reset -> clean state without restart", m is not None and not c.get("/api/alerts").json()
              and not c.get("/api/faults").json()["all"])
        settle()
        conn = db.connect()
        live = conn.execute("SELECT COUNT(*) FROM readings WHERE ts >= ?", (N.LIVE_START.isoformat(),)).fetchone()[0]
        hist = conn.execute("SELECT COUNT(*) FROM readings WHERE ts < ?", (N.LIVE_START.isoformat(),)).fetchone()[0]
        alerts_left = conn.execute("SELECT COUNT(*) FROM alerts").fetchone()[0]
        check("reset wipes live rows and alerts, keeps the 30-day history",
              hist == N.HISTORY_TICKS * 30 and alerts_left == 0 and live < 30 * 60, f"history {hist}, live {live}, alerts {alerts_left}")

        c.post("/api/inject", json=dict(type="tap_left_open", target="1", magnitude=8))
        t0 = time.time()
        r = c.post("/api/sim", json=dict(jump_to="02:30")).json()
        jump_s = time.time() - t0
        check("jump_to 02:30 lands on 02:30, fast", r["sim_time"].endswith("02:30:00") and jump_s < 5, f"{r['sim_time']} in {jump_s:.1f}s")
        check("...and the night leak was caught on the way",
              any(a["type"] == "night_flow" and a["location"] == "1" for a in c.get("/api/alerts").json()))

        settle()
        h = c.get("/api/readings", params=dict(sensor="M0,C1", res=60)).json()
        check("GET /api/readings last 24 h hourly, 2 sensors", 20 <= len(h["M0"]) <= 25 and len(h["C1"]) == len(h["M0"]),
              f"{len(h['M0'])} buckets")
        h = c.get("/api/readings", params=dict(sensor="L3", frm=N.START.isoformat(), to=N.LIVE_START.isoformat(), res=60)).json()
        check("GET /api/readings 30-day history hourly (to is inclusive)", len(h["L3"]) in (720, 721), f"{len(h['L3'])} buckets")

        check("GET /api/score 404 before any benchmark", c.get("/api/score").status_code == 404)
        db.insert_benchmark(db.connect(), "2026-12-18T00:00:00", dict(precision=1.0))
        check("GET /api/score returns the latest run", c.get("/api/score").json().get("precision") == 1.0)

        bad = [c.post("/api/inject", json=dict(type="nope")).status_code,
               c.post("/api/inject", json=dict(type="leak", target="XX")).status_code,
               c.post("/api/sim", json=dict(speed=1000)).status_code,
               c.post("/api/sim", json=dict(jump_to="xx")).status_code,
               c.post("/api/valves/V-9", json=dict(state="OPEN")).status_code,
               c.get("/api/readings", params=dict(sensor="ZZ")).status_code,
               c.get("/api/alerts/9999").status_code]
        check("bad requests -> 4xx, never a crash", all(400 <= s < 500 for s in bad), bad)

        c.post("/api/sim", json=dict(paused=True))
        ws.receive_json()
        t0 = c.get("/api/state").json()["sim_time"]
        time.sleep(0.5)
        check("pause stops the clock", c.get("/api/state").json()["sim_time"] == t0)

print(f"\n{'ALL PASS' if not failed else f'{len(failed)} FAILED: {failed}'}")
sys.exit(1 if failed else 0)
