import type { QualityState } from './qualityTypes'
// Live data from the PureIT API (CONTRACT.md). One WebSocket for the whole app.
// 3D components read `live.msg` inside useFrame (no re-render per tick); the HUD uses the useLive() hook.
import { useEffect, useState } from 'react'

export const API = (import.meta.env.VITE_API as string | undefined) ?? ''

export type Alert = {
  id: number; type: string; severity: string; location: string; location_name: string
  start: string; end: string; duration_min: number; litres_lost: number; rupees_lost: number
  status: string; explanation: string; action: string | null; sensors: string[]
}
export type Fault = { id: number; type: string; target: string | null; magnitude: number | null; kind: string | null; start?: string; end?: string | null }
export type Action = { id: number; ts: string; alert_id: number | null; action: string; target: string; saved_l: number }
export type Msg = {
  quality?: Omit<QualityState, 'history'>
  sim_time: string; speed: number; paused: boolean
  physical_readings?: Record<string, number>
  inlets?: Record<string, 'isolated' | 'refilling' | 'tank_supply' | 'no_delivery'>
  readings: Record<string, number | null>
  valves: Record<string, 'OPEN' | 'CLOSED'>; pump: 'ON' | 'OFF'
  new_alerts: Alert[]; new_actions: Action[]; open_alerts: Alert[]; faults: Fault[]
  totals: { litres_lost: number; rupees_lost: number; litres_saved: number }
  supply: { limit: number | null; fair: boolean; index: Record<string, number | null> }
  community_notice?: { kind: 'notice' | 'clear'; ts: string; text: string } | null
  pump_plan?: { scheduled: boolean; windows: string[]; in_window: boolean; next_change_min: number; next_is_on: boolean }
}
/** "Supplying now, until 09:30" / "Off, next supply 16:00" for the timed pump. */
export function pumpPlanText(m: Msg | null | undefined) {
  const pl = m?.pump_plan
  if (!pl?.scheduled) return m?.pump === 'ON' ? 'Pump on' : 'Pump off'
  const at = new Date(Date.parse(m!.sim_time + 'Z') + pl.next_change_min * 60000)
  const hhmm = `${String(at.getUTCHours()).padStart(2, '0')}:${String(at.getUTCMinutes()).padStart(2, '0')}`
  return pl.in_window ? `Supplying now, until ${hhmm}` : `Pump off, next supply ${hhmm}`
}
export type Building = { id: string; name: string; type: string; occupancy: number; zone: string; pos: [number, number]; tank_l: number; valve: string; pipe: string }
export type Network = {
  buildings: Building[]; zones: Record<string, { valve: string; meter: string; pipe: string; pos: [number, number] }>
  pump: { id: string; pos: [number, number] }; valves: string[]
}

type Listener = (m: Msg) => void
export const live: { msg: Msg | null; tick: number; connected: boolean; listeners: Set<Listener> } =
  { msg: null, tick: 0, connected: false, listeners: new Set() }

let started = false
function connect() {
  if (started) return
  started = true
  const open = () => {
    const ws = new WebSocket(new URL('/ws/live', API || location.origin).href.replace(/^http/, 'ws'))
    ws.onopen = () => { live.connected = true }
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data) as Msg
      if (!m.readings) return
      live.msg = m
      live.tick++
      live.listeners.forEach((f) => f(m))
    }
    ws.onclose = () => { live.connected = false; setTimeout(open, 1000) }   // the API restarted: reconnect
  }
  open()
}

/** Latest message, re-rendering the caller at most every `everyMs`. */
export function useLive(everyMs = 250) {
  const [m, setM] = useState<Msg | null>(live.msg)
  useEffect(() => {
    connect()
    let last = 0
    const f: Listener = (x) => { const t = performance.now(); if (t - last >= everyMs || x.new_alerts.length || x.new_actions.length) { last = t; setM(x) } }
    live.listeners.add(f)
    return () => { live.listeners.delete(f) }
  }, [everyMs])
  return m
}

