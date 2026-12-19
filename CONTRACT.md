# CONTRACT — PureIT

Agreed shapes for every part of the system. If you change something here, tell the whole team **before** you merge.

## Time and units

- Simulation tick = **5 simulated minutes**.
- History runs for 30 days from `2026-11-18T00:00`. Live mode continues from `2026-12-18T00:00`.
- Timestamps are ISO-8601 simulation time, with no timezone (`2026-12-18T02:35:00`).
- Units:
  - flow: **L/min**
  - tank level: **%** of capacity
  - pressure: **bar**
  - volume: **L**
  - money: **₹**

## Sensor IDs

| ID | Type | Unit | Where |
|---|---|---|---|
| `M0` | flow | L/min | Main meter after pump P1 (trunk inlet) |
| `Z1`, `Z2` | flow | L/min | Zone A / Zone B meters |
| `B1`…`B6` | flow | L/min | Building inlet meter (into service pipe → tank) |
| `C1`…`C6` | flow | L/min | Building consumption meter (tank → taps) |
| `L1`…`L6` | level | % | Rooftop tank level |
| `PR_M0`, `PR_Z1`, `PR_Z2`, `PR_B1`…`PR_B6` | pressure | bar | Next to the matching flow meter |

## Pipes, valves and buildings

| Pipe | From → to | Upstream valve | Water balance check |
|---|---|---|---|
| `T1` trunk | M0 → zone tees | pump P1 | `M0 − (Z1 + Z2)` |
| `ZA` zone A | Z1 → buildings 1–3 | `V-A` | `Z1 − (B1 + B2 + B3)` |
| `ZB` zone B | Z2 → buildings 4–6 | `V-B` | `Z2 − (B4 + B5 + B6)` |
| `S1`…`S6` service | B# → tank # | `V-1`…`V-6` | `B# − C# − ΔTank#/Δt` |

Buildings: `1` Hostel A, `2` Hostel B, `3` Canteen (zone A); `4` Academic 1, `5` Academic 2, `6` Workshop (zone B).
The full layout, including the 3D positions, is in `backend/network.py`. It is served as-is by `GET /api/network`.

## Sensor payload (one per sensor per tick)

```json
{ "sensor_id": "B3", "type": "flow", "node": "Canteen inlet",
  "ts": "2026-12-18T02:35:00", "value": 42.5, "unit": "L/min" }
```
`value` is `null` when a sensor drops out (sensor_fault `dropout`).

## Fault injection

`inject(type, target, magnitude, duration_min, kind)`. The API (M3) exposes it as `POST /api/inject` with the same fields.

| type | target | magnitude (default) | Meaning |
|---|---|---|---|
| `leak` | pipe `T1`/`ZA`/`ZB`/`S1`…`S6` | L/min (20) | Hidden leak on a pipe |
| `burst` | pipe | L/min (500) | Large leak that also drops the pressure |
| `overflow` | building `1`…`6` | — | Float valve stuck open → tank spills |
| `tap_left_open` | building | L/min (8) | Extra consumption (running toilet or open tap) |
| `sensor_fault` | sensor ID | — | `kind`: `flatline` \| `spike` \| `dropout` |
| `supply_cut` | — | fraction 0–1 (0.4) | Supply available to the tanks reduced by this fraction |

Every fault is recorded as `{id, type, target, magnitude, kind, start, end}`. `end` is `null` while it is still active. This record is the ground truth used to measure detection accuracy.

## WebSocket `/ws/live` (M3), one message per tick (plus a snapshot on connect)

```json
{ "sim_time": "2026-12-18T02:35:00", "speed": 12, "paused": false,
  "readings": { "M0": 312.4, "B3": 42.5, "L3": 63.1, "...": "all 30 sensors" },
  "valves": { "V-A": "OPEN", "V-3": "CLOSED" }, "pump": "ON",
  "new_alerts": [], "new_actions": [],
  "open_alerts": [ "alert objects, for live ₹ counters" ],
  "faults": [ "active injected faults, for the chaos panel" ],
  "totals": { "litres_lost": 2500, "rupees_lost": 62.5, "litres_saved": 119399 },
  "supply": { "limit": null, "fair": false, "index": { "1": 1.0, "6": 0.42 } } }
```
After a `jump_to`, one message carries every alert and action raised during the jump.

