# PRD — PureIT: Smart Water Digital Twin & Leak Detection (PS03)

Srujan 2026 Grand Finale · Team Sticky Notes · 30 hours · 4 people
Status: **FINAL v2**. This replaces PS03-PRD v1.

---

## 1. One-line pitch

> Other systems say *"Building C is using too much water."*
> We say *"**Pipe C2** is leaking 25 L/min. We **closed valve V-3** automatically, saved **₹X**, and our detector is **Y% accurate**."*
> And we show it in 3D: the water, the hardware that measures it, and the software that acts on it.

## 2. Problem

Water networks lose water through:
- leaks that nobody notices,
- burst pipes,
- tanks that overflow,
- taps left running.

Some areas also get too little water because supply is shared unevenly. Manual meter reading and occasional inspections find these problems days later. PS03 asks for a software-only IoT simulation that monitors water flow, tank levels and consumption, detects leaks and waste, sends alerts, forecasts demand and recommends savings. No physical sensors are needed.

## 3. What we are building

A **digital twin** (a live computer copy) of a campus water network:

1. **Simulator.** A Python model of a water network with meters, pressure sensors, tank-level sensors and controllable valves. Water use follows real daily human routines. Water is conserved: what flows in equals what flows out plus any leaks.
2. **Brain.** It reads every sensor each tick, finds leaks and locates them to a specific pipe, catches bursts, overflows, waste and broken sensors, acts automatically (closes valves, stops pumps), forecasts demand and writes recommendations.
3. **3D experience.** Three connected 3D views: the **Campus world**, the **Hardware close-up** and the **Data journey**. A 2D panel next to them holds charts and alerts.
4. **Chaos panel.** Buttons that let the judges break things live and watch the system catch and fix them.
5. **Proof.** An automated test that reports measured detection accuracy.

## 4. What makes us different (USPs)

| # | USP | Why others won't have it |
|---|---|---|
| U1 | **Leak located to the pipe** using water balance (flow in − flow out at every level) | Most teams only flag a whole building |
| U2 | **Pressure + flow together** separate a leak from real water use | Most teams use flow only |
| U3 | **Automatic response** that closes valves, stops pumps and reports "litres saved" | Most teams only monitor |
| U4 | **Fair-supply mode**: when supply is short, water is shared per person and buildings at the end of the line are tracked | PS03 asks for it, and almost nobody builds it |
| U5 | **Live ₹ counter** on every incident | Cheap to build, and judges remember it |
| U6 | **Sensor health**: tells a broken sensor apart from a broken pipe | Shows real-world IoT understanding |
| U7 | **Measured accuracy**: precision and recall over 100 random scenarios | Others claim accuracy; we measure it |
| U8 | **3D hardware + software story**: judges can see the ESP32 and sensors, and follow a data packet end to end | Explains how the system works, not only what it shows |

## 5. Users

- **Facility manager (main user):** "Which pipe is losing water right now, how much, and has it been handled?"
- **Estate administrator:** "What did we use this month, what will we need next week, and what should we fix first?"
- **Judge (demo user):** "Show me it works, and let me break it."

## 6. Scope

**In:** simulation, detection, automatic response, forecasting, recommendations, the 3D views, the 2D dashboard, the chaos panel, the accuracy report, NeonDB storage.

**Out (non-goals):** real hardware, user logins, billing, mobile app, multiple customers, connection to a real water utility.

**Assumptions:**
- The venue has wired internet (ethernet), so cloud services (NeonDB, Telegram) are allowed.
- A seed script can rebuild the database in one command if anything fails.

---

## 7. The simulated network

```
Municipal supply
   └─ Pump P1 ──[M0 main meter + pressure]── Trunk pipe T1
         ├─[V-A]─[Z1 zone meter]── Zone A pipe ─┬─[V-1][B1] → Tank 1 → Hostel A   (residential)
         │                                       ├─[V-2][B2] → Tank 2 → Hostel B   (residential)
         │                                       └─[V-3][B3] → Tank 3 → Canteen    (canteen)
         └─[V-B]─[Z2 zone meter]── Zone B pipe ─┬─[V-4][B4] → Tank 4 → Academic 1 (academic)
                                                 ├─[V-5][B5] → Tank 5 → Academic 2 (academic)
                                                 └─[V-6][B6] → Tank 6 → Workshop   (workshop)
```

- **Sensors per building:**
  - inlet flow meter `B#`,
  - outlet (consumption) meter `C#`,
  - tank level `L#`,
  - pressure `PR#`.
- **Virtual hardware per sensor box:**
  - ESP32 DevKit,
  - YF-S201 flow sensor,
  - analog pressure transducer,
  - JSN-SR04T waterproof ultrasonic level sensor,
  - 12 V solenoid valve + relay.
- **Gateway:** a virtual Raspberry Pi with an MQTT broker.
- **Water balance is checked at 3 levels**, so a leak is located to one segment:
  - Trunk: `M0 − (Z1 + Z2)`
  - Zone: `Z1 − (B1 + B2 + B3)`, and `Z2 − (B4 + B5 + B6)`
  - Building / tank: `B# − C# − ΔTank#`

## 8. Functional requirements

Priority: **P0** = must have for the demo · **P1** = should have · **P2** = stretch.

### 8.1 Simulator (Person A)

