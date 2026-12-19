// PureIT sensor node, simulated in Wokwi: ONE ESP32 reading the pipe sensors AND the water-quality probes.
// Our twin's numbers arrive over Wi-Fi (read-only feed, see backend/signals.py), are turned back into the electrical
// signals the real sensors would make, and then read by this firmware exactly as it would on a real box.
//   pipe side
//     flow      YF-S201 pulses (7.5 Hz per L/min), counted by an interrupt           pin 33 -> wire -> pin 27
//     pressure  PWM transmitter, 100 Hz, duty 10-90% = 0-5 bar, timed by pulseIn      pin 14 -> wire -> pin 32
//     level     HC-SR04 on pins 5 / 18 (distance slider only: Wokwi cannot move it from code); tank % comes from the feed
//     line valve  relay on pin 26 (HIGH = open, green LED)
//   water-quality side
//     TDS       PWM transmitter, duty 10-90% = 0-1000 ppm                              pin 16 -> wire -> pin 34
//     turbidity PWM transmitter, duty 10-90% = 0-10 NTU (no signal = sensor out)       pin 17 -> wire -> pin 35
//     temperature  DS18B20 on 1-Wire pin 4 (its value is a slider in Wokwi; the twin's value is shown on the display)
//     source valve V-Q  relay on pin 25 (HIGH = open, blue LED)
//   Wokwi cannot drive an analog voltage from code, so the real-box ADC reads of pressure, TDS and turbidity are not simulated.
// If the feed is unreachable it replays recorded data (playback.h), also forced by the blue button on pin 15.
#include <WiFi.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <Wire.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <esp_timer.h>
#include "playback.h"

// ---- settings: fill these in ---------------------------------------------------------------------------------
const char *FEED = "https://YOUR-TUNNEL.ngrok-free.app";   // what `ngrok http 8001` prints
const char *NODE = "B3";                                    // B1..B6, Z1, Z2 or M0
const char *KEY = "YOUR_SIGNAL_KEY";                        // what `python signals.py` prints
const uint32_t POLL_MS = 2000;                              // how often to ask for new numbers
const float PRESS_TRIM_BAR = 0.0f;                          // calibration knob: real sensors read a little off
// ----------------------------------------------------------------------------------------------------------------

const int PIN_FLOW_IN = 27, PIN_FLOW_OUT = 33, PIN_PRESS_IN = 32, PIN_PRESS_OUT = 14;
const int PIN_TDS_IN = 34, PIN_TDS_OUT = 16, PIN_NTU_IN = 35, PIN_NTU_OUT = 17;
const int PIN_RELAY = 26, PIN_RELAY_Q = 25, PIN_TRIG = 5, PIN_ECHO = 18, PIN_DS = 4, PIN_BTN = 15;

Adafruit_SSD1306 oled(128, 64, &Wire, -1);
OneWire oneWire(PIN_DS);
DallasTemperature ds(&oneWire);

struct Sample { float flow, bar, level; bool open; float tds, ntu, temp; bool vq; };
Sample cur = {0, 3.0f, 80.0f, true, 245.0f, 0.6f, 25.0f, true};
bool live = false, forced = false, btnWas = false;
int fails = 0;
uint32_t pbIndex = 0, lastPoll = 0, lastMeasure = 0, lastPulses = 0;
float measFlow = 0, measBar = 0, measTds = 0, measNtu = -1, echoCm = -1, probeC = -127;

// ---- sensor emulation (stands in for the real sensors) ----
volatile uint32_t pulses = 0;
void IRAM_ATTR onPulse() { pulses++; }

esp_timer_handle_t pulseTimer;
bool pulseLevel = false, timerOn = false;
void pulseCb(void *) { pulseLevel = !pulseLevel; digitalWrite(PIN_FLOW_OUT, pulseLevel); }

void emulateFlow(float lpm) {
  lpm = min(lpm, 30.0f);                                // a YF-S201 tops out at 30 L/min (bigger pipes get bigger sensors)
  if (timerOn) { esp_timer_stop(pulseTimer); timerOn = false; }
  digitalWrite(PIN_FLOW_OUT, LOW);
  if (lpm < 0.2f) return;
  esp_timer_start_periodic(pulseTimer, (uint64_t)(1000000.0f / (2.0f * 7.5f * lpm)));   // toggles twice per pulse
  timerOn = true;
}

