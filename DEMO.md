# PureIT — 5-minute demo script

Rehearse with a timer. Each step says **what to click** and **what to say**. The chaos panel is bottom-left; view tabs are top.

## Before the judges arrive (10 min)

1. Start the API (WhatsApp **on**) and the 3D app:
   ```powershell
   cd C:\srujan\aquatwin\backend; python -m uvicorn app:app --port 8000
   ```
   ```powershell
   cd C:\srujan\aquatwin\frontend; npm run dev
   ```
2. Open **http://localhost:5173** in Chrome, full screen (F11). Check `?fps` once: it should show 30+ fps.
3. **WhatsApp:** everyone whose phone should buzz sends "hi" to **+1 555 630 9610** (until Meta approves the `aquatwin_alert` template).
4. Chaos panel → **Reset**, then **08:00**. Speed **12×**. Click **Campus** to centre the camera.
5. Optional sanity run (API must be running **with phone alerts off**, or every check messages the team): `python demo_check.py 1`.
6. Bright hall or projector? On the dashboard, switch on **Projector mode** (high-contrast light theme). It is remembered after a refresh. The language menu next to it switches the dashboard labels to Hindi or Marathi.

## The script

| Time | Click | Say |
|---|---|---|
| **0:00** | **Campus** (slowly orbit) | "Water networks lose water through leaks and overflowing tanks that nobody notices for days, because no one watches the meters continuously. This is a digital twin of a campus network: 6 buildings, 2 zones, 30 virtual flow, level and consumption sensors, live. Blue dots are water; the tanks fill and drain as people use it." |
| **0:30** | Chaos **Burst Zone A** | "Let's break a pipe." *(Spray; the Zone A pipe turns red; V-A closes; alarm; WhatsApp buzzes.)* "Caught in the same 5-minute reading, located to **the exact pipe**, valve closed automatically, ₹ counter stopped. Manual inspection would take days." |
| **1:10** | Click the **Burst** alert (right) | "Every alert explains itself: the readings that triggered it, what was done, what to do next." *Close.* |
| **1:30** | **Reset**, **Toilet leak Hostel B** (jumps to 02:00, sky goes dark) | "Small leaks hide in daytime use. At 2 a.m. use should be near zero, so a running toilet stands out: litres and ₹ per day." |
| **2:00** | **Overflow Canteen tank** | "Tank level monitoring: the float valve is stuck, the tank overflows, the inlet closes by itself." |
| **2:20** | **Stuck meter Canteen** | "And a broken sensor is reported as a sensor fault, not a fake leak." |
| **2:40** | **Dashboard** (the Overview tab shows the live network map, every building's status and the water balance), then the **Usage patterns** tab | "30 days of history, analysed: weekdays use 162 kL, weekends 106, so weekend pumping can drop a third. Hostel A is the biggest user. Every building against its litres-per-person norm, peak hours, night-time use." |
| **3:10** | Dashboard → **Forecast & actions** tab | "Future demand: next week's requirement, per day. The left half of the chart is last week: the forecast we made a week earlier against what really happened, 3–4% error. And recommendations with ₹ per month." |
| **3:35** | Dashboard → **Fair supply** tab: *Supply 60%*, then **Share fairly** | "When supply is short, the buildings at the end of the line run dry first." Point at the right panel: the same 48 hours simulated both ways, nearest-first vs shared fairly, and the worst-served building's share. "Fair mode shares the shortage evenly." |
| **4:00** | Dashboard → **Detection accuracy** tab | "Measured, not claimed: 100 random faults it had never seen. 99.5% of alerts were real, versus 58% for a simple threshold." |
| **4:20** | Click a sensor box → **Hardware** (20 s), then **Data journey** (10 s) | "No hardware needed, but each simulated device matches a cheap real part (an ESP32 and standard sensors), so this deploys as-is. Here's the reading travelling to the alert." |
| **4:50** | Hold up the phone | "And the right person gets it on WhatsApp, in English, Hindi or Marathi." |

**PS03 coverage, if a judge asks:** virtual flow / level / consumption sensors → 0:00 · central dashboard → 2:40 · unusual flow + leak detection → 0:30, 1:30 · tank levels → 2:00 · automatic alerts + wastage → every step · historical analysis → 2:40 · future requirements → 3:10 · recommendations → 3:10 · distribution efficiency → 3:35.

## If something goes wrong

- **Nothing moves:** check the clock in the header is ticking. If not, press ▶ Play in the chaos panel. If it says "connecting…", restart the API.
- **Camera lost:** click the current view tab again.
- **Too many old alerts:** ↺ Reset.
- **Chaos panel hidden on the dashboard:** it folds away there so it doesn't cover the charts; click its title to open it.
- **Judges want a handout:** Dashboard → **Report** prints a one-page summary (Save as PDF in the print dialog).
- **No WhatsApp:** the recipient hasn't messaged the test number in the last 24 h. Show the in-app alert instead.
- **Total failure:** play the backup video (record one full run of this script with Win + Alt + R / Xbox Game Bar).