| ID | Requirement | P |
|---|---|---|
| S1 | Network from §7, defined in one config file (nodes, pipes, valves, building type, occupancy) | P0 |
| S2 | **Tick = 5 simulated minutes.** Simulation clock with speeds 1×, 12× and 60× ticks per real second, plus pause and **jump to 02:00** | P0 |
| S3 | Demand = building profile(type, time slot, weekday/weekend) × occupancy × noise. Morning and evening peaks; low but **non-zero** night use for hostels | P0 |
| S4 | Tank: `level += inlet − consumption`. **Float valve closes inlet at 95%** and reopens at 80%. Level stays between 0% and 100% | P0 |
| S5 | Pressure: `P_node = P_upstream − k·Q²` per pipe. A leak adds extra flow, which lowers pressure downstream | P0 |
| S6 | Meter noise ±1%, fixed random seed | P0 |
| S7 | Backfill **30 days of history** to NeonDB at startup in under 60 s, then continue live | P0 |
| S8 | Fault injection: `leak(pipe, L/min)`, `burst(pipe)`, `overflow(tank)` (stuck float valve), `tap_left_open(building)`, `sensor_fault(sensor, flatline/spike/dropout)`, `supply_cut(%)` | P0 |
| S9 | Every injected fault is saved with a label (type, target, start, end) so accuracy can be measured | P0 |
| S10 | Each reading is published as an MQTT-shaped JSON payload (§11) | P0 |
| S11 | Real MQTT bridge (paho-mqtt → Mosquitto or HiveMQ) | P2 |
| S12 | Generate the history with WNTR (EPA hydraulic solver) instead of the formula in S5 | P2 |

### 8.2 Detection (Person B)

The **baseline** is the median of the same time slot over the last 4 days of the same type (weekday or weekend). Periods with active alerts are **excluded**, so a long leak never becomes the new "normal."

| ID | Detector | Rule | Severity | P |
|---|---|---|---|---|
| D1 | **Water balance leak** | `imbalance > max(3% of upstream, 5 L/min)` for 3 consecutive ticks → names the leaking **segment** | High | P0 |
| D2 | **Burst** | Flow > 2× baseline **and** pressure drop > 0.5 bar within 1 tick | Critical | P0 |
| D3 | **Night flow (slow leak)** | Between 02:00 and 04:00, building flow > its own learned night floor + max(25%, 5 L/min) for 6 ticks | Medium | P0 |
| D4 | **Tank overflow** | Level ≥ 98% **and** inlet flow > 0 for 2 ticks | High | P0 |
| D5 | **Dry run** | Level ≤ 10% while the pump is running | High | P1 |
| D6 | **Tap left open / waste** | Daytime flow > 1.5× baseline for 24 ticks (2 h) with normal pressure | Low | P1 |
| D7 | **Sensor fault** | Flatline (same value for 12 ticks while nearby sensors change), out of range, or no data for 3 ticks → "Sensor fault", **not** a water alert | Info | P1 |
| D8 | Anomaly score (Isolation Forest) shown next to the rules. It is **never** the only reason for an alert | Info | P2 |

Every alert includes:
- id
- type
- severity
- location (pipe or building)
- start time
- duration
- litres lost
- ₹ lost
- a one-line explanation
- the readings that triggered it
- the automatic action taken
- status (open, mitigated or resolved)

### 8.3 Automatic response (Person B)

| ID | Trigger | Action | P |
|---|---|---|---|
| R1 | Burst (D2) | Close the valve just upstream of the burst | P0 |
| R2 | Overflow (D4) | Close that building's inlet valve | P0 |
| R3 | Dry run (D5) | Stop the pump | P1 |
| R4 | Operator override: open or close any valve from the UI | — | P0 |
| R5 | Show "Litres saved" = estimated loss rate × time saved by acting automatically | — | P1 |

Every action is logged and shown in the 3D world (the valve visibly closes).

### 8.4 Analytics (Person A after hour 10, then Person B)

| ID | Requirement | P |
|---|---|---|
| A1 | 7-day demand forecast per building and for the campus: weekday/slot profile × linear trend over 14 days, with a ± band | P0 |
| A2 | Forecast accuracy (MAPE, the average % error) checked against the last 7 days and shown next to the forecast | P1 |
| A3 | Recommendations in plain language, generated from rules. They cover alerts and usage habits, e.g. *"Hostel B's night use is 28% above the campus average. Check the flush valves."* and *"Fill tanks between 23:00 and 05:00 to cut the peak pump load."* | P0 |
| A4 | ₹ figures use a configurable tariff (default **₹25 per kL**; this is a placeholder, so check a real tariff before the demo) | P0 |
| A5 | **Fair-supply mode**: a supply-limit slider; water is shared per person across buildings; show a tail-end supply index (delivered ÷ needed) per building | P1 |
| A6 | Water saving score (0–100) per building and for the campus | P1 |

### 8.5 Accuracy proof (Person B, with A)

| ID | Requirement | P |
|---|---|---|
| E1 | `python benchmark.py` runs 100 seeded scenarios with random faults → precision, recall, F1 and mean time to detect, per fault type | P0 |
| E2 | Same run with a basic "flow > threshold" detector, for comparison | P1 |
| E3 | Results saved to the DB and shown in the UI as the **Accuracy** card | P0 |
| E4 | Run our detector on a few LeakDB Net1 scenarios (a published leak-detection dataset) and report the scores | P2 |

### 8.6 3D experience (Person C)

All three views live in **one React Three Fiber app** with smooth camera moves between them.