// hardware PWM; two spellings across ESP32 core versions. Channel numbers matter only on the older core.
void pwmStart(int pin, int channel) {
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcAttach(pin, 100, 10);
#else
  ledcSetup(channel, 100, 10);
  ledcAttachPin(pin, channel);
#endif
}
void pwmDuty(int pin, int channel, float fraction) {
  int duty = (int)(constrain(fraction, 0.0f, 0.90f) * 1023);
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcWrite(pin, duty);
#else
  ledcWrite(channel, duty);
#endif
}

// A transmitter encodes its reading as duty 10-90%. 0 duty (silence) means "no signal / sensor out".
float encode(float value, float full) { return 0.10f + 0.80f * constrain(value, 0.0f, full) / full; }
float decode(float duty, float full) { return (duty - 0.10f) / 0.80f * full; }

void emulateWater() {
  pwmDuty(PIN_PRESS_OUT, 0, encode(cur.bar, 5.0f));
  pwmDuty(PIN_TDS_OUT, 1, encode(cur.tds, 1000.0f));
  pwmDuty(PIN_NTU_OUT, 2, cur.ntu < 0 ? 0.0f : encode(cur.ntu, 10.0f));
}

// ---- what the real firmware does with the signals ----
float readDuty(int pin) {                                           // -1 when nothing is coming in
  unsigned long hi = pulseIn(pin, HIGH, 50000), lo = pulseIn(pin, LOW, 50000);
  return (!hi || !lo) ? -1.0f : (float)hi / (hi + lo);
}

float readEchoCm() {
  digitalWrite(PIN_TRIG, LOW); delayMicroseconds(2);
  digitalWrite(PIN_TRIG, HIGH); delayMicroseconds(10);
  digitalWrite(PIN_TRIG, LOW);
  unsigned long us = pulseIn(PIN_ECHO, HIGH, 30000);
  return us ? us / 58.0f : -1;
}

// ---- where the numbers come from ----
bool fetchLive(Sample &s) {
  if (WiFi.status() != WL_CONNECTED) return false;
  String url = String(FEED) + "/signals/" + NODE + "?key=" + KEY;
  WiFiClient plain;
  WiFiClientSecure tls;
  tls.setInsecure();                                    // simulation only: no certificate pinning
  HTTPClient http;
  bool began = strncmp(FEED, "https", 5) == 0 ? http.begin(tls, url) : http.begin(plain, url);
  if (!began) return false;
  http.addHeader("ngrok-skip-browser-warning", "1");
  http.setTimeout(4000);
  bool ok = false;
  if (http.GET() == 200) {
    String body = http.getString();     // "flow,bar,level,open,tds,ntu,temp,vq,sim_time"
    int open = 1, vq = 1;
    ok = sscanf(body.c_str(), "%f,%f,%f,%d,%f,%f,%f,%d", &s.flow, &s.bar, &s.level, &open, &s.tds, &s.ntu, &s.temp, &vq) == 8;
    s.open = open != 0;
    s.vq = vq != 0;
  }
  http.end();
  return ok;
}

void nextPlayback(Sample &s) {
  const float *r = PB[pbIndex++ % PB_N];
  s = {r[0], r[1], r[2], r[3] > 0.5f, r[4], r[5], r[6], r[7] > 0.5f};
}

void poll() {
  Sample s;
  if (!forced && fetchLive(s)) { live = true; fails = 0; cur = s; }
  else if (forced || ++fails >= 3) { live = false; nextPlayback(cur); }   // 3 misses in a row -> replay
  else return;                                                            // one miss: keep last values
  emulateFlow(cur.flow);
  emulateWater();
  digitalWrite(PIN_RELAY, cur.open ? HIGH : LOW);
  digitalWrite(PIN_RELAY_Q, cur.vq ? HIGH : LOW);
}

