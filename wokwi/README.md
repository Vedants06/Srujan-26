# Wokwi sensor-node simulation: one ESP32, both modules

The **Combined circuit** from the app, running as real firmware in the [Wokwi](https://wokwi.com) simulator, fed with
numbers from the PureIT twin. One ESP32 reads the pipe side (flow, pressure, tank level, line valve) AND the
water-quality side (TDS, turbidity, temperature, source valve V-Q). Wokwi's browser version runs on Wokwi's servers,
so it reaches us through a tunnel.

## One data flow
```
twin (simulator + quality station) -> signals.py (read-only feed) -> ngrok -> ESP32 firmware in Wokwi
   one line per request: flow, pressure, tank, line valve | TDS, turbidity, temperature, source valve | sim time
ESP32 turns each number into the signal a real sensor would make, reads it back on its own pin, shows it on the
OLED and Serial monitor, and drives two relays (line valve, source valve V-Q).
```

## Pins (same as the Combined circuit tab in the app)
| What | Pin | How it is simulated |
|---|---|---|
| Flow (YF-S201) | 33 out -> 27 in | pulses, 7.5 Hz per L/min, counted by an interrupt |
| Pressure | 14 out -> 32 in | 100 Hz PWM, duty 10-90% = 0-5 bar |
| TDS | 16 out -> 34 in | 100 Hz PWM, duty 10-90% = 0-1000 ppm |
| Turbidity | 17 out -> 35 in | 100 Hz PWM, duty 10-90% = 0-10 NTU; silence = sensor out |
| Temperature (DS18B20) | 4 | real 1-Wire part with a 4.7k pull-up (its value is a slider in Wokwi) |
| Tank level (HC-SR04) | 5 trig, 18 echo | wired and read; distance is a slider. Tank % comes from the feed |
| Line valve relay | 26 | HIGH = open, green LED |
| Source valve V-Q relay | 25 | HIGH = open, blue LED |
| OLED | 21 SDA, 22 SCL | flow, pressure, tank, TDS, turbidity, temperature, both valves |
| Playback button | 15 | forces playback on and off |

If you used the earlier single-box version: pressure moved from 25/34 to 14/32, and the button from 4 to 15, to make room.

## Run it (live)
1. Start the twin as usual (`uvicorn app:app --port 8000` in `backend/`).
2. Start the read-only feed (a separate port so the chaos / reset buttons are never exposed):
   `cd backend && python signals.py`. It prints a key. To keep a fixed key, set `SIGNAL_KEY` in `.env`.
3. Open the tunnel to the feed port only: `ngrok http 8001`. Copy the `https://….ngrok-free.app` address.
4. On wokwi.com start a new **ESP32** project. Replace its files with the ones in this folder
   (`sketch.ino`, `diagram.json`, `libraries.txt`, `playback.h`). `libraries.txt` now also lists OneWire and DallasTemperature.
5. In `sketch.ino` set `FEED` (the ngrok address), `KEY`, and `NODE` (`B1`..`B6`, `Z1`, `Z2`, `M0`). Press play.
6. Fire a fault from the Chaos panel, for example Burst Zone A. The OLED, the Serial monitor and the relay LED follow.

Stop `ngrok` after the demo. Anyone with the address and key can read the feed until then (it is read-only).

## Fallback (no internet / tunnel down)
- After 3 failed fetches the firmware replays `playback.h` and shows `PLAYBACK` on the OLED. It goes back to live by itself.
- The blue button forces playback on and off.
- Regenerate the recording: `cd backend && python make_playback.py B3 --burst`. The burst version ends in a combined
  incident: a pipe burst (line valve closes) while the source water turns muddy (V-Q closes). Drop `--burst` for plain
  recorded data. The backend must be running, because it reads the last 24 hours from it.

## What is real and what is emulated
Wokwi has no YF-S201 or pressure sensor, and its HC-SR04 distance can only be moved by hand. So the sketch makes the
signals those sensors would make and wires them back into the pins it reads:
- **Flow:** pulses on pin 33 (7.5 Hz per L/min) looped to pin 27 and counted by an interrupt. Tested: 30 L/min in, 30.0 L/min measured.
- **Pressure, TDS, turbidity:** 100 Hz PWM signals (duty 10-90% = full scale) looped back and timed with `pulseIn`. Tested: pressure
  3.0, 2.4 and 1.2 bar in, the same out. Wokwi cannot drive an analog voltage from code (a DAC into the ADC read noise), so a
  real box would use the sensors' analog outputs and ADC reads instead. TDS and turbidity use the same trick as pressure.
- **Temperature:** the DS18B20 is a real 1-Wire part, but Wokwi sets its value by hand, so the display shows the twin's temperature
  and the Serial monitor shows both.
- **Valves and display:** the two relays and the OLED follow the feed. The twin keeps the decision (V-Q closes after two failed
  quality checks); the firmware does not override it.
- The HC-SR04 is wired and read, but its value only reaches the Serial monitor; the tank level comes from the feed.

## Status
The combined version compiled and ran in Wokwi in playback mode with a short test recording: flow (up to the sensor's 30 L/min
cap), pressure, tank, TDS, turbidity, temperature probe, and both valve states all followed in the Serial monitor, including a burst with the line valve
shut and V-Q closed. Not checked yet: the live feed through the tunnel, the relay LEDs and OLED text on screen, and the full
97-row `playback.h`. Wokwi's free compile takes about a minute, and the simulation runs slowly
(a few % of real speed in a background browser tab), so give it a moment after pressing play.

## Show it inside the app (Circuit button)
The hardware view has a **Circuit** button that opens this simulation in a window over the app.
1. Sign in at wokwi.com, paste the four files into an ESP32 project, and **Save**. If you saved the older single-box project, replace its four files and save again; the link stays the same. Copy the project link (`https://wokwi.com/projects/<id>`).
2. Create `frontend/.env.local` containing `VITE_WOKWI_URL=<that link>` and restart `npm run dev`.
Embedding Wokwi in another page is not officially documented by Wokwi, so check it works before the demo.
