# Srujan-26

## PureIT — Smart Water Digital Twin (PS03)

Team Sticky Notes · Srujan 2026. See [PRD.md](PRD.md) and [CONTRACT.md](CONTRACT.md).

## What it is

A digital twin of a campus water network: a pump, 2 zones, 6 buildings with rooftop tanks, and 30 virtual IoT sensors (flow, pressure, level). The twin finds leaks **down to the pipe**, catches bursts, overflows, night-time leaks and broken sensors, closes valves by itself, forecasts demand, shares water fairly in a shortage, and alerts on WhatsApp. It's shown in 3D (campus, hardware, data journey) plus a dashboard. Demo script: [DEMO.md](DEMO.md). Build notes: [REVIEW.md](REVIEW.md).

## Run the complete app (recommended)

From the repository root, with Python 3.11+ and Node.js 22+ installed:

```bash
python dev.py
```

This installs the backend dependencies in `.venv`, installs frontend dependencies
if needed, initializes history only for a new database, and starts the API on
port 8000 **before** starting Vite. Keep this terminal running; Ctrl+C stops both.
Open Vite's URL and select **Forecast & actions** for the trained ML forecasts.

`ECONNREFUSED 127.0.0.1:8000` means Vite is running without a reachable API—not
that the ML panel is missing. Stop a frontend-only dev server before using this
launcher. Backend startup errors are shown directly in the terminal.

## Run it manually (2 terminals)

```bash
# 1. backend (Python 3.11)
cd backend
pip install -r requirements.txt
python seed.py                          # once: 30 days of history -> NeonDB (.env) or SQLite
python benchmark.py                     # once: accuracy on 100 unseen faults (dashboard card)
python -m uvicorn app:app --port 8000   # live API + WebSocket; docs at http://127.0.0.1:8000/docs

# 2. frontend (Node 22)
cd frontend
npm install
npm run dev                             # http://localhost:5173  (add ?fps for a frame counter)
```

The app opens on the dashboard. Views: **Dashboard** (tabs: Overview with a live 2D network map, Usage patterns, Forecast & actions, Fair supply, Detection accuracy; plus a printable report, a projector theme and English / हिंदी / मराठी labels) · **Campus** (click a grey sensor box to fly into its hardware) · **Hardware** · **Data journey** · **Water quality**. The **chaos panel** (bottom-left) breaks things on purpose. Click any alert for its full story.

## Checks

```bash
cd backend
python check_m1.py   # simulator: realistic curves, water balance, every fault moves the right meters
python check_m2.py   # brain: 0 false alarms on 30 clean days, right type + place for every fault
python check_m3.py   # API: every endpoint, WebSocket, < 5 s alert, reset, jump
python check_m4.py   # insights: forecast error <= 15%, recommendations, fair supply, phone alerts (never sent)
python demo_check.py # rehearses DEMO.md twice against the running API (run the API with phone alerts off)
```

## ESP32 simulation (Wokwi)
The sensor box runs as firmware in the Wokwi simulator, fed from the twin through a read-only feed (`backend/signals.py`). See `wokwi/README.md`.

## Architecture

```
simulator.py ─tick─► brain.py (7 detectors + auto valves) ─► insights.py (forecast, tips, fair supply)
      ▲                        │                                   │
      └── chaos / valves ── app.py (FastAPI + WebSocket) ──► NeonDB (background writer)   notify.py ─► WhatsApp
                                     │ at most 10 updates/sec (events buffered)
                          frontend: React Three Fiber 3D views + Recharts dashboard
```

## Phone alerts (optional): WhatsApp and Telegram

High and critical alerts go to every channel set in `.env` (see `.env.example`). The server prints `phone alerts: ...` at startup. Test your settings with `python notify.py`, which sends one test alert and prints each service's reply.

### WhatsApp (Meta Cloud API, free test number)

Steps follow Meta's current pages ("WhatsApp Cloud API Get Started" and "Access tokens").

**A. Create the app**
1. Open **https://developers.facebook.com/apps** and click **Create App**.
2. Enter an app name (e.g. `PureIT`) and your email → **Next**.
3. Pick the use case **"Connect with customers through WhatsApp"** → **Next**.
4. Select a business portfolio, or create one (any name).
5. On the "publishing requirements" screen click **Next**, then **Create app**.
6. You land on **Customize use case → Connect on WhatsApp → Quickstart**.