**View 1: Campus world (P0)**
- Buildings, tanks on the roofs, pipes on the ground, the pump and valves.
- Glowing dots move along the pipes; their speed matches the flow.
- Tank water height matches the live level.
- Pipe colours: green = normal, amber = warning, pulsing red = leak or burst. A water-spray effect shows at the leak location.
- Valves visibly turn when they open or close.
- Hovering shows a label with live values. Clicking a sensor box opens View 2.

**View 2: Hardware close-up (P0)**
- The sensor box opens up: ESP32 + YF-S201 + pressure sensor + JSN-SR04T + relay + solenoid valve, connected by wires.
- Wires light up as signals pass. The flow sensor's turbine spins at the live flow rate, and sound rings come off the ultrasonic sensor.
- Labelled callouts explain each part in plain words.
- A small screen shows live readings, and a corner panel shows the JSON packet being sent.
- Full model, wiring and animation spec: **§8.7**.

**View 3: Data journey (P1)**
- Glowing packets travel Sensor → Gateway (MQTT) → Brain (detectors) → NeonDB → Dashboard.
- When an alert fires, a red **command packet** travels back to the valve, and the valve closes in View 1.

**Rules:**
- All hardware models are **built by us in code** (three.js shapes + images painted in the browser).
- The visual style is inspired by learn-esp32.vercel.app, but none of its code or assets are copied.
- If its author, Dilum Sanjaya, gives permission, we may reuse his ESP32 board **with on-screen credit**.
- Campus buildings: Kenney City Kits (CC0). Lighting: Poly Haven (CC0).
- **Every part starts as a simple placeholder shape** and is improved later. A part that fails to improve must never break the demo.

### 8.7 3D models: full spec (Person C; Person A from h16, Person D from h20)

#### 8.7.1 Style guide (the same for every model)

- **Look:** clean, slightly cartoon-like hardware in the style of learn-esp32. Warm cream background (`#F6EFE4`), soft shadows, gentle rounded corners.
- **Camera:**
  - Hardware view: tilted bird's-eye (orthographic) camera.
  - Campus view: perspective camera.
  - Moving the view: drag to move, Q/E to rotate, scroll to zoom.
- **Callouts:** floating labels with a coloured dot and a thin leader line. Each is a 2-word title plus one plain-English line, the same pattern as "GPIO PINS — Inputs, outputs, analog".
- **Chip text and silkscreen:** drawn onto images in the browser (`CanvasTexture`), so no image files are needed.
- **Built from:** basic three.js shapes (`Box`, `RoundedBox`, `Cylinder`, `Extrude`, `Tube`). **We do not use any files or code from other sites.**
- **Colour code:**
  - power red `#E5484D`
  - ground dark `#2F3547`
  - signal yellow `#F0B53A`
  - analog teal `#2BB3A3`
  - I2C purple `#8E6CEF`
  - water blue `#3D9BFF`
- **Two levels per model:** **L0 placeholder** (coloured boxes, ≤ 15 min) → **L1 detailed** (the shapes, labels and animations in the tables below). The L0 version must work on its own, so an unfinished L1 never breaks the demo.

#### 8.7.2 Hardware inside one sensor box (View 2)

| ID | Model | What it looks like | What moves, and the live data driving it | Callout text | P | L1 time |
|---|---|---|---|---|---|---|
| H1 | **ESP32 DevKit V1** | Black PCB, silver Wi-Fi module with antenna trace, 2 rows of 15 pins, USB port, BOOT/EN buttons, blue LED | Blue LED blinks each time a packet is sent; antenna sends out Wi-Fi rings each tick | "ESP32: the brain. Reads the sensors and sends data over Wi-Fi" | P0 | 1.5 h |
| H2 | **YF-S201 flow sensor** | Black plastic body with ½″ threads at each end, clear window showing the turbine, 3 wires (red/black/yellow) | **Turbine speed = live flow (L/min)**; yellow wire pulses on each turbine pulse | "Flow sensor: a small wheel spins with the water; each turn sends a pulse" | P0 | 1 h |
| H3 | **JSN-SR04T ultrasonic** | Round waterproof probe on a cable to a small green board | Sound rings go down to the water and back; **ring timing = live tank level** | "Level sensor: times a sound echo to measure how full the tank is" | P0 | 1 h |
| H4 | **Pressure transducer** (0–1.2 MPa) | Brass threaded body, steel cylinder, 3-wire cable; a small gauge drawn next to it | **Gauge needle = live pressure (bar)**; needle shakes and turns red when a burst drops the pressure | "Pressure sensor: a sudden drop means a burst" | P1 | 45 min |
| H5 | **1-channel relay module** | Blue relay cube on a small PCB, screw terminals, red/green LED | LED on and the relay "clicks" (small jolt) whenever **the valve state changes** | "Relay: a switch the ESP32 uses to power the valve" | P0 | 45 min |
| H6 | **12 V solenoid valve** | Brass valve body with a black coil on top and pipe ends | Plunger moves and water dots stop or flow when **the valve is OPEN or CLOSED** | "Valve: an electric tap the system can close by itself" | P0 | 1 h |
| H7 | **IP65 enclosure** | Grey box with a hinged clear lid and a cable gland | Lid swings open when the camera zooms in (the View 1 → View 2 transition) | "Weather-proof box on the pipe" | P0 | 30 min |
| H8 | **0.96″ OLED (SSD1306)** | Small black board with a blue-white screen | **Screen texture shows live text**: `B3 42.5 L/min / 2.4 bar / Tank 63%` | "Screen: shows the readings on site" | P1 | 30 min |
| H9 | **Jumper wires** | Curved tubes in the colour-code colours | A bright dot travels along the wire whenever that signal changes | (none; shown in the schematic) | P0 | with H1 |
| H10 | **Power: 12 V adapter + buck converter (12 V → 5 V)** | Small black brick + small PCB with a coil | Static | "Power: 12 V for the valve, 5 V for the electronics" | P2 | 30 min |
| H11 | **JSON packet card** (2D overlay) | Code-style card in a corner of View 2 | Updates every tick with the real payload from §11 | — | P0 | 20 min |
| H12 | **Mini schematic** (2D overlay) | Simple circuit drawing in the corner, like learn-esp32 | Highlights the wire that is currently active | — | P1 | 45 min |

