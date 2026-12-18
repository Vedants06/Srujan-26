import { lazy, Suspense, useEffect, useState } from 'react'
import { get, post, useLive } from './live'
import { QualityCircuit } from './QualityCircuit'
import { DEVICE_INFO, type QualityState } from './qualityTypes'
import { SceneBoundary, webglAvailable } from './SceneBoundary'
const DeviceScene = lazy(() => import('./QualityScene'))
const PRESETS = [['clear', 'Clear water'], ['muddy', 'Muddy water'], ['salty', 'Salty water'], ['warm', 'Warm water'], ['sensor_dropout', 'Sensor dropout']]

function Sparkline({ values }: { values: (number | null)[] }) {
  const valid = values.filter((v): v is number => v != null)
  const lo = Math.min(...valid), hi = Math.max(...valid)
  const range = Math.max(hi - lo, 1)
  const d = values.map((v, i) => {
    if (v == null) return ''
    const part = `${i > 0 && values[i - 1] != null ? 'L' : 'M'}${(i / Math.max(values.length - 1, 1) * 100).toFixed(1)},${(23 - (v - lo) / range * 20).toFixed(1)}`
    return part
  }).join(' ')
  return <svg className="lab-sparkline" viewBox="0 0 100 26" aria-hidden="true"><path d={d} fill="none" stroke="currentColor" strokeWidth="1.3" /></svg>
}

