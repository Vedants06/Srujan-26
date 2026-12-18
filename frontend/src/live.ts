import type { QualityState } from './qualityTypes'
// Live data from the AquaTwin API (CONTRACT.md). One WebSocket for the whole app.
// 3D components read `live.msg` inside useFrame (no re-render per tick); the HUD uses the useLive() hook.
import { useEffect, useState } from 'react'

export const API = (import.meta.env.VITE_API as string | undefined) ?? ''

export type Alert = {
  id: number; type: string; severity: string; location: string; location_name: string
  start: string; end: string; duration_min: number; litres_lost: number; rupees_lost: number
  status: string; explanation: string; action: string | null; sensors: string[]
}
export type Fault = { id: number; type: string; target: string | null; magnitude: number | null; kind: string | null }
export type Action = { id: number; ts: string; alert_id: number | null; action: string; target: string; saved_l: number }
export type Msg = {
  quality?: Omit<QualityState, 'history'>
  sim_time: string; speed: number; paused: boolean
  readings: Record<string, number | null>
  valves: Record<string, 'OPEN' | 'CLOSED'>; pump: 'ON' | 'OFF'
  new_alerts: Alert[]; new_actions: Action[]; open_alerts: Alert[]; faults: Fault[]
  totals: { litres_lost: number; rupees_lost: number; litres_saved: number }
  supply: { limit: number | null; fair: boolean; index: Record<string, number | null> }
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

/** GET `path` now and every `everyMs` (null while loading or on error). Change `path` to refetch. */
export function usePoll<T>(path: string | null, everyMs = 5000) {
  const [d, setD] = useState<T | null>(null)
  useEffect(() => {
    if (!path) return
    let stop = false
    const load = () => get<T>(path).then((x) => { if (!stop) setD(x) }).catch(() => { if (!stop) setD(null) })
    load()
    const t = everyMs ? setInterval(load, everyMs) : undefined
    return () => { stop = true; clearInterval(t) }
  }, [path, everyMs])
  return d
}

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