export function useNetwork() {
  const [n, setN] = useState<Network | null>(null)
  useEffect(() => {
    let stop = false
    const load = () => fetch(API + '/api/network').then((r) => r.json()).then((x) => { if (!stop) setN(x) }).catch(() => setTimeout(load, 1000))
    load()
    return () => { stop = true }
  }, [])
  return n
}

export const post = (path: string, body: unknown = {}) =>
  fetch(API + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json()).catch(() => ({ detail: 'Cannot reach the server. Check the connection and try again.' }))

export const get = <T,>(path: string): Promise<T> => fetch(API + path).then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json() })

// ---- shared polling ------------------------------------------------------------------------
// Every component that asks for the same path at the same interval shares one request loop, so three
// panels showing the score make one request every 5 s, not three.
type Entry = { data: unknown; subs: Set<() => void>; timer?: ReturnType<typeof setInterval> }
const polls = new Map<string, Entry>()

function subscribePoll(key: string, path: string, everyMs: number, cb: () => void) {
  let e = polls.get(key)
  if (!e) {
    const entry: Entry = { data: null, subs: new Set() }
    const load = () => get(path).then((x) => { entry.data = x }).catch(() => { entry.data = null })
      .finally(() => entry.subs.forEach((f) => f()))
    polls.set(key, entry)
    load()
    if (everyMs) entry.timer = setInterval(load, everyMs)
    e = entry
  }
  e.subs.add(cb)
  const mine = e
  return () => {
    mine.subs.delete(cb)
    if (!mine.subs.size) { clearInterval(mine.timer); polls.delete(key) }
  }
}

/** GET `path` now and every `everyMs` (null while loading or on error). Change `path` to refetch.
 *  `group`: while the path changes within the same group (e.g. a chart window that follows the clock),
 *  keep showing the last answer instead of flashing empty. A new group starts empty. */
export function usePoll<T>(path: string | null, everyMs = 5000, group?: string) {
  const key = path ? `${everyMs}|${path}` : null
  const [, bump] = useState(0)
  useEffect(() => {
    if (!key || !path) return
    return subscribePoll(key, path, everyMs, () => bump((n) => n + 1))
  }, [key, path, everyMs])
  const data = (key ? polls.get(key)?.data ?? null : null) as T | null
  const [kept, setKept] = useState<{ group?: string; data: T | null }>({ data: null })
  if (data != null && (kept.data !== data || kept.group !== group)) setKept({ group, data })
  if (data == null && group !== undefined && kept.group === group) return kept.data
  return data
}

// ---- simulation time -------------------------------------------------------------------------
// Sim timestamps have no timezone ("2026-12-18T02:35:00"). Treat them as UTC everywhere so the
// browser's own timezone never shifts a window or a label.
export const simMs = (ts: string) => Date.parse(ts.length === 10 ? ts + 'T00:00:00Z' : ts + 'Z')
export const simIso = (ms: number) => new Date(ms).toISOString().slice(0, 19)
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const p2 = (n: number) => String(n).padStart(2, '0')
export const fmtHM = (ms: number) => { const d = new Date(ms); return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}` }
export const fmtDay = (ms: number) => { const d = new Date(ms); return `${d.getUTCDate()} ${MON[d.getUTCMonth()]}` }
export const fmtDayHM = (ms: number) => `${fmtDay(ms)} ${fmtHM(ms)}`
export const isWeekend = (ms: number) => { const w = new Date(ms).getUTCDay(); return w === 0 || w === 6 }

/** Subscribe to every tick (for one-off effects like packet animations). */
export function useTick(f: Listener) {
  useEffect(() => { connect(); live.listeners.add(f); return () => { live.listeners.delete(f) } }, [f])
}

/** Poll connection status independently of incoming frames, including disconnects. */
export function useConnection() {
  const [connected, setConnected] = useState(live.connected)
  useEffect(() => {
    connect()
    const timer = setInterval(() => setConnected(live.connected), 500)
    return () => clearInterval(timer)
  }, [])
  return connected
}