#### 8.7.3 Wiring map (shown in the callouts and the schematic)

| From | To ESP32 | Notes (what judges might ask) |
|---|---|---|
| YF-S201 signal (yellow) | **GPIO 27** (interrupt) | 5 V pulse → resistor divider to 3.3 V; pulses ÷ 7.5 = L/min |
| Pressure transducer output | **GPIO 34** (ADC1) | 0.5–4.5 V → divider to 3.3 V. ADC1 is used because ADC2 stops working while Wi-Fi is on |
| JSN-SR04T TRIG / ECHO | **GPIO 5 / GPIO 18** | ECHO is 5 V → divider to 3.3 V |
| Relay IN | **GPIO 26** | Relay switches 12 V to the solenoid; the relay module includes a flyback diode |
| OLED SDA / SCL | **GPIO 21 / GPIO 22** | I2C |
| Status LED | **GPIO 2** | On-board blue LED, blinks on each MQTT publish |
| Sensors' VCC / GND | 5 V (VIN) / GND | The ESP32 itself runs at 3.3 V |

**Firmware story** (shown as a code card; P1). The sketch is about 40 lines of Arduino C++ for the ESP32:
1. Count flow pulses.
2. Read the pressure through the ADC (analog input).
3. Trigger the ultrasonic sensor and time the echo.
4. Publish JSON to `campus/water/<sensor_id>` over MQTT every 5 s.
5. Subscribe to `campus/water/<valve_id>/cmd` to switch the relay.

It is shown, **not run**, as proof that the design could work on real hardware.

#### 8.7.4 Software models (View 3: Data journey)

| ID | Model | What it looks like | What moves | Callout text | P | L1 time |
|---|---|---|---|---|---|---|
| S-M1 | **Sensor node** | The small H7 box with an antenna | Sends out a blue packet each tick | "Sensor box sends a reading" | P1 | reuse H7 |
| S-M2 | **Gateway: Raspberry Pi 4** | Green board with 4 USB ports, Ethernet, a fan, and an "MQTT" tag | Packets pile up briefly, then go on to the server | "Gateway: collects messages from every box (MQTT)" | P1 | 1 h |
| S-M3 | **Brain (FastAPI)** | Glass block with 6 slots labelled D1 to D7 | Each packet passes through the detector slots; a slot glows red when that detector fires | "Brain: checks water balance, night flow, bursts, overflows" | P1 | 1 h |
| S-M4 | **NeonDB** | Stack of 3 glowing database discs | A disc pulses when a row is written | "Database: stores every reading and alert" | P1 | 20 min |
| S-M5 | **Dashboard** | Small monitor showing a live mini screenshot of our UI | Alert card slides in | "Dashboard and phone alert" | P1 | 30 min |
| S-M6 | **Command packet** | Red glowing sphere | Travels Brain → Gateway → Sensor node → valve H6, which closes | "Auto-response: close valve V-3" | P1 | 30 min |
| S-M7 | **Phone (Telegram)** | Simple phone outline | Notification pops up on High and Critical alerts | "Alert on the manager's phone" | P2 | 20 min |

#### 8.7.5 Campus world models (View 1)

| ID | Model | Source | What moves, and the live data driving it | P |
|---|---|---|---|---|
| W1 | 6 buildings | **Kenney City Kits (CC0)**; coloured boxes until then | Windows light up as consumption rises | P0 |
| W2 | Rooftop tanks | Our own cylinders | **Water height = live level**; blue → amber at ≥ 95%, red when overflowing | P0 |
| W3 | Pipes (trunk, zones, building feeds) | Our own tubes along the network path | **Flow dots: speed = live flow**; colour = status; red pulse on alert | P0 |
| W4 | Valves V-A, V-B, V-1…V-6 | Our own (a smaller version of H6 with a hand-wheel) | Wheel turns when **open/closed** changes | P0 |
| W5 | Pump P1 | Our own (cylinder + motor block) | Spins while the pump is running; stops on dry run | P0 |
| W6 | Leak / burst spray | Particles | Shows at the faulty pipe while the fault is active; size = leak rate | P0 |
| W7 | Sensor boxes on the pipes | H7 at small scale | Click → zoom into View 2 | P0 |
| W8 | Ground, sky, lighting | **Poly Haven HDRI + textures (CC0)** | Static; optional day/night lighting that follows the simulation clock | P1 |
| W9 | Floating labels | drei `Html` | Building name + live flow + tank %, shown on hover | P0 |

#### 8.7.6 3D done-checklist (for each model)