**B. Get the test number and send the first message**
1. On Quickstart click **Start using the API**. This opens **API Setup** (also in the left menu under the WhatsApp use case).
2. If asked, connect a WhatsApp account: pick one from the dropdown or click **Create a WhatsApp Business account**.
3. Click **Generate access token**. This is a temporary token that expires within hours; it's fine for the first test.
4. **From:** pick the test number. Its **Phone number ID** is shown with it on this page → copy it into `WHATSAPP_PHONE_NUMBER_ID`.
5. **To:** open the dropdown and add your own WhatsApp number. WhatsApp sends you a code; enter it to verify. Repeat for each phone that should get alerts.
6. Click **Send message**. You get a "hello world" WhatsApp message. **Reply "hi" to it.** That opens the 24 h window in which our alerts are delivered.

**C. Token that doesn't run out (do this before the demo)**
1. Open **https://business.facebook.com/latest/settings** → **System users** in the sidebar.
2. Click **Add+** → enter a name → role **Admin** → create.
3. Select the new system user → **Assign assets**:
   - your **app** → under *Full control* switch on **Manage app**;
   - your **WhatsApp account** → under *Full control* switch on **Manage WhatsApp Business accounts**;
   - click **Assign assets**.
4. Click **Generate token**, select your app, and choose the **longest expiry offered (never)**.
5. Tick the permissions `business_management`, `whatsapp_business_messaging`, `whatsapp_business_management`. Type "business" in the search box to find them.
6. **Generate token** → copy it into `WHATSAPP_ACCESS_TOKEN`. It's only shown once.

**D. Fill `.env` and test**
```
WHATSAPP_ACCESS_TOKEN=EAAG...
WHATSAPP_PHONE_NUMBER_ID=1234567890
WHATSAPP_TO=919812345678
```
Numbers start with the country code, with no `+` or spaces; separate several numbers with commas. Then run `python notify.py` in `backend/`. You should see `OK graph.facebook.com: {...}` and get a TEST alert on WhatsApp. Restart the server afterwards.

**The alert message: `aquatwin_alert` template, in English, Hindi and Marathi.**

```
🚨 *PureIT water alert*

*Problem:* Pipe burst
*Where:* Zone A pipe
*Severity:* CRITICAL
*Water wasted:* 500 litres/min (about ₹18,000 per day)
*Action taken:* Closed valve V-A automatically
*What to do:* Send the repair team. Reopen the valve only after the repair.

Detected at 10:05. Open the PureIT dashboard for live details.
```

- **Language per phone:** add `:hi` or `:mr` after a number, e.g. `WHATSAPP_TO=919812345678:mr,919898765432:hi,919811111111` (no suffix = English). Every field is translated: problem, place and building names, severity, action, what to do.
- **Template vs plain text:** plain WhatsApp text only arrives within 24 h of your last message to the test number (Meta accepts it, then drops it silently). An **approved template** arrives any time. With `WHATSAPP_TEMPLATE=aquatwin_alert` and `WHATSAPP_WABA_ID` (the "Messaging account ID") in `.env`, each alert goes as the template first and falls back to the *same layout* as plain text if Meta refuses it (e.g. still pending).
- **Commands** (in `backend/`):
  - `python notify.py`: shows the template approval status per language, then sends a test alert to every number.
  - `python notify.py --all-langs`: sends the test in all 3 languages.
  - `python notify.py --create-templates`: submits the template to Meta again, e.g. after changing the wording in `notify.py`. Meta may need a new template name for changed wording.
- **Until the status says APPROVED, reply "hi" to the test number on demo morning.**

### Telegram

Create a bot with @BotFather and send it one message. Put the token and your chat id (from `https://api.telegram.org/bot<token>/getUpdates`) in `.env`.

## Credits

Building models: **City Kit (Commercial) 2.1 by Kenney** (www.kenney.nl), CC0 public domain, from the OpenGameArt mirror. Licence in `frontend/public/models/kenney/License.txt`. Hardware view models, all licensed CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), from Sketchfab, unmodified apart from scaling:
- "ESP32" by davydtovstyj: https://sketchfab.com/3d-models/esp32-78c2b5a932a1463bbc6e8ada630a0545
- "HC-SR04" by peddintiudaykiran176: https://sketchfab.com/3d-models/hc-sr04-e8a6adcef8fd4f45bf27b8d7718ed489
- "Single Channel Relay Module" by peddintiudaykiran176: https://sketchfab.com/3d-models/single-channel-relay-module-50e119a125544c7aa447ac254015594f
- "SSD1306 OLED Screen 128x32 (i2c Version)" by Jamie Hamel-Smith (jamie3d): https://sketchfab.com/3d-models/ssd1306-oled-screen-128x32-i2c-version-7c6f63e7a62b4b2a895b52778426a7ed

All other 3D parts are drawn in code.


## Operations UI and reliability updates

- Overview-first layout with a neutral palette, restrained status colors, a building rail,
  and an incident sidebar. Scenario controls are collapsed by default.
