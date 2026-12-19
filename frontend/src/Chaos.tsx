// UI5 chaos panel: break things on purpose (judges' favourite), control the clock, and see what's injected.
// Presets follow the demo script (DEMO.md); "Custom" injects any fault from the contract.
import { useState } from 'react'
import { Icon, type IconName } from './Icon'
import { post, useLive, type Network } from './live'

const PRESETS: { label: string; icon: IconName; body: object; then?: object; note: string }[] = [
  { label: 'Burst Zone A', icon: 'zap', body: { type: 'burst', target: 'ZA' }, note: 'Big pipe break: red pipe, valve V-A closes itself' },
  { label: 'Toilet leak Hostel B', icon: 'drop', body: { type: 'tap_left_open', target: '2', magnitude: 6 }, then: { jump_to: '02:00' }, note: 'Small leak: caught by the night check (jumps to 02:00)' },
  { label: 'Hidden leak Canteen pipe', icon: 'drops', body: { type: 'leak', target: 'S3', magnitude: 20 }, note: 'Water balance finds the exact pipe' },
  { label: 'Overflow Canteen tank', icon: 'waves', body: { type: 'overflow', target: '3' }, note: 'Float valve stuck: inlet closed automatically' },
  { label: 'Stuck meter Canteen', icon: 'gauge', body: { type: 'sensor_fault', target: 'C3', kind: 'flatline' }, note: 'Sensor fault, NOT a leak' },
  { label: 'Supply cut 80%', icon: 'trendDown', body: { type: 'supply_cut', magnitude: 0.8 }, note: 'Shortage: the tanks fall all day; try Fair supply on the dashboard' },
]
const WATER: [string, string][] = [['clear', 'Clear water'], ['muddy', 'Muddy water'], ['salty', 'Salty water'], ['warm', 'Warm water'], ['sensor_dropout', 'Sensor not working']]
// These faults only show while water is flowing, so the chaos button first makes sure the pump is supplying.
const NEEDS_WATER = new Set(['burst', 'leak', 'overflow', 'supply_cut'])
const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))
const KINDS = ['leak', 'burst', 'overflow', 'tap_left_open', 'sensor_fault', 'supply_cut']