- [ ] L0 placeholder renders, sits in the right place and responds to clicks
- [ ] Bound to live WebSocket data; the animation follows the value
- [ ] L1 detail + callout text
- [ ] Runs at ≥ 30 fps on the demo laptop with all views loaded
- [ ] Tested with Reset + the chaos panel button for the fault it shows

**Build order (Person C):**
1. W1–W7 at L0 (h1–6)
2. Bind to live data (h6–11)
3. H7, H1, H2, H6, H5, H3, H11 at L1 (h11–16)
4. View 3, S-M1–S-M6 (h16–20)
5. H4, H8, H12, W8, then upgrading the Kenney buildings (h20–24, only if green)

### 8.8 2D dashboard (Person D)

| ID | Requirement | P |
|---|---|---|
| UI1 | Status cards per building: flow, tank level, pressure, status | P0 |
| UI2 | Live alert feed, newest first, colour-coded, each with a live ₹ counter | P0 |
| UI3 | Alert detail: the triggering readings on a chart, the explanation, the automatic action, the recommendation | P0 |
| UI4 | Charts: last 24 h and last 30 days of flow and tank level (Recharts) | P0 |
| UI5 | **Chaos panel**: buttons for each fault in S8 + speed control + "jump to 02:00" + reset | P0 |
| UI6 | Forecast chart (actual vs predicted) + recommendations list | P0 |
| UI7 | Accuracy card (E3) | P0 |
| UI8 | Fair-supply panel (A5) | P1 |
| UI9 | Telegram **and WhatsApp** message for High and Critical alerts | P1 |
| UI10 | Sound alarm in the browser for Critical alerts | P1 |
| UI11 | PDF daily report | P2 |

## 9. Non-functional requirements

| ID | Requirement |
|---|---|
| N1 | Under 5 s from injecting a fault to the alert on screen (at the default speed) |
| N2 | Under 3 s to first paint on a laptop; 3D runs at ≥ 30 fps on the demo laptop |
| N3 | One command to start the backend and one to start the frontend, both in the README |
| N4 | Same data every run thanks to the fixed seed. `python seed.py` rebuilds NeonDB from scratch |
| N5 | Fallback if NeonDB can't be reached: the same code runs on local SQLite (switched by an environment variable) |
| N6 | No secrets in the repo; the NeonDB URL and Telegram token go in `.env` |

## 10. Architecture and stack

```
┌──────────────── backend (Python) ────────────────┐
│ simulator.py ──tick──► detectors.py ──► actions   │
│      ▲                     │                      │
│      │ inject/valve        ▼                      │
│ FastAPI (REST + WebSocket /ws/live) ◄──► NeonDB   │
└──────────────────────────┬───────────────────────┘
                           │ JSON each tick
┌──────────────── frontend (React + Vite) ─────────┐
│ R3F 3D views │ 2D panels (Recharts) │ Chaos panel │
└──────────────────────────────────────────────────┘
```

| Layer | Choice | Why |
|---|---|---|
| Simulator, detectors, analytics | Python 3.11, standard library + numpy | Fast to write, and one language across the backend |
| API | FastAPI + WebSocket | Pushes each tick to the browser; REST for everything else |
| Database | **NeonDB** (Postgres) via `psycopg`; SQLite fallback | Cloud Postgres on the free tier |
| Frontend | React + Vite + TypeScript + Tailwind + shadcn/ui (copied from BlueMonitor) | Ready-made UI components |
| 3D | `@react-three/fiber`, `@react-three/drei`, `@react-three/postprocessing` | 3D library that works as React components |
| Charts | Recharts | Simple to use |
| Alerts | Telegram Bot API | About 15 minutes of setup, and alerts arrive on a real phone |

The simulator and detectors run **in the same process** as FastAPI, so there is one thing to start and no message-queue setup can break. MQTT is a P2 bridge, added only for show.

## 11. Data contract

**Sensor payload** (sent each tick and stored in `readings`):
```json
{ "sensor_id": "B3", "type": "flow", "node": "canteen_inlet",
  "ts": "2026-12-18T02:35:00Z", "value": 42.5, "unit": "L/min",
  "pressure_bar": 2.4, "valve": "OPEN", "battery": 98 }
```

**WebSocket `/ws/live` message, once per tick:**
```json
{ "sim_time": "...", "speed": 12,
  "sensors": { "M0": {...}, "B3": {...} },
  "valves": { "V-3": "CLOSED" }, "pump": "ON",
  "new_alerts": [ ... ], "new_actions": [ ... ] }
```