- Frontend uses same-origin `/api` and `/ws`; Vite proxies to port 8000. In production,
  configure the reverse proxy equivalently, or set `VITE_API` to the API origin.
- `?lowgpu=true` disables bloom/shadows, reduces pixel density and leak particles, and
  removes background city/cloud decoration. `?no3d` forces the independent 2D path.
- 3D modules load on demand. WebGL/model errors do not remove the dashboard.
- WebSocket transport runs separately from simulation at <=10 Hz. Pending alerts and
  actions are buffered across skipped ticks. Paused sessions still receive status frames.
- “Campus inflow” is the main meter, not loss. Distribution balance covers trunk/zone
  pipes only; service losses are reported by the building detectors. Its monthly cost
  is a projection at the placeholder ₹25/kL tariff, not a bill.
- `DATABASE_URL=sqlite:///local.db python seed.py` is supported from `backend/`.
- Additional regressions: `cd backend && python -m unittest test_regressions.py`.
- Test dependencies: `pip install httpx` in addition to backend requirements.

The waterproof level probe is code-built; the unrelated HC-SR04 asset is no longer
used. Other imported hardware retains its original attribution. This does not change
the locked PRD's original-code-only hardware requirement; imported model use remains
a documented scope deviation.

## Source-water quality station (optional extension)

Open **Water quality** in the navigation. This is an original native Python/React
simulation inspired by the requested circuit, not a Proteus project, Arduino emulator,
or physical ESP32 connection. It needs no downloaded DLL, HEX or third-party circuit
library. The existing campus simulator and five-minute tick remain authoritative.

### Demo
1. Start with **Clear reference**. Select **Calibrate clear reference** to record a
   synthetic one-point turbidity zero. TDS uses a demo linear voltage transfer and
   2%/°C compensation to 25 °C, not an instrument-grade calibration.
2. Select **Muddy water**, **Salty water**, or **Sensor dropout**. After two failed
   samples, dedicated source valve **V-Q closes**, stopping new campus inflow.
3. Select **Clear reference**, wait for three valid in-limit samples, then choose
   **Acknowledge & reopen**. Leak-isolation valves and pump commands are independent.
4. **Warm water** demonstrates temperature compensation without claiming the
   temperature alone makes water unsafe. Manual closing is always available;
   forced reopening during a failed or pending check is deliberately not offered.
5. Inspect the clickable **Circuit** diagram and **3D devices** tab: ESP32, TDS
   interface/probe, optical turbidity probe, DS18B20, relay/driver, V-Q, and live OLED.

`backend/quality.py` contains deterministic scenario profiles and demo limits
(500 ppm TDS; 5 NTU turbidity). These are demonstration assumptions, not a regulatory
or potability assessment. TDS/turbidity/temperature cannot exclude microbial or
chemical hazards. Existing tank contents are neither tested nor decontaminated by
closing the source valve. All quality alerts use **within monitoring limits** or
**isolated**, never a certified "safe to drink" claim.

- `GET /api/quality`: readings, history (last 288 ticks), state and last 50 events.
- `POST /api/quality`: `{operation, value?}`; operations `preset`, `calibrate`,
  `close`, `acknowledge`. Presets: `clear`, `muddy`, `salty`, `warm`, `sensor_dropout`.
- `/ws/live` includes compact quality state; full charts use the quality endpoint.
- `quality_readings(ts, details TEXT)` is created additively for existing SQLite/
  Postgres databases. It stores live samples and command snapshots including events.
  The UI's history is session-scoped; restart/reset rebuilds the in-memory station.
- The circuit is a functional signal/power illustration, not construction-ready
  electrical documentation. It includes ADC1 pins, the 2:3 voltage divider, the
  DS18B20 pull-up, compatible relay-input driver, and solenoid flyback orientation.
- Run regressions: `cd backend && python -m unittest test_quality.py test_regressions.py`.

## Combined circuit

The **Combined circuit** tab puts the pipe sensors (flow, pressure, tank level, line valve) and the
water-quality probes (TDS, turbidity, temperature, source valve V-Q) on one board with a single ESP32.
Hover a part for its name; click it for pins, a short explanation and the live reading. The **Hardware** and
**Water quality** tabs are unchanged.

Pins in the combined wiring: flow 27, pressure 32 (moved from 34, which now reads TDS), TDS 34, turbidity 35,
DS18B20 4, line-valve relay 26, source-valve relay 25. The Wokwi project in `wokwi/` uses these same pins.

## Landing page

`frontend/public/landing/index.html` is the project's landing page, served at `/landing/index.html` by the dev server. It uses the
free Tallyhouse template by 8B (MIT, credited in `frontend/public/landing/CREDITS.md`) with our content: a sample one-page report,
the 24-hour demand timeline and the detection results, all taken from the simulator and its benchmark. The request form is not
connected to an inbox yet.