export function Chaos({ net, autoShut = false }: { net: Network | null; autoShut?: boolean }) {
  const m = useLive(500)
  const [open, setOpen] = useState(!autoShut)
  // Fold away when the dashboard opens (it would cover the charts); unfold again on the 3D views.
  const [wasShut, setWasShut] = useState(autoShut)
  if (wasShut !== autoShut) { setWasShut(autoShut); setOpen(!autoShut) }
  const [custom, setCustom] = useState(false)
  const [f, setF] = useState({ type: 'leak', target: 'ZA', magnitude: '', kind: 'flatline', duration: '' })
  const [msg, setMsg] = useState('')
  const say = (t: string) => { setMsg(t); setTimeout(() => setMsg(''), 4000) }
  /** Pump off? Switch it on, or move the clock to ten minutes into the next supply window, so the fault can be seen. */
  const ensureSupply = async (type: string) => {
    const plan = m?.pump_plan
    if (!NEEDS_WATER.has(type) || m?.pump === 'ON') return ''
    if (!plan?.scheduled || plan.in_window) { await post('/api/pump', { on: true }); return 'Pump switched on. ' }
    const now = new Date(m!.sim_time), mins = now.getHours() * 60 + now.getMinutes()
    const starts = plan.windows.map((w) => toMin(w.slice(0, 5)))
    const next = (starts.find((x) => x > mins) ?? starts[0] + 1440) + 10
    const hh = String(Math.floor((next % 1440) / 60)).padStart(2, '0'), mm = String(next % 60).padStart(2, '0')
    await post('/api/sim', { jump_to: `${hh}:${mm}` })
    return `Clock moved to ${hh}:${mm}, when the pump supplies. `
  }
  const run = async (p: (typeof PRESETS)[number]) => {
    const lead = await ensureSupply(String((p.body as { type: string }).type))
    const r = await post('/api/inject', p.body)
    if (r.detail) return say(r.detail)
    if (p.then) await post('/api/sim', p.then)
    say(`${lead}Injected: ${p.note}`)
  }
  const targets = f.type === 'leak' || f.type === 'burst' ? ['T1', 'ZA', 'ZB', ...(net?.buildings.map((b) => b.pipe) ?? [])]
    : f.type === 'sensor_fault' ? ['M0', 'Z1', 'Z2', ...(net?.buildings.flatMap((b) => ['B', 'C', 'L', 'PR_B'].map((p) => p + b.id)) ?? [])]
    : f.type === 'supply_cut' ? [''] : net?.buildings.map((b) => b.id) ?? []
  const label = (t: string) => net?.buildings.find((b) => b.id === t || b.pipe === t)?.name.concat(t.startsWith('S') ? ' pipe' : '') ?? t
  const injectCustom = async () => {
    const body: Record<string, unknown> = { type: f.type, target: f.target || null }
    if (f.magnitude) body.magnitude = Number(f.magnitude)
    if (f.duration) body.duration_min = Number(f.duration)
    if (f.type === 'sensor_fault') body.kind = f.kind
    const lead = await ensureSupply(f.type)
    const r = await post('/api/inject', body)
    say(r.detail ? r.detail : `${lead}Injected ${f.type} on ${f.target || 'supply'}`)
  }
  return (
    <div className={`chaos-panel ${open ? '' : 'shut'}`}>
      <h3 onClick={() => setOpen(!open)}><Icon name="sliders" size={15} />Chaos panel<Icon name={open ? 'down' : 'right'} size={14} className="chev" /></h3>
      {open && <>
        <div className="presets">{PRESETS.map((p) => <button key={p.label} title={p.note} onClick={() => run(p)}><Icon name={p.icon} size={15} />{p.label}</button>)}</div>
        <button className="link" onClick={() => setCustom(!custom)}><Icon name={custom ? 'minus' : 'plus'} size={13} />Custom fault</button>
        {custom && (
          <div className="custom">
            <select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value, target: e.target.value === 'supply_cut' ? '' : e.target.value === 'sensor_fault' ? 'B3' : e.target.value === 'leak' || e.target.value === 'burst' ? 'ZA' : '1' })}>
              {KINDS.map((k) => <option key={k}>{k}</option>)}</select>
            {f.type !== 'supply_cut' && <select value={f.target} onChange={(e) => setF({ ...f, target: e.target.value })}>{targets.map((t) => <option key={t} value={t}>{label(t)}</option>)}</select>}
            {f.type === 'sensor_fault'
              ? <select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{['flatline', 'spike', 'dropout'].map((k) => <option key={k}>{k}</option>)}</select>
              : f.type !== 'overflow' && <input placeholder={f.type === 'supply_cut' ? 'cut 0–1' : 'L/min'} value={f.magnitude} onChange={(e) => setF({ ...f, magnitude: e.target.value })} />}
            <input placeholder="minutes (∞)" value={f.duration} onChange={(e) => setF({ ...f, duration: e.target.value })} />
            <button onClick={injectCustom}>Inject</button>
          </div>
        )}
        <div className="pump-ctl">
          <span><Icon name="zap" size={14} />Pump
            <b className={m?.pump === 'ON' ? 'good' : 'bad'}>{m?.pump ?? '…'}</b>
            <small>{m?.pump_plan?.scheduled ? 'follows the timetable' : 'manual'}</small></span>
          <div>
            <button className={m?.pump === 'ON' && !m?.pump_plan?.scheduled ? 'on' : ''} onClick={async () => { await post('/api/pump', { schedule: false, on: true }); say('Pump on: running all day until you switch it off or use the timetable') }}>On</button>
            <button className={m?.pump === 'OFF' ? 'on' : ''} onClick={async () => { await post('/api/pump', { on: false }); say('Pump off: no water goes into the pipes') }}>Off</button>
            <button className={m?.pump_plan?.scheduled ? 'on' : ''} title={(m?.pump_plan?.windows ?? []).join(' · ')} onClick={async () => { await post('/api/pump', { schedule: true, on: true }); say(`Pump follows the timetable: ${(m?.pump_plan?.windows ?? ['08:00-09:30', '16:00-17:00', '21:00-23:00']).join(', ')}`) }}>Timetable</button>
          </div>
        </div>
        <label className="water-type"><span><Icon name="drop" size={14} />Test the water</span>
          <select aria-label="Type of water entering the campus" value={m?.quality?.preset ?? 'clear'} onChange={(e) => { post('/api/quality', { operation: 'preset', value: e.target.value }); say(e.target.value === 'clear' ? 'Clear water: the check passes and supply continues' : e.target.value === 'warm' ? 'Warm water: the temperature rises but the water stays within the limits, so supply continues' : 'Bad water: after two readings the valve shuts and residents are messaged') }}>
            {WATER.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select></label>
        <div className="clockctl">
          {[1, 2, 12, 60].map((s) => <button key={s} className={m?.speed === s ? 'on' : ''} onClick={() => post('/api/sim', { speed: s })}>{s}×</button>)}
          <button onClick={() => post('/api/sim', { paused: !m?.paused })}><Icon name={m?.paused ? 'play' : 'pause'} size={14} />{m?.paused ? 'Play' : 'Pause'}</button>
          <button className="danger" onClick={() => post('/api/reset')}><Icon name="reset" size={14} />Reset</button>
        </div>
        {(m?.faults.length ?? 0) > 0 && (
          <div className="active">Active faults:{m!.faults.map((x) => (
            <span key={x.id}>{x.type.replace(/_/g, ' ')} {x.target ? `· ${label(x.target)}` : ''}<button onClick={() => post(`/api/faults/${x.id}/clear`)} title="stop this fault" aria-label="stop this fault"><Icon name="x" size={12} /></button></span>))}</div>
        )}
        {msg && <p className="toast">{msg}</p>}
      </>}
    </div>
  )
}
