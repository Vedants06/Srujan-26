"""Synthetic source-water station; not a potability test or real ESP32 firmware.

One tick shares the campus clock. A dedicated normally-closed V-Q valve has a
latched interlock: two bad samples isolate; three good samples permit acknowledgement.
No quality command can open the leak detector's independent valves or restart a pump.
"""
import math
from collections import deque

PRESETS = {'clear', 'muddy', 'salty', 'warm', 'sensor_dropout'}
LIMITS = dict(tds_ppm=500, turbidity_ntu=5)


class QualityStation:
    def __init__(self):
        self.preset = 'clear'
        self.tick = 0
        self.clear_voltage = 3.0
        self.calibrated = False
        self.pending = False
        self.mode = 'AUTO'
        self.valve = 'OPEN'
        self.latched = False
        self.good = self.bad = 0
        self.events = deque(maxlen=50)
        self.history = deque(maxlen=288)
        self.reading = {}
        self.reason = 'Synthetic source station ready.'
        self.step(None)

    def event(self, ts, text):
        self.events.appendleft(dict(ts=ts, text=text))

    def step(self, ts):
        self.pending = False
        self.tick += 1
        # Deterministic, bounded synthetic noise; no external data or random devices.
        wave = math.sin(self.tick * 0.37)
        temp = (38 if self.preset == 'warm' else 25) + 0.3 * wave
        tds25 = (1500 if self.preset == 'salty' else 245) + 2 * wave
        turb = (85 if self.preset == 'muddy' else 0.6) + 0.08 * wave
        tds_v = tds25 * (1 + 0.02 * (temp - 25)) / 600
        turb_v = 3 - turb / 80
        missing = self.preset == 'sensor_dropout'
        tds = tds_v * 600 / (1 + 0.02 * (temp - 25))
        ntu = max(0, (self.clear_voltage - turb_v) * 80)
        violations = []
        if missing:
            violations.append('Turbidity sensor has no data')
        if tds > LIMITS['tds_ppm']:
            violations.append('TDS exceeds the 500 ppm demo limit')
        if not missing and ntu > LIMITS['turbidity_ntu']:
            violations.append('Turbidity exceeds the 5 NTU demo limit')
        self.reading = dict(ts=ts, tds_ppm=round(tds, 1), turbidity_ntu=None if missing else round(ntu, 2),
                            temperature_c=round(temp, 1), tds_voltage=round(tds_v, 4),
                            turbidity_voltage=None if missing else round(turb_v, 4),
                            valid=not missing, within_limits=not violations)
        if violations:
            self.bad += 1
            self.good = 0
            self.reason = '; '.join(violations)
            if self.bad >= 2 and not self.latched:
                self.latched = True
                self.event(ts, f'Automatic isolation: {self.reason}. V-Q closed.')
        else:
            self.good += 1
            self.bad = 0
            self.reason = ('Readings recovered. Acknowledge to reopen V-Q.' if self.latched
                           else 'Readings are within configured monitoring limits.')
        self.valve = 'CLOSED' if self.latched or self.mode == 'MANUAL_CLOSED' else 'OPEN'
        if ts is not None:
            self.history.append(dict(self.reading))
        return self.snapshot()

    def command(self, operation, value, ts):
        if operation == 'preset':
            if value not in PRESETS:
                raise ValueError('Unknown quality scenario')
            self.preset = value
            self.pending = True
            self.good = self.bad = 0
            self.reason = 'Waiting for the next sample from the selected scenario.'
            self.event(ts, f'Scenario selected: {value}. Takes effect on the next simulation tick.')
        elif operation == 'calibrate':
            if self.pending or self.preset != 'clear' or not self.reading.get('within_limits') or not self.reading.get('valid'):
                raise ValueError('Calibration requires the clear reference scenario and valid in-limit readings')
            self.clear_voltage = self.reading['turbidity_voltage']
            self.calibrated = True
            self.event(ts, 'Clear-reference calibration recorded. This is a synthetic one-point zero, not lab calibration.')
        elif operation == 'close':
            self.mode = 'MANUAL_CLOSED'
            self.event(ts, 'Operator closed V-Q. Other campus valves remain unchanged.')
        elif operation == 'acknowledge':
            if self.pending or self.good < 3 or not self.reading.get('within_limits'):
                raise ValueError('Reopening requires three consecutive valid in-limit samples')
            self.latched = False
            self.mode = 'AUTO'
            self.reason = 'Operator acknowledged recovery; automatic monitoring resumed.'
            self.event(ts, 'Recovery acknowledged. V-Q opened; leak-isolation controls remain independent.')
        else:
            raise ValueError('operation must be preset, calibrate, close or acknowledge')
        self.valve = 'CLOSED' if self.latched or self.mode == 'MANUAL_CLOSED' else 'OPEN'
        return self.snapshot()

    def snapshot(self):
        status = 'ISOLATED' if self.latched else 'MANUAL CLOSED' if self.mode == 'MANUAL_CLOSED' else 'CHECKING' if self.bad or self.pending else 'WITHIN LIMITS'
        return dict(reading=dict(self.reading), preset=self.preset, limits=dict(LIMITS),
                    status=status, reason=self.reason, valve=self.valve, mode=self.mode,
                    calibrated=self.calibrated, can_acknowledge=not self.pending and self.good >= 3 and self.reading.get('within_limits', False),
                    good_samples=self.good, bad_samples=self.bad,
                    history=list(self.history), events=list(self.events),
                    disclaimer='Synthetic monitoring indicators only. Not a drinking-water safety certification.')