**REST endpoints**

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/network` | Nodes, pipes, valves, sensors, positions (used by the 3D layout) |
| GET | `/api/state` | Latest snapshot |
| GET | `/api/readings?sensor=&from=&to=&res=` | History |
| GET | `/api/alerts?status=` · `/api/alerts/{id}` | Alert feed · detail with the triggering readings |
| POST | `/api/inject` `{type, target, magnitude, duration}` | Chaos panel |
| POST | `/api/valves/{id}` `{state}` | Manual override |
| POST | `/api/sim` `{speed, paused, jump_to}` | Clock control |
| POST | `/api/reset` | Back to the clean seeded state |
| GET | `/api/forecast?building=` | 7-day forecast + MAPE |
| GET | `/api/recommendations` | Recommendation list |
| GET | `/api/score` | Accuracy results |
| GET/POST | `/api/supply` | Fair-supply mode (read state, set the supply limit) |

**Database tables:**
- (network layout lives in `backend/network.py`, not in DB tables; see CONTRACT.md)
- `sensors`
- `readings (ts, sensor_id, value)`, indexed on `(sensor_id, ts)` (pressure is its own sensor; valve states go in `actions`)
- `alerts`
- `actions`
- `faults` (ground-truth labels)
- `benchmark_runs`

## 12. Roles

| Person | Owns | Joins later | Never touches |
|---|---|---|---|
| **A** | Simulator, fault injection, seeding, forecast, recommendations | 3D hardware part details (h16+) | Frontend state |
| **B** | FastAPI, NeonDB, detectors, automatic response, benchmark | Integration (h18+) | Styling |
| **C** | 3D views 1–3 | — | Detection logic |
| **D** | 2D dashboard, chaos panel, Telegram, README, pitch, **integrator** (the only one who merges to `main`) | 3D polish (h20+) | New features after the freeze |

## 13. Timeline (hours from start)

| Hours | Phase | Done when |
|---|---|---|
| 0–1 | **Contract.** Lock this PRD; write `CONTRACT.md` with the payloads and endpoints; set up the repo and NeonDB | Everyone agrees; no feature code yet |
| 1–6 | Simulator + seed (A) · API skeleton + DB (B) · 3D world in placeholder shapes (C) · dashboard on mock data (D) | `python seed.py` fills NeonDB; mock UI renders |
| 6–11 | Detectors D1–D4 + R1–R2 (B) · fault injection + forecast (A) · View 1 on live data (C) · alert feed + chaos panel (D) | Injecting a burst closes a valve on screen |
| 11–16 | Benchmark E1/E3 (B) · recommendations + ₹ (A) · View 2 hardware (C) · charts + forecast + accuracy card (D) | Full P0 path works end to end |
| 16–20 | P1 work: D5–D7, fair supply, View 3, Telegram, better models | Each P1 item merged or dropped |
| 20–24 | **Integration**: run the demo 3 times; fix the joins between parts | Demo runs twice in a row with no manual fix |
| **24** | **Feature freeze** | — |
| 24–27 | README, screenshots, recorded backup video of the demo, rehearse twice with a timer | Recorded backup exists |
| 27–30 | Sleep in pairs; fix only what breaks in rehearsal; submit at least 1 hour early | Submitted |

## 14. Demo script (5 minutes)

1. **0:00 — Campus world.** "A digital twin of a campus water network: 6 buildings, 30 days of history, running live." Pan across the flowing pipes.
2. **0:40 — Hardware.** Click a sensor box and zoom in. "Each point has an ESP32 with a flow sensor, pressure sensor, level sensor and an electric valve. Here's the packet it sends."
3. **1:20 — Data journey.** Follow one packet to the gateway, the brain and the database.
4. **1:50 — Chaos.** Click **Burst pipe Zone A**. The pipe turns red and water sprays; there's an alert in under 5 s, valve V-A closes by itself, and the ₹ counter stops. "It found **which pipe**, not just which building."
5. **2:50 — Slow leak.** Click **Toilet leak in Hostel B**, then **Jump to 02:00**. The night-flow detector flags it with litres and ₹ lost and a recommendation.
6. **3:30 — Sensor fault.** Flatline a meter. The system says "Sensor fault", **not** a leak.
7. **3:50 — Proof.** "100 random scenarios: precision X, recall Y, average detection in Z minutes, versus a basic threshold detector." Then the forecast and recommendations.
8. **4:30 — Close.** Telegram alert on the phone. "The detectors use water-balance and night-flow methods that real utilities use, so they would work on real meters."

## 15. Risks

| Risk | Fix |
|---|---|
| 3D takes too long | Placeholder shapes first; every model upgrade is optional; 2D dashboard works without 3D |
| NeonDB is slow or unreachable | SQLite fallback (N5) |
| Detector raises false alarms on stage | Only inject faults rehearsed on this seed; `/api/reset` before the demo |
| Night-only detector can't fire in a 5-minute demo | "Jump to 02:00" + 60× speed |
| Integration eats the night | Contract in hour 1; freeze at hour 24 |
| A laptop dies | Push every hour; recorded backup video |
| Reusing someone else's 3D work | We build all parts ourselves; reuse only with written permission + credit |

## 16. Open items

- [ ] Final product name (working name: **PureIT**)
- [ ] Check the local water tariff (₹ per kL) for A4
- [ ] Message Dilum Sanjaya about reusing his ESP32 board (optional)
- [ ] Look into the "GPT image" mention from his post (textures?) — not blocking
- [ ] Create the Telegram bot and add its token to `.env`

## 17. Decision log (everything agreed so far)

| # | Decision | Instead of | Why |
|---|---|---|---|
| 1 | Simulate a **pipe network** (main → zones → buildings) | 6 separate building meters | Lets us locate a leak to a pipe (U1) and covers PS03's "distribution" requirement |
| 2 | **Simulation clock + "jump to 02:00"** | Real-time hourly data | Otherwise night-leak alerts can't appear within 5 s in a daytime demo |
| 3 | **Float valve at 95%**; overflow = level ≥ 98% **and** inlet > 0 | "99% for 2 h" | The old rule raised a false overflow alert every day |
| 4 | Baseline **ignores alert periods**, compares weekdays with weekdays and weekends with weekends | 7-day median of everything | Otherwise a long leak becomes the new normal and is never flagged |
| 5 | **Accuracy measured over 100 random scenarios** | "4 planted, 4 caught" | Judges trust measured numbers more than claims |
| 6 | **Rule-based detectors**; Isolation Forest only as an extra score (P2) | ML as the main detector | Easy to explain to judges and quick to build |
| 7 | **Forecast = profile × trend** | Prophet / XGBoost | Hard to install on Windows; overkill for 30 days of data |
| 8 | **NeonDB** (Postgres) + SQLite fallback | Supabase / SQLite only | Venue has ethernet; we chose Neon; the fallback protects the demo |
| 9 | Internet allowed → **Telegram alerts (P1)** | Offline only | Ethernet confirmed |
| 10 | Simulator **in-process** with FastAPI; **MQTT bridge is P2** | Running a separate MQTT broker | Fewer moving parts; the payloads are still MQTT-shaped |
| 11 | **ESP32** as the sensor board | Arduino Uno | Has Wi-Fi built in (the Uno has none) |
| 12 | **One React Three Fiber app with 3 views** + 2D side panel | 2D React Flow map only | The team wants judges to see both the hardware and the software in 3D |
| 13 | **All hardware models built by us in code**, learn-esp32 *style* only | Extracting models from learn-esp32 / learn-arduino | Those sites have no model files and no licence; reuse only with the author's permission + credit |
| 14 | Kenney (CC0) buildings, Poly Haven (CC0) lighting | Paid / unclear-licence models (CGTrader, Free3D) | Free with no licence risk |
| 15 | **Placeholder shapes first**, detail later | Final models from the start | A broken model can never break the demo |
| 16 | From BlueMonitor reuse **only the shadcn/ui components + Tailwind setup** | Its water-quality logic, Supabase or the Leaflet map | It solves a different problem |
| 17 | Rejected: Spline, Unity/Unreal, ThingsBoard, the Wokwi simulator as a dependency | — | Load from external servers / too heavy / looks like a copy / not needed |
| 18 | WNTR physics and LeakDB validation are **P2** | P0 | High value but not essential; try them only if P0 is green |
| 19 | Feature freeze at **hour 24** + recorded backup video | Freeze at hour 18 of 24 | We have 30 hours |

## 18. Build modules

We build in **6 modules**. Each module ends with a **review checkpoint**:
1. Run the "done" checks.
2. Answer the review questions.
3. Write what to improve in `REVIEW.md`.
4. Only then move on.

Modules that don't depend on each other can be built at the same time by different people. Each module's checkpoint still happens before the modules that depend on it start using it.

```
M1 Core Twin ──► M2 Brain ──► M3 Live API ──┬──► M5 3D Experience ──┐
                     │                      │                       ├──► M6 Dashboard & Demo
                     └──► M4 Insights ──────┴───────────────────────┘
