"""Database: NeonDB (Postgres) when DATABASE_URL is set, else a local SQLite file (PRD N5)."""
import os
import sqlite3
from pathlib import Path

_env = Path(__file__).resolve().parent.parent / ".env"
if _env.exists():                                    # tiny .env loader, no extra dependency
    for line in _env.read_text().splitlines():
        if "=" in line and not line.lstrip().startswith("#"):
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip())

SCHEMA = [
    "DROP TABLE IF EXISTS quality_readings", "DROP TABLE IF EXISTS readings", "DROP TABLE IF EXISTS sensors", "DROP TABLE IF EXISTS faults",
    "DROP TABLE IF EXISTS alerts", "DROP TABLE IF EXISTS actions", "DROP TABLE IF EXISTS benchmark_runs",
    "CREATE TABLE alerts (id INTEGER PRIMARY KEY, type TEXT, severity TEXT, location TEXT, start_ts TIMESTAMP,"
    " end_ts TIMESTAMP, litres_lost REAL, rupees_lost REAL, status TEXT, explanation TEXT, action TEXT, details TEXT)",
    "CREATE TABLE actions (id INTEGER PRIMARY KEY, ts TIMESTAMP, alert_id INTEGER, action TEXT, target TEXT, saved_l REAL)",
    "CREATE TABLE benchmark_runs (id INTEGER PRIMARY KEY, ts TIMESTAMP, results TEXT)",
    "CREATE TABLE sensors (id TEXT PRIMARY KEY, type TEXT, unit TEXT, node TEXT, building TEXT, zone TEXT)",
    "CREATE TABLE readings (ts TIMESTAMP NOT NULL, sensor_id TEXT NOT NULL, value REAL)",
    "CREATE INDEX readings_sensor_ts ON readings (sensor_id, ts)",
    "CREATE TABLE faults (id INTEGER PRIMARY KEY, type TEXT, target TEXT, magnitude REAL, kind TEXT,"
    " start_ts TIMESTAMP, end_ts TIMESTAMP)",
]


def is_pg():
    return bool(os.environ.get("DATABASE_URL")) and not os.environ["DATABASE_URL"].startswith("sqlite:///")


def connect():
    if is_pg():
        import psycopg                               # only needed for NeonDB
        return psycopg.connect(os.environ["DATABASE_URL"])
    url = os.environ.get("DATABASE_URL", "")
    path = url.removeprefix("sqlite:///") if url.startswith("sqlite:///") else os.environ.get("SQLITE_PATH", "aquatwin.db")
    return sqlite3.connect(path, check_same_thread=False)  # we lock it ourselves


def sql(q):
    """Write queries with ? placeholders; Postgres wants %s."""
    return q.replace("?", "%s") if is_pg() else q


def reset_schema(conn):
    cur = conn.cursor()
    for q in SCHEMA:
        cur.execute(q)
    conn.commit()


def insert_sensors(conn, sensors):
    cols = ("id", "type", "unit", "node", "building", "zone")
    conn.cursor().executemany(sql("INSERT INTO sensors VALUES (?,?,?,?,?,?)"),
                              [tuple(s[c] for c in cols) for s in sensors])
    conn.commit()


def insert_readings(conn, rows):
    """rows: iterable of (iso_ts, sensor_id, value). COPY on Postgres: one round-trip over the network."""
    cur = conn.cursor()
    if is_pg():
        with cur.copy("COPY readings (ts, sensor_id, value) FROM STDIN") as cp:
            for r in rows:
                cp.write_row(r)
    else:
        cur.executemany("INSERT INTO readings VALUES (?,?,?)", rows)
    conn.commit()


def upsert_alerts(conn, alerts):
    """Insert or refresh alerts (they grow while open). alerts: brain.public() dicts. One round-trip each step."""
    import json
    cur = conn.cursor()
    cur.executemany(sql("DELETE FROM alerts WHERE id = ?"), [(a["id"],) for a in alerts])
    cur.executemany(sql("INSERT INTO alerts VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"),
                    [(a["id"], a["type"], a["severity"], a["location"], a["start"], a["end"], a["litres_lost"],
                      a["rupees_lost"], a["status"], a["explanation"], a["action"],
                      json.dumps(dict(sensors=a["sensors"], readings=a["readings"], location_name=a["location_name"])))
                     for a in alerts])
    conn.commit()


def insert_actions(conn, actions):
    conn.cursor().executemany(sql("INSERT INTO actions VALUES (?,?,?,?,?,?)"),
                              [(x["id"], x["ts"].isoformat(), x["alert_id"], x["action"], x["target"], x["saved_l"])
                               for x in actions])
    conn.commit()


def insert_benchmark(conn, ts, results):
    import json
    cur = conn.cursor()
    cur.execute("SELECT COALESCE(MAX(id), 0) + 1 FROM benchmark_runs")
    rid = cur.fetchone()[0]
    cur.execute(sql("INSERT INTO benchmark_runs VALUES (?,?,?)"), (rid, ts, json.dumps(results)))
    conn.commit()
    return rid


def insert_faults(conn, faults):
    """Insert or refresh fault labels (end time is set when a fault clears)."""
    conn.cursor().executemany(sql("DELETE FROM faults WHERE id = ?"), [(f["id"],) for f in faults])
    conn.cursor().executemany(
        sql("INSERT INTO faults VALUES (?,?,?,?,?,?,?)"),
        [(f["id"], f["type"], f["target"], f["magnitude"], f["kind"], f["start"].isoformat(),
          f["end"].isoformat() if f["end"] else None) for f in faults])
    conn.commit()


def delete_live(conn, since):
    """Drop everything the live run wrote (reset): readings after the history, and all alerts/actions/faults."""
    cur = conn.cursor()
    cur.execute(sql("DELETE FROM readings WHERE ts >= ?"), (since,))
    cur.execute("CREATE TABLE IF NOT EXISTS quality_readings (ts TIMESTAMP NOT NULL, details TEXT NOT NULL)")
    cur.execute(sql("DELETE FROM quality_readings WHERE ts >= ?"), (since,))
    for t in ("alerts", "actions", "faults"):
        cur.execute(f"DELETE FROM {t}")
    conn.commit()


def read_readings(conn, sensors, frm, to):
    """-> {sensor: [(iso_ts, value), ...]} for several sensors in one round-trip."""
    cur = conn.cursor()
    marks = ",".join("?" * len(sensors))
    cur.execute(sql(f"SELECT sensor_id, ts, value FROM readings WHERE sensor_id IN ({marks}) AND ts >= ? AND ts <= ?"
                    " ORDER BY ts"), (*sensors, frm, to))
    out = {s: [] for s in sensors}
    for sid, ts, v in cur.fetchall():
        out[sid].append((ts if isinstance(ts, str) else ts.isoformat(), v))
    return out


def latest_benchmark(conn):
    import json
    cur = conn.cursor()
    cur.execute("SELECT id, ts, results FROM benchmark_runs ORDER BY id DESC LIMIT 1")
    row = cur.fetchone()
    return None if row is None else dict(id=row[0], ts=str(row[1]), **json.loads(row[2]))


def insert_quality(conn, snapshots):
    """Portable additive migration, also works with existing seeded databases."""
    import json
    cur = conn.cursor()
    cur.execute("CREATE TABLE IF NOT EXISTS quality_readings (ts TIMESTAMP NOT NULL, details TEXT NOT NULL)")
    cur.executemany(sql("INSERT INTO quality_readings VALUES (?,?)"),
                    [(ts, json.dumps({k: v for k, v in snap.items() if k != "history"})) for ts, snap in snapshots])
    conn.commit()