void draw() {
  oled.clearDisplay();
  oled.setTextSize(1);
  oled.setTextColor(SSD1306_WHITE);
  oled.setCursor(0, 0);  oled.printf("%s  %s", NODE, live ? "LIVE" : "PLAYBACK");
  oled.setCursor(0, 10); oled.printf("F %.1f L/m  P %.2f b", measFlow, measBar);
  oled.setCursor(0, 20);
  if (cur.level >= 0) oled.printf("Tank %.0f%%  Line %s", cur.level, cur.open ? "OPEN" : "SHUT");
  else oled.printf("Line valve %s", cur.open ? "OPEN" : "SHUT");
  oled.setCursor(0, 32); oled.printf("TDS %.0f ppm", measTds);
  oled.setCursor(0, 42);
  if (measNtu >= 0) oled.printf("NTU %.1f  T %.1f C", measNtu, cur.temp); else oled.printf("NTU --    T %.1f C", cur.temp);
  oled.setCursor(0, 54); oled.printf("Source V-Q %s", cur.vq ? "OPEN" : "CLOSED");
  oled.display();
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_FLOW_IN, INPUT);
  pinMode(PIN_FLOW_OUT, OUTPUT);
  pinMode(PIN_PRESS_IN, INPUT);
  pinMode(PIN_TDS_IN, INPUT);
  pinMode(PIN_NTU_IN, INPUT);
  pinMode(PIN_RELAY, OUTPUT);
  pinMode(PIN_RELAY_Q, OUTPUT);
  pinMode(PIN_TRIG, OUTPUT);
  pinMode(PIN_ECHO, INPUT);
  pinMode(PIN_BTN, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(PIN_FLOW_IN), onPulse, RISING);
  esp_timer_create_args_t args = {};
  args.callback = pulseCb;
  args.name = "flow-pulses";
  esp_timer_create(&args, &pulseTimer);
  pwmStart(PIN_PRESS_OUT, 0);
  pwmStart(PIN_TDS_OUT, 1);
  pwmStart(PIN_NTU_OUT, 2);
  ds.begin();
  ds.setResolution(9);                                       // fast conversion (94 ms) so the 1 s measuring loop is not held up

  Wire.begin(21, 22);
  oled.begin(SSD1306_SWITCHCAPVCC, 0x3C);
  oled.clearDisplay(); oled.setCursor(0, 0); oled.print("PureIT node "); oled.print(NODE);
  oled.setCursor(0, 14); oled.print("connecting Wi-Fi..."); oled.display();

  WiFi.begin("Wokwi-GUEST", "", 6);
  for (int i = 0; i < 20 && WiFi.status() != WL_CONNECTED; i++) delay(500);   // then falls back to playback
  Serial.printf("Wi-Fi %s\n", WiFi.status() == WL_CONNECTED ? "connected" : "not connected (playback mode)");
  poll();
}

void loop() {
  bool btn = digitalRead(PIN_BTN) == LOW;                 // blue button: force playback on / off
  if (btn && !btnWas) { forced = !forced; fails = 0; lastPoll = 0; }
  btnWas = btn;

  if (millis() - lastPoll >= POLL_MS) { lastPoll = millis(); poll(); }

  uint32_t now = millis();
  if (now - lastMeasure >= 1000) {
    uint32_t n = pulses - lastPulses;                      // pulses counted in this window
    lastPulses = pulses;
    measFlow = n * 1000.0f / (now - lastMeasure) / 7.5f;   // pulses/s / 7.5 = L/min
    lastMeasure = now;
    float d = readDuty(PIN_PRESS_IN);   if (d >= 0) measBar = decode(d, 5.0f) + PRESS_TRIM_BAR;
    d = readDuty(PIN_TDS_IN);           if (d >= 0) measTds = decode(d, 1000.0f);
    d = readDuty(PIN_NTU_IN);           measNtu = d >= 0 ? decode(d, 10.0f) : -1;   // silence = turbidity sensor out
    echoCm = readEchoCm();
    ds.requestTemperatures();
    probeC = ds.getTempCByIndex(0);
    draw();
    Serial.printf("[%s] flow %.1f L/min  pressure %.2f bar  tank %.0f%%  line %s | TDS %.0f ppm  turbidity %.1f NTU  temp %.1f C (probe %.1f)  V-Q %s | echo %.0f cm\n",
                  live ? "live" : "playback", measFlow, measBar, cur.level, cur.open ? "open" : "shut",
                  measTds, measNtu, cur.temp, probeC, cur.vq ? "open" : "CLOSED", echoCm);
  }
}