```

| Module | What it is, in one line | Owner | Hours | Needs |
|---|---|---|---|---|
| **M1 Core Twin** | The fake water world: network, simulator, faults, database | A (+B on DB) | 0–6 | — |
| **M2 Brain** | Finds problems, acts automatically, proves its accuracy | B | 6–12 | M1 |
| **M3 Live API** | Connects the backend to the screen: REST + WebSocket + chaos controls | B (+D) | 10–14 | M1, M2 |
| **M4 Insights** | Forecast, recommendations, ₹, fair supply, Telegram | A | 8–16 | M1, M2 |
| **M5 3D Experience** | The 3 views and all the 3D models | C (+A from h16) | 1–22 (placeholders on mock data until M3) | M3 |
| **M6 Dashboard & Demo** | 2D panels, chaos panel, integration, README, rehearsal | D | 1–27 (mock data until M3) | M3, M4 |

---

### M1 — Core Twin

- **Contains:**
  - §11 contract (`CONTRACT.md`);
  - repo setup;
  - NeonDB + SQLite fallback (N4–N6);
  - network config (§7, S1);
  - simulation clock (S2);
  - demand, tank and pressure physics (S3–S6);
  - 30-day backfill (S7);
  - fault injection + labels (S8, S9);
  - JSON payloads (S10).
- **Output:** `python seed.py` fills the database; `python simulator.py --live` prints ticks; `inject()` works from a Python shell.
- **Done checks:**
  - [ ] 30 days × all sensors in NeonDB in under 60 s
  - [ ] Daily curve visible: morning and evening peaks, quieter weekends, low but non-zero night use for hostels
  - [ ] Clean data: no tank ever goes over 100%; water in = water out at every level (within the 1% meter noise)
  - [ ] Each fault type changes the right meters (leak on Zone A → Z1 rises, B1+B2+B3 stay the same)
  - [ ] Same seed → identical data
- **Review questions:** Do the curves look realistic on a quick chart? Are any faults too easy or too hard to detect? Does the network need more or fewer nodes for the 3D view?

### M2 — Brain

- **Contains:**
  - baseline that ignores alert periods (§8.2);
  - detectors D1–D7;
  - alert object with litres and ₹ lost;
  - automatic response R1–R5;
  - benchmark E1–E3.
- **Output:** `python benchmark.py` prints a precision, recall and time-to-detect table; alerts and actions are written to the DB.
- **Done checks:**
  - [ ] 30 clean days → **0** water alerts
  - [ ] Every M1 fault type is detected, with the correct type and **location**
  - [ ] Burst → valve closed automatically, within 1 tick of detection
  - [ ] Flatlined sensor → "Sensor fault", not "Leak"
  - [ ] Benchmark beats the basic threshold detector on every fault type
- **Review questions:** Which fault type scores worst, and why? Are the thresholds tuned to this one seed (overfitting)? Is every explanation understandable by a non-engineer?

### M3 — Live API

- **Contains:**
  - FastAPI app running the simulator and detectors in the same process;
  - every REST endpoint in §11;
  - WebSocket `/ws/live`;
  - `/api/inject`, `/api/valves`, `/api/sim`, `/api/reset`.
- **Output:** `uvicorn app:app` serves everything; frontend teams switch from mock data to live data.
- **Done checks:**
  - [ ] Every endpoint returns data in the §11 format (checked with curl)
  - [ ] WebSocket sends one message per tick at every speed
  - [ ] Inject → alert in the WebSocket stream in **under 5 s** (N1)
  - [ ] `/api/reset` returns to a clean state with no restart
  - [ ] Speed change and "jump to 02:00" work
- **Review questions:** Is any response too large for one tick per second? Does the frontend need any field that's missing? Does the app recover if NeonDB drops for 10 s?

### M4 — Insights

- **Contains:**
  - forecast + MAPE (A1, A2);
  - recommendations (A3);
  - ₹ tariff (A4);
  - fair-supply mode (A5);
  - water saving score (A6);
  - Telegram (UI9).
- **Output:** `/api/forecast`, `/api/recommendations`, `/api/supply` live; a Telegram message arrives for a burst.
- **Done checks:**
  - [ ] Forecast MAPE ≤ 15% on the last 7 days
  - [ ] At least 5 recommendation types (leak, waste, night use, tank schedule, fair supply), each naming a building and a number
  - [ ] Supply limit at 60% → tail-end index drops for end-of-line buildings, and fair mode evens it out
  - [ ] Telegram arrives in under 10 s for High and Critical alerts only
- **Review questions:** Would a facility manager actually act on each recommendation? Is the ₹ figure believable (check the real tariff)? Is fair-supply mode clear enough in under 30 s of demo?

### M5 — 3D Experience

- **Contains:**
  - View 1 Campus world (W1–W9);
  - View 2 Hardware close-up (H1–H12, wiring map §8.7.3);
  - View 3 Data journey (S-M1–S-M7);
  - camera moves between the views;
  - style guide §8.7.1.
- **Output:** the 3D app on live data; clicking a sensor box opens the hardware; an alert sends the red command packet that closes the valve.
- **Done checks:**
  - [ ] Every model has at least its L0 placeholder version, bound to live data
  - [ ] P0 models at the L1 detailed version (H1, H2, H3, H5, H6, H7, H9, H11, W1–W7, W9)
  - [ ] Chaos burst → red pipe + spray + valve turns, in sync with the alert
  - [ ] ≥ 30 fps on the demo laptop; first view loads in under 3 s
  - [ ] Every callout is in plain English and fits within 2 lines
- **Review questions:** Can someone new understand each view in under 10 seconds without being told? Is anything moving that doesn't follow real data? Which P1 model adds the most to the demo for its time?

### M6 — Dashboard & Demo

- **Contains:**
  - 2D panels UI1–UI8 and UI10;
  - chaos panel;
  - accuracy card;
  - integration with M5;
  - README (N3);
  - the demo script (§14);
  - recorded backup video;
  - submission.
- **Output:** one app, one demo, rehearsed.
- **Done checks:**
  - [ ] The full §14 demo runs **twice in a row** with no manual fix, in under 5 minutes
  - [ ] README: start with 2 commands, plus an architecture diagram, the detection method and the accuracy numbers
  - [ ] Backup video recorded; screenshots of the normal state and the alert state
  - [ ] Submitted at least 1 hour before the deadline
- **Review questions:** What did judges' attention drift away from in rehearsal? Which 20 seconds can we cut? What is the one sentence we want them to remember?

### Review log format (`REVIEW.md`, one block per module)

```
## M# — <name> — reviewed at hour <h>
Done checks: x/y passed (list any that failed)
Keep: ...
Improve now (before next module): ...
Improve later (only if time allows): ...
Cut: ...
```

## 19. References

- 3D: [React Three Fiber](https://github.com/pmndrs/react-three-fiber) · [drei](https://npmjs.com/package/@react-three/drei) · [gltfjsx](https://github.com/pmndrs/gltfjsx)
- Assets (CC0): [Kenney City Kit Commercial](https://kenney.nl/assets/city-kit-commercial) · [Suburban](https://kenney.nl/assets/city-kit-suburban) · [Industrial](https://opengameart.org/content/city-kit-industrial) · [Poly Haven](https://polyhaven.com)
- Style inspiration only (no reuse without permission): [learn-esp32](https://learn-esp32.vercel.app/) · [learn-arduino](https://learn-arduino-red.vercel.app/), both by Dilum Sanjaya
- Optional board artwork (MIT): [wokwi-elements](https://github.com/wokwi/wokwi-elements)
- Water physics (P2): [WNTR, US EPA](https://github.com/USEPA/WNTR) · [epanet-js](https://github.com/modelcreate/epanet-js)
- Benchmarks (P2): [LeakDB](https://github.com/KIOS-Research/LeakDB) · [BattLeDIM](https://zenodo.org/record/4017658)
- Hardware datasheet: [YF-S201 (Components101)](https://components101.com/sensors/yf-s201-water-flow-measurement-sensor)
- Design reference for pipe/tank widgets: [ThingsBoard SCADA fluid widgets](https://thingsboard.io/docs/reference/widgets/widget-library/traditional-scada-fluid-system/)
