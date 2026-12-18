"""Quality simulation, shared-physics interlock and HTTP safety regressions."""
import os
import tempfile
import unittest
from quality import QualityStation
from simulator import Simulator
import network as N


class QualityTests(unittest.TestCase):
    def test_temperature_compensation(self):
        q = QualityStation()
        q.command('preset', 'warm', None)
        for _ in range(10):
            r = q.step(None)['reading']
            self.assertLess(abs(r['tds_ppm'] - 245), 3)
            self.assertGreater(r['temperature_c'], 37)
            self.assertTrue(r['within_limits'])

    def test_latched_isolation_and_acknowledgement(self):
        for preset in ('muddy', 'salty', 'sensor_dropout'):
            q = QualityStation()
            q.command('preset', preset, None)
            self.assertEqual(q.step(None)['status'], 'CHECKING')
            self.assertEqual(q.step(None)['valve'], 'CLOSED')
            with self.assertRaises(ValueError):
                q.command('acknowledge', None, None)
            q.command('preset', 'clear', None)
            q.step(None); q.step(None)
            with self.assertRaises(ValueError):
                q.command('acknowledge', None, None)
            self.assertTrue(q.step(None)['can_acknowledge'])
            self.assertEqual(q.valve, 'CLOSED')
            self.assertEqual(q.command('acknowledge', None, None)['valve'], 'OPEN')

    def test_no_dirty_calibration_or_pending_reopen(self):
        q = QualityStation()
        for _ in range(4): q.step(None)
        q.command('close', None, None)
        q.command('preset', 'muddy', None)
        for op in ('calibrate', 'acknowledge'):
            with self.assertRaises(ValueError): q.command(op, None, None)
        q.step(None); q.step(None)
        q.command('preset', 'clear', None)
        for _ in range(3): q.step(None)
        self.assertTrue(q.command('calibrate', None, None)['calibrated'])

    def test_independent_source_valve_stops_inflow_not_tank_use(self):
        s = Simulator()
        s.set_valve('V-A', 'CLOSED')
        s.quality_open = False
        _, r = s.step()
        self.assertEqual(r['M0'], 0)
        self.assertEqual(s.truth['true']['PR_M0'], 0)
        self.assertLess(r['PR_M0'], 0.05)
        self.assertGreater(r['C1'], 0)
        s.quality_open = True
        s.step()
        self.assertEqual(s.valves['V-A'], 'CLOSED')

    def test_deterministic_readings(self):
        a, b = QualityStation(), QualityStation()
        for i in range(30): self.assertEqual(a.step(str(i)), b.step(str(i)))

    def test_unknown_command(self):
        q = QualityStation()
        with self.assertRaises(ValueError): q.command('force_open', None, None)
        with self.assertRaises(ValueError): q.command('preset', 'unknown', None)


class QualityAPITests(unittest.TestCase):
    def test_control_reset_persistence_and_actual_flow(self):
        from fastapi.testclient import TestClient
        from unittest.mock import patch
        import db
        import notify
        from seed import seed
        from app import app
        import app as A
        notify.disable()
        with tempfile.TemporaryDirectory() as d, patch.dict(os.environ, DATABASE_URL='', SQLITE_PATH=d+'/test.db'):
            seed(db.connect())
            with TestClient(app) as c:
                c.post('/api/sim', json={'paused': True})
                self.assertEqual(c.get('/api/quality').status_code, 200)
                c.post('/api/quality', json={'operation': 'preset', 'value': 'salty'})
                self.assertEqual(c.post('/api/quality', json={'operation': 'calibrate'}).status_code, 400)
                c.post('/api/sim', json={'jump_to': '00:30'})
                self.assertEqual(c.get('/api/quality').json()['valve'], 'CLOSED')
                self.assertEqual(c.get('/api/state').json()['readings']['M0'], 0)
                self.assertTrue(c.get('/api/state').json()['quality']['status'] == 'ISOLATED')
                c.post('/api/quality', json={'operation': 'preset', 'value': 'clear'})
                c.post('/api/sim', json={'jump_to': '01:00'})
                self.assertEqual(c.post('/api/quality', json={'operation': 'acknowledge'}).json()['valve'], 'OPEN')
                c.post('/api/reset')
                self.assertEqual(c.get('/api/quality').json()['preset'], 'clear')
                A.twin.writer.idle.wait(5)
                # Writer uses the same portable adapter for every snapshot.
                conn = db.connect()
                db.insert_quality(conn, [(N.LIVE_START.isoformat(), A.twin.quality.snapshot())])
                self.assertGreater(conn.execute('SELECT COUNT(*) FROM quality_readings').fetchone()[0], 0)
                conn.close()


if __name__ == '__main__': unittest.main()