### Two supply network views

Overview has two explicitly separate networks:

- **Area network** restores the original pump → zones → buildings schematic.
  It reads live physical state and exposes pump, zone-valve and selected-inlet
  controls. Detailed building diagnostics stay behind Inspect connection.
- **City network** is a read-only synthetic planning model with over 2,400 junctions,
  3,100 pipes and two reservoirs. Its neighbourhoods use unequal street blocks,
  different local bearings, loops and cul-de-sacs rather than a warped grid. It supports pan/zoom, pipe selection (including a
  keyboard-accessible selector) and velocity colouring. It is not the campus
  network relabelled as a city, and it does not claim surveyed GIS or municipal
  telemetry. Source heads and junction demands are synthetic; a linear
  steady-state conductance model solves junction conservation, and velocity is
  derived from flow and diameter. A calibrated city deployment still requires
  real GIS, elevations, demands and a validated hydraulic model.

Usage patterns and forecast charts use consistent system typography, muted solid
colours and lighter axes. Long tables, findings and system summaries are expandable.
Existing analytics data and forecast calculations are unchanged.

New installs default to the light theme; saved preferences remain respected.

Pipeline faults now reduce downstream delivery using a bounded demonstrator model:
`remaining capacity = max(0, 1 - damage L/min / segment design L/min)`.
Trunk, zone and service factors compound along a route. Measured upstream meters
still include leaked water; `physical_readings.B*` reports delivered tank inflow,
so the area map and delivery bars do not misrepresent escaped water as delivery.
This is not a pressure-driven hydraulic solver.

Repairing a fault (or marking its detected incident fixed) removes the source,
resolves matching incidents and releases only its automatically owned isolation.
Manual closures, other active damage and the separate quality interlock remain in
force. Fault expiry uses the same repair handling. Commands refresh the physical
snapshot immediately, even when paused, without advancing the clock, consuming tank
water or rewriting sensor history.

Run repair regressions from `backend/` with:
`python -m unittest test_flow_repair.py test_quality.py test_regressions.py`.

City planning-model checks (Node 22+):
`node --experimental-strip-types --test frontend/tests/cityModel.test.ts`.
These verify connectivity, reproducibility, finite values, diameter-derived
velocities and per-junction/global conservation.

### Tank inlet states and forecast display

An inlet can correctly read zero while its building consumes stored tank water.
Automatic float control closes refilling at 95% and restarts at 80%. The area map
now distinguishes **Tank/Idle**, **Refilling**, **Isolated**, and **No delivery**;
usage remains separately labelled. Selecting a connection exposes **Refill now**
(`POST /api/buildings/{id}/refill`) for an early top-up below 95%. It requests flow,
not an instant volume change, and cannot override a closed route or quality lock.

Forecast profiles now blend recency-weighted day-of-week/hour observations with a
weekday/weekend fallback and a bounded daily trend. No random noise is added to
make forecasts appear different. The default chart shows 24h actual + 48h forecast;
a separate seven-day view uses complete rolling 24-hour volume bins. Forecast
polling follows the accelerated demo more closely (2 seconds rather than 30).

Additional checks: `python -m unittest test_forecast_refill.py` from `backend/`.

### Existing Vite process / command-lock error (Windows)

Do not use `--bypass-lock`. Stop the earlier frontend terminal with Ctrl+C.
If that terminal is gone, identify the listener in PowerShell:

```powershell
Get-NetTCPConnection -LocalPort 5173 -State Listen | Select-Object OwningProcess
Get-Process -Id <PID>
# Only after confirming this is the old project dev server:
taskkill /PID <PID> /T /F
python dev.py
```

The launcher now checks ports 8000 and 5173 before setup, fixes Vite to port 5173,
and stops the child process tree on shutdown. It will not automatically terminate
an existing server. A pip warning about leftover `~klearn` files after a successful
install is separate from Vite's command lock.

### SQLite “database is locked” during forecasts

SQLite connections now use write-ahead logging (WAL), so model readers can take a
consistent committed snapshot while the simulator writes, plus a 30-second busy
timeout for short competing locks. Failed background writes close their database
connection instead of potentially retaining a transaction lock. Both normal API
connections and explicit model-training database paths use the same settings.

After updating, stop all old API/seed/training processes and restart `python dev.py`
once so the database can switch to WAL. Do not delete the database or its `-wal`
/ `-shm` files; WAL files can contain committed data. Keep the SQLite database on
a local disk, not a network share. Run `seed.py` only with the API stopped because
it deliberately rebuilds the database.

Regression: `cd backend && python -m unittest test_sqlite_forecast_lock -v`.