export function Quality() {
  const [q, setQ] = useState<QualityState | null>(null)
  const [offline, setOffline] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [tab, setTab] = useState<'circuit' | 'devices'>('circuit')
  const [drawer, setDrawer] = useState<'activity' | 'packet' | 'help' | null>(null)
  const [has3d] = useState(webglAvailable)
  const m = useLive(250)
  useEffect(() => {
    let active = true
    const load = () => get<QualityState>('/api/quality').then((data) => { if (active) { setQ(data); setOffline(false) } }).catch(() => { if (active) setOffline(true) })
    load(); const timer = setInterval(load, 750)
    return () => { active = false; clearInterval(timer) }
  }, [])
  const command = async (operation: string, value?: string) => {
    setBusy(true); setError('')
    const result = await post('/api/quality', { operation, value })
    if (result.detail) setError(typeof result.detail === 'string' ? result.detail : 'Request rejected')
    else setQ(result)
    setBusy(false)
  }
  if (!q) return <main className="quality-lab"><p className="lab-loading">{offline ? 'Station offline. Reconnecting…' : 'Starting quality station…'}</p></main>
  const r = q.reading
  const active = selected ? DEVICE_INFO[selected] : null
  const closed = q.valve === 'CLOSED'
  return <main className="quality-lab">
    <header className="lab-heading"><div><span className="lab-station-id">Q–01</span><h1>Water quality lab</h1><span className={`lab-status ${closed ? 'trip' : ''}`} title={q.reason}>{offline ? 'OFFLINE' : q.status}</span></div><div className="lab-view-switch"><button className={tab === 'circuit' ? 'on' : ''} onClick={() => { setTab('circuit'); setSelected(null) }}>Circuit</button><button className={tab === 'devices' ? 'on' : ''} onClick={() => { setTab('devices'); setSelected(null) }}>3D workbench</button></div></header>
    <div className="lab-toolbar">
      <div className="lab-tools"><button className={`lab-run ${m?.paused ? 'paused' : ''}`} onClick={() => post('/api/sim', { paused: !m?.paused })} title="Pause or resume the shared campus simulation">{m?.paused ? '▶ Run' : 'Ⅱ Pause'}</button><span className="lab-separator" /><label>Water sample<select aria-label="Water sample" value={q.preset} disabled={busy || offline} onChange={(e) => command('preset', e.target.value)}>{PRESETS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}</select></label><button disabled={busy || q.preset !== 'clear' || !r.valid || !r.within_limits} onClick={() => command('calibrate')} title="One-point zero using the clear-water reference">{q.calibrated ? 'Recalibrate' : 'Calibrate clear'}</button></div>
      <div className="lab-tools"><button disabled={busy || closed} onClick={() => command('close')} title="Manually isolate source inflow">Close valve</button><button disabled={busy || !q.can_acknowledge || !closed} onClick={() => command('acknowledge')} title="Requires three in-limit samples. Independent leak valves stay closed.">Acknowledge & reopen</button><button className={drawer === 'help' ? 'on' : ''} aria-label="Simulation information" title="About this simulation" onClick={() => setDrawer(drawer === 'help' ? null : 'help')}>?</button></div>
    </div>
    <section className="lab-instruments" aria-label="Live instruments">
      <button onClick={() => setSelected('tds')} className={r.tds_ppm > q.limits.tds_ppm ? 'alarm' : ''}><span>TDS <small>ppm · at 25°C</small></span><b>{r.tds_ppm.toFixed(0)}</b><Sparkline values={q.history.slice(-32).map((h) => h.tds_ppm)} /></button>
      <button onClick={() => setSelected('turbidity')} className={(r.turbidity_ntu ?? 0) > q.limits.turbidity_ntu || !r.valid ? 'alarm' : ''}><span>TURBIDITY <small>NTU</small></span><b>{r.turbidity_ntu?.toFixed(1) ?? '—'}</b><Sparkline values={q.history.slice(-32).map((h) => h.turbidity_ntu)} /></button>
      <button onClick={() => setSelected('temperature')}><span>TEMPERATURE <small>°C</small></span><b>{r.temperature_c.toFixed(1)}</b><Sparkline values={q.history.slice(-32).map((h) => h.temperature_c)} /></button>
      <button onClick={() => setSelected('valve')} className={closed ? 'alarm' : ''}><span>SOURCE VALVE <small>V-Q</small></span><b className="lab-valve-value"><em />{q.valve}</b><small>{closed ? 'Supply isolated' : 'Supply connected'}</small></button>
    </section>
    {(error || offline) && <div className="lab-error" role="alert">{offline ? 'Connection lost. Readings may be stale.' : error}<button aria-label="Dismiss error" onClick={() => setError('')}>×</button></div>}
    <section className={`lab-workspace ${m?.paused ? 'lab-paused' : ''}`}>
      <div className="lab-canvas-caption"><span>{tab === 'circuit' ? 'ESP32 / WATER QUALITY CONTROLLER' : 'Q-01 / DEVICE ASSEMBLY'}</span><span>{tab === 'circuit' ? 'Click a component to inspect' : 'Drag to orbit · scroll to zoom · click to inspect'}</span></div>
      {tab === 'circuit' ? <QualityCircuit q={q} selected={selected ?? ''} onSelect={setSelected} running={!m?.paused} /> : <div className="lab-three">{has3d ? <SceneBoundary fallback={<p>3D unavailable. The circuit remains operational.</p>}><Suspense fallback={<p>Assembling workbench…</p>}><DeviceScene q={q} selected={selected} onSelect={setSelected} running={!m?.paused} /></Suspense></SceneBoundary> : <p>3D needs WebGL. Switch to Circuit to continue.</p>}</div>}
      <div className="lab-workspace-legend"><span><i style={{ background: '#538b53' }} />SIGNAL</span><span><i style={{ background: '#bd6b53' }} />12V POWER</span><span><i style={{ background: '#55a3b4' }} />WATER FLOW</span><span className="lab-live-dot">{m?.paused ? 'PAUSED' : 'SIMULATION RUNNING'}</span></div>
      {active && <aside className="lab-inspector" aria-label="Component inspector"><button className="lab-dismiss" onClick={() => setSelected(null)} aria-label="Close component details">×</button><span className="lab-inspector-label">COMPONENT INSPECTOR</span><h2>{active.title}</h2><code>{active.pin}</code><p>{active.text}</p><div className="lab-inspector-reading">{selected === 'tds' ? `${r.tds_ppm} ppm / ${r.tds_voltage} V` : selected === 'turbidity' ? `${r.turbidity_ntu ?? 'NO DATA'} NTU / ${r.turbidity_voltage ?? '—'} V` : selected === 'temperature' ? `${r.temperature_c} °C` : selected === 'valve' || selected === 'relay' ? `V-Q ${q.valve}` : `MONITORING / ${q.status}`}</div></aside>}
    </section>
    <footer className="lab-footer"><span><i />Virtual ESP32 · {m?.speed ?? 12}× · 5 min/sample</span><span className="lab-safety-note">Indicators only. Not a potability test.</span><div><button className={drawer === 'activity' ? 'on' : ''} onClick={() => setDrawer(drawer === 'activity' ? null : 'activity')}>Activity {q.events.length > 0 && <b>{q.events.length}</b>}</button><button className={drawer === 'packet' ? 'on' : ''} onClick={() => setDrawer(drawer === 'packet' ? null : 'packet')}>Serial monitor</button></div></footer>
    {drawer && <section className="lab-drawer"><header><h2>{drawer === 'help' ? 'About the station' : drawer === 'packet' ? 'Serial monitor / JSON' : 'Station activity'}</h2><button aria-label="Close station panel" onClick={() => setDrawer(null)}>×</button></header>{drawer === 'help' ? <div className="lab-help"><p>Choose a water sample to test the controller. Two failed samples isolate V-Q; three recovered samples allow acknowledgement.</p><p>Clear calibration sets a synthetic turbidity zero. Thresholds: {q.limits.tds_ppm} ppm TDS / {q.limits.turbidity_ntu} NTU. TDS is compensated to 25°C.</p><p>This is a software model, not Proteus or real firmware. The circuit is illustrative, not construction-ready. These sensors cannot certify drinking-water safety. Source isolation does not clean existing tank water.</p></div> : drawer === 'packet' ? <pre>{JSON.stringify({ station: 'Q-01', ...r, valve: q.valve, status: q.status }, null, 2)}</pre> : <ol>{q.events.length ? q.events.map((e, i) => <li key={`${e.ts}-${i}`}><time>{e.ts?.slice(11, 19) ?? 'START'}</time>{e.text}</li>) : <li>No station events yet.</li>}</ol>}</section>}
  </main>
}
