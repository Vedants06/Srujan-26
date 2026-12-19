"""Read-only feed for the Wokwi ESP32 simulation. Run on its own port and tunnel THIS port, never the main API
(which has the chaos / reset buttons). One line per request, pipe side then water-quality side:
   flow_lpm,pressure_bar,level_pct,valve_open,tds_ppm,turbidity_ntu,temp_c,source_valve_open,sim_time
(level_pct and turbidity_ntu are -1 when the node has no tank / the turbidity sensor has dropped out)
   python signals.py            ->  http://127.0.0.1:8001/signals/B3?key=<SIGNAL_KEY>
"""
import json
import os
import re
import secrets
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

try:
    from dotenv import load_dotenv
    load_dotenv(os.path.join(os.path.dirname(__file__), ".env"))
except ImportError:
    pass

API = os.environ.get("PUREIT_API", "http://127.0.0.1:8000")
KEY = os.environ.get("SIGNAL_KEY") or secrets.token_urlsafe(9)
BUILDING_VALVE = {str(i): f"V-{i}" for i in range(1, 7)}


def ids(node: str):
    """node id -> (flow sensor, pressure sensor, level sensor or None, valve or 'pump')."""
    if m := re.fullmatch(r"B([1-6])", node):
        n = m[1]
        return f"B{n}", f"PR_B{n}", f"L{n}", BUILDING_VALVE[n]
    if node in ("Z1", "Z2"):
        return node, f"PR_{node}", None, "V-A" if node == "Z1" else "V-B"
    if node == "M0":
        return "M0", "PR_M0", None, "pump"
    return None


def get(path):
    with urllib.request.urlopen(API + path, timeout=3) as r:
        return json.load(r)


def line(node):
    s = get("/api/state")
    flow, press, level, valve = ids(node)
    r = s["readings"]
    is_open = s["pump"] == "ON" if valve == "pump" else s["valves"].get(valve) == "OPEN"
    q = s.get("quality") or {}                      # the water-quality station is campus-wide, so every node reports it
    qr = q.get("reading") or {}
    ntu = qr.get("turbidity_ntu")
    return (f'{r.get(flow, 0):.2f},{r.get(press, 0):.3f},{r.get(level, -1) if level else -1:.1f},{int(is_open)},'
            f'{qr.get("tds_ppm", 0):.1f},{-1 if ntu is None else ntu:.2f},{qr.get("temperature_c", 25):.1f},{int(q.get("valve") == "OPEN")},{s["sim_time"]}')


class H(BaseHTTPRequestHandler):
    def do_GET(self):
        u = urlparse(self.path)
        m = re.fullmatch(r"/signals/(\w+)", u.path)
        key = parse_qs(u.query).get("key", [""])[0]
        if not m or not ids(m[1]):
            return self.reply(404, "unknown node")
        if not secrets.compare_digest(key, KEY):
            return self.reply(403, "bad key")
        try:
            self.reply(200, line(m[1]))
        except Exception as e:          # main API down: tell the ESP32 so it falls back to playback
            self.reply(503, f"api unavailable: {e}")

    def reply(self, code, body):
        b = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", "text/plain")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    port = int(os.environ.get("SIGNALS_PORT", "8001"))
    print(f"read-only feed on :{port}   key = {KEY}   (set SIGNAL_KEY in .env to keep it fixed)")
    print(f"try: http://127.0.0.1:{port}/signals/B3?key={KEY}")
    ThreadingHTTPServer(("0.0.0.0", port), H).serve_forever()
