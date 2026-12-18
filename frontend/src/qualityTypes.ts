export type QualityReading = {
  ts: string | null; tds_ppm: number; turbidity_ntu: number | null; temperature_c: number
  tds_voltage: number; turbidity_voltage: number | null; valid: boolean; within_limits: boolean
}
export type QualityState = {
  reading: QualityReading; preset: string; limits: { tds_ppm: number; turbidity_ntu: number }
  status: string; reason: string; valve: 'OPEN' | 'CLOSED'; mode: string; calibrated: boolean
  can_acknowledge: boolean; good_samples: number; bad_samples: number
  history: QualityReading[]; events: { ts: string | null; text: string }[]; disclaimer: string
}
export const DEVICE_INFO: Record<string, { title: string; pin: string; text: string }> = {
  esp32: { title: 'ESP32 DevKit V1', pin: 'ADC1 + Wi-Fi · 3.3 V logic', text: 'Virtual controller: samples the two analogue channels and the digital temperature probe. Python runs the simulation and interlock; no firmware or physical hardware is executing.' },
  tds: { title: 'TDS probe & interface', pin: 'Analogue out → GPIO 34 / ADC1', text: 'Estimates dissolved solids. Synthetic voltage is compensated to 25 °C using a 2%/°C coefficient and a demo linear conversion. TDS is not a test for pathogens or specific contaminants.' },
  turbidity: { title: 'Optical turbidity sensor', pin: 'Output → 10kΩ / 20kΩ divider → GPIO 35', text: 'Cloudiness attenuates the received light. The 2:3 divider keeps the illustrated 0–4.5 V interface below 3.3 V. The demo uses a synthetic linear transfer curve, not a manufacturer calibration.' },
  temperature: { title: 'DS18B20 waterproof probe', pin: 'DQ → GPIO 4 · 4.7kΩ pull-up to 3.3 V', text: 'A digital 1-Wire probe measures temperature for TDS compensation. Warm water is shown as context, not independently labelled unsafe.' },
  relay: { title: 'Relay / valve driver', pin: 'GPIO 26 → compatible driver → relay IN', text: 'A 3.3 V-compatible input driver switches a separate 12 V supply. The relay coil driver needs suppression; D3 is the flyback diode across the solenoid (cathode at +12 V). Never power a valve from an ESP32 pin.' },
  valve: { title: 'V-Q · quality isolation valve', pin: '12 V normally closed · independent interlock', text: 'Two consecutive failed checks close the campus source valve. Tanks retain their existing water. Three recovered samples and an operator acknowledgement are required to reopen; leak-isolation valves stay independent.' },
  oled: { title: 'SSD1306 OLED', pin: 'SDA → GPIO 21 · SCL → GPIO 22', text: 'Displays live indicators, monitoring status and the quality valve state. It deliberately avoids claiming the water is safe to drink.' },
}