## REST (M3, built)

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/network` | Layout from `network.py` |
| GET | `/api/state` | Latest tick message (same shape as the WebSocket message) |
| GET | `/api/readings?sensor=M0,C1&frm=&to=&res=60` | History, one or more sensors → `{M0: [{ts, value}]}`. Default: the last 24 sim-hours. `res` = bucket size in minutes (averages). `to` is inclusive |
| GET | `/api/alerts?status=` | Newest first. Status: `open` / `mitigated` / `resolved` |
| GET | `/api/alerts/{id}` | Alert + `history` (its sensors, 2 h before → end) + `actions` |
| POST | `/api/alerts/{id}/resolve` | Operator closes an alert |
| POST | `/api/inject` | Fault injection (fields as above) → the fault record |
| GET | `/api/faults` · POST `/api/faults/{id}/clear` | Active + all faults · stop one early |
| POST | `/api/valves/{id}` `{state}` | `OPEN` / `CLOSED` → logged as a manual action |
| POST | `/api/pump` `{on}` | Start / stop pump P1 |
| POST | `/api/sim` `{speed, paused, jump_to}` | speed 0.5–120 ticks/s (default 12). `jump_to` "HH:MM" fast-forwards with the brain watching every tick |
| POST | `/api/reset` | Back to the clean state at the end of the history; wipes live rows, alerts, actions and faults |
| GET | `/api/score` | Latest benchmark run (404 until `benchmark.py` has run) |
| GET | `/api/forecast?building=campus\|1..6` | 7-day hourly forecast with band (`hourly[{ts,value,lo,hi}]` L/min), `daily[{date,litres}]`, `next_7d_litres`, `change_pct`, `trend_pct_per_week`, `mape_daily_pct`, `backtest[{ts,actual,predicted}]` (last 7 days, forecast made a week earlier) |
| GET | `/api/recommendations` | `[{kind, priority, building, text, litres_per_day, rupees_per_month}]`, most urgent first. Kinds: burst, leak, overflow, night_flow, waste, tank_low, sensor, fair_supply, fixtures, tank_schedule, night_use |
| GET | `/api/patterns?days=30` | Historical consumption analysis: `campus` (avg/day, weekday vs weekend, busiest day, week trend), `buildings[]` (per day, weekday/weekend, peak hour, litres per person vs norm, 02–04 h share, week trend, 24 h profile), `daily[]` (litres per building per day), `findings[]` (plain-English takeaways) |
| GET | `/api/scores` | Water saving score: `{campus, buildings: {id: {name, score, lpcd, norm_lpcd, reasons}}}` |
| GET/POST | `/api/supply` `{limit, fair}` | `limit` = share of campus average demand (0.2–1.5, `null` = no limit); `fair` = share the shortage by need. Returns `{limit, fair, index: {building: served ÷ normal over 24 h}}` |
| GET | `/api/supply/compare?limit=0.6&hours=48` | What-if: each building's water used ÷ its use with no limit, simulated for `hours` both ways → `{limit, hours, unfair: {building: share}, fair: {building: share}}` |
| GET | `/api/nrw` | Non-revenue water, last 24 h: pumped in − used at taps − change in tank storage → `{input_l, used_l, storage_l, nrw_l, nrw_pct, now_lpm, rupees_per_day, hourly[{ts, lpm}]}` |
| GET | `/api/nightflow` | Mean use 02:00–04:00, last 7 nights → `{campus: {last_lpm, usual_lpm, change_pct, nights}, buildings: [{id, name, last_lpm, usual_lpm, per_person_lph, nights}]}` |

Errors: 400 for bad input, 404 for unknown ids. Interactive docs: `http://127.0.0.1:8000/docs`.

## Database (NeonDB Postgres, or SQLite when `DATABASE_URL` is unset)

| Table | Columns | Owner |
|---|---|---|
| `sensors` | id, type, unit, node, building, zone | M1 |
| `readings` | ts, sensor_id, value (index on sensor_id, ts) | M1 |
| `faults` | id, type, target, magnitude, kind, start_ts, end_ts | M1 |
| `alerts` | id, type, severity, location, start_ts, end_ts, litres_lost, rupees_lost, status, explanation, action, details (JSON: sensors, readings, location_name) | M2 |
| `actions` | id, ts, alert_id, action (`close_valve` / `stop_pump`), target, saved_l | M2 |
| `benchmark_runs` | id, ts, results (JSON from `benchmark.py`) | M2 |

## Alert object (M2, `brain.public()`)

```json
{ "id": 1, "type": "burst", "severity": "critical", "location": "ZA", "location_name": "Zone A pipe",
  "start": "2026-12-18T10:00:00", "end": "2026-12-18T10:05:00", "duration_min": 10,
  "litres_lost": 2500, "rupees_lost": 62.5, "status": "mitigated",
  "explanation": "Zone A pipe: sudden loss of 500 L/min and pressure fell 1.92 bar. Pipe burst.",
  "action": "Closed valve V-A automatically", "sensors": ["Z1", "B1", "B2", "B3", "PR_Z1"],
  "readings": { "Z1": 640.2, "PR_Z1": 0.81 } }
```
- `type`: `burst` | `leak` | `overflow` | `tank_low` | `night_flow` | `waste` | `sensor_fault`
- `severity`: `critical` | `high` | `medium` | `low` | `info`
- `location`: a pipe (`T1`, `ZA`, `S3`), a building (`1`…`6`) or a sensor ID
- `status`: `open` → `resolved` when the condition clears for 30 min; `mitigated` when an automatic action fired (stays until an operator resolves it)

The network layout is config (`network.py`), not database tables. It never changes at runtime.

## Optional quality station extension

`GET/POST /api/quality` controls a deterministic source-water station. POST body:
`{operation: "preset"|"calibrate"|"close"|"acknowledge", value?: string}`. Presets are
`clear`, `muddy`, `salty`, `warm`, `sensor_dropout`. Samples share the campus five-minute
tick. The separate V-Q interlock stops source inflow without changing V-A/V-B/V-1..6.
Two failed samples latch closed; three good samples permit explicit acknowledgement.
No forced-open command exists. WebSocket snapshots add `quality` (without history);
full history/events come from GET. Live records use portable `quality_readings`
with JSON-as-TEXT. This extension does not change existing sensor IDs or detector
contracts and does not certify water as potable. Physical circuit execution/Proteus
and real firmware are not implemented.
