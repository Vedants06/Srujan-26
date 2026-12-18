// AquaTwin: three 3D views (PRD §8.6) + a 2D dashboard (§8.8). The HUD on top shows live status everywhere.
import { CameraControls, Stats } from '@react-three/drei'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Bloom, EffectComposer } from '@react-three/postprocessing'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { AlertDetail, alarm } from './AlertDetail'
import { Chaos } from './Chaos'
import { Dashboard } from './Dashboard'
import { SceneBoundary, webglAvailable, lowGpu } from './SceneBoundary'
import { COLORS, layout, type Node } from './layout'
import { live, useConnection, useLive, useNetwork, useTick, type Msg, type Network } from './live'

const Quality = lazy(() => import('./Quality').then((m) => ({ default: m.Quality })))
const Campus = lazy(() => import('./Campus').then((m) => ({ default: m.Campus })))
const Hardware = lazy(() => import('./Hardware').then((m) => ({ default: m.Hardware })))
const HardwareOverlay = lazy(() => import('./Hardware').then((m) => ({ default: m.HardwareOverlay })))
const Journey = lazy(() => import('./Journey').then((m) => ({ default: m.Journey })))

type View = 'campus' | 'hardware' | 'journey' | 'dashboard' | 'quality'
type SceneView = Exclude<View, 'dashboard' | 'quality'>
const isScene = (v: View): v is SceneView => v !== 'dashboard' && v !== 'quality'
const CAMERA: Record<SceneView, [number, number, number, number, number, number]> = {
  campus: [-38, 62, 78, 2, 0, 0],
  hardware: [0, 9, 12, 0, 0.6, 0],
  journey: [0, 10, 26, 0, 1.5, 0],
}

/** Sky, fog and sun. Outdoors they follow the sim clock: day, dusk, night (jump to 02:00 goes dark). */
function Lights({ outdoor }: { outdoor: boolean }) {
  const { scene } = useThree()
  const amb = useRef<THREE.AmbientLight>(null!)
  const sun = useRef<THREE.DirectionalLight>(null!)
  const c = useMemo(() => ({ day: new THREE.Color(COLORS.bg), night: new THREE.Color('#93B0C2'), warm: new THREE.Color('#ffd9b0'),
    white: new THREE.Color('#ffffff'), bg: new THREE.Color(), cur: 1 }), [])
  useFrame((_, dt) => {
    let f = 1
    if (outdoor && live.msg) {
      const d = new Date(live.msg.sim_time)
      const h = d.getHours() + d.getMinutes() / 60
      f = Math.min(1, Math.max(0, (h - 5) / 2)) * Math.min(1, Math.max(0, (20 - h) / 2))
    }
    c.cur += (f - c.cur) * Math.min(1, dt * 3)
    c.bg.lerpColors(c.night, c.day, c.cur)
    scene.background = c.bg
    if (scene.fog) (scene.fog as THREE.Fog).color.copy(c.bg)
    amb.current.intensity = 0.62 + 0.28 * c.cur
    sun.current.intensity = 0.75 + 1.05 * c.cur
    sun.current.color.lerpColors(c.warm, c.white, c.cur)
  })
  return (
    <>
      <fog attach="fog" args={[COLORS.bg, 120, 300]} />
      <ambientLight ref={amb} intensity={0.55} />
      {/* sky-to-ground bounce light: this is what stops the flat, cut-out look */}
      <hemisphereLight args={['#EAF4FA', '#8FB88F', 0.55]} />
      <directionalLight ref={sun} position={[40, 80, 30]} intensity={1.6} castShadow shadow-mapSize={[2048, 2048]} shadow-bias={-0.0004}
        shadow-camera-left={-90} shadow-camera-right={90} shadow-camera-top={70} shadow-camera-bottom={-70} />
    </>
  )
}

function Hud({ view, go, node, net, onAlert }: { view: View; go: (v: View) => void; node: Node | null; net: Network | null; onAlert: (id: number) => void }) {
  const connected = useConnection()
  const m = useLive(250)
  const t = m?.sim_time ? new Date(m.sim_time) : null
  const alerts = m?.open_alerts ?? []
  const [shut, setShut] = useState(false)
  const [mobileAlerts, setMobileAlerts] = useState(false)
  const [sound, setSound] = useState(false)
  const onTick = useCallback((x: Msg) => { if (sound && x.new_alerts.some((a) => a.severity === 'critical')) alarm() }, [sound])
  useTick(onTick)
  return (
    <>
      <header className="top">
        <div className="brand"><b>AquaTwin<span className="brand-dot">.</span></b><span>Campus water operations</span></div>
        <nav>
          {(['dashboard', 'campus', 'hardware', 'journey', 'quality'] as View[]).map((v) => (
            <button key={v} className={v === view ? 'on' : ''} onClick={() => go(v)} title="click again to re-centre the camera">
              {v === 'campus' ? 'Campus' : v === 'hardware' ? `Hardware${node ? ` (${node.flow})` : ''}` : v === 'journey' ? 'Data journey' : v === 'quality' ? 'Water quality' : 'Overview'}
            </button>
          ))}
        </nav>
        <div className="clock">
          {t ? t.toLocaleString('en-IN', { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) : 'connecting…'}
          <small className={connected ? '' : 'offline'}>{!connected ? 'Reconnecting · readings may be stale' : m ? `${m.speed}× · ${m.paused ? 'paused' : 'live'}` : 'Connecting'}</small>
        </div>
        <div className="kpi"><b>₹{(m?.totals.rupees_lost ?? 0).toLocaleString('en-IN')}</b><small>lost</small></div>
        <div className="kpi good"><b>{((m?.totals.litres_saved ?? 0) / 1000).toFixed(0)} kL</b><small>saved by auto-response</small></div>
        <button className="incidents-toggle" onClick={() => setMobileAlerts(!mobileAlerts)} aria-expanded={mobileAlerts}>Incidents {alerts.length}</button>
        <button className="mute" onClick={() => setSound(!sound)} aria-pressed={sound} title="Toggle critical alert sound">{sound ? 'Sound on' : 'Sound off'}</button>
      </header>
      <aside className={`alerts ${shut ? 'shut' : ''} ${mobileAlerts ? 'mobile-open' : ''}`}>
        <h3 onClick={() => setShut(!shut)} title="click to show / hide">Open alerts <span>{alerts.length + (m?.quality?.valve === 'CLOSED' ? 1 : 0)}</span> {shut ? '▸' : '▾'}</h3>
        {m?.quality?.valve === 'CLOSED' && <button className="quality-side-incident" onClick={() => go('quality')}><b>Source quality / V-Q closed</b><p>{m.quality.reason}</p><small>Inspect water-quality station →</small></button>}
        {alerts.length === 0 && m?.quality?.valve !== 'CLOSED' && <p className="calm">No active incidents</p>}
        {alerts.slice().reverse().map((a) => (
          <div key={a.id} className={`alert ${a.severity}`} onClick={() => onAlert(a.id)} title="click for details">
            <b>{a.type.replace('_', ' ')} · {a.location_name}</b>
            <p>{a.explanation}</p>
            <small>₹{a.rupees_lost.toLocaleString('en-IN')} · {Math.round(a.litres_lost).toLocaleString('en-IN')} L{a.action ? ` · ${a.action}` : ''}</small>
          </div>
        ))}
      </aside>
      <Chaos net={net} />
    </>
  )
}

export default function App() {
  const net = useNetwork()
  const [view, setView] = useState<View>('dashboard')
  const [has3d] = useState(webglAvailable)
  const [sceneReady, setSceneReady] = useState(false)
  const [node, setNode] = useState<Node | null>(null)
  const cam = useRef<CameraControls>(null!)
  const lay = useMemo(() => (net ? layout(net) : null), [net])
  const current = node ?? lay?.nodes.find((n) => n.id === 'B3') ?? null

  const [detail, setDetail] = useState<number | null>(null)
  const [scene, setScene] = useState<SceneView>('campus')     // last 3D view, kept behind the dashboard
  useEffect(() => { if (isScene(view)) setScene(view) }, [view])
  useEffect(() => { if (isScene(view)) cam.current?.setLookAt(...CAMERA[view], true) }, [view])
  const go = (v: View) => { if (isScene(v)) setSceneReady(true); setView(v); if (isScene(v)) cam.current?.setLookAt(...CAMERA[v], true) }

  const openNode = (n: Node) => {      // fly into the box, then open the hardware view
    setNode(n)
    cam.current.setLookAt(n.pos[0] + 3, n.pos[1] + 3, n.pos[2] + 4, ...n.pos, true).then(() => setView('hardware'))
  }

  return (
    <div className={`app view-${view}`}>
      {view === 'dashboard' && net && <Dashboard net={net} />}
      {view === 'quality' && <Suspense fallback={<div className="loading">Loading water-quality station…</div>}><Quality /></Suspense>}
      {/* the 3D canvas stays mounted (hidden, paused) on the dashboard: unmounting it mid-render breaks drei's labels */}
      {has3d && sceneReady ? <SceneBoundary fallback={<div className="scene-error"><h2>3D view unavailable</h2><p>Your monitoring dashboard is still running.</p><button onClick={() => go('dashboard')}>Return to overview</button></div>}><Canvas
        frameloop={!isScene(view) ? 'never' : 'always'}
        style={{ visibility: !isScene(view) ? 'hidden' : 'visible' }}
        shadows={!lowGpu}
        gl={{ antialias: !lowGpu, powerPreference: 'high-performance' }}
        camera={{ position: [-60, 90, 110], fov: 40, near: 0.1, far: 1000 }}
        dpr={lowGpu ? 1 : [1, 1.5]}
        onCreated={({ gl }) => { gl.toneMapping = THREE.ACESFilmicToneMapping; gl.toneMappingExposure = 1.05 }}>
        <Lights outdoor={scene === 'campus'} />

        <CameraControls ref={cam} makeDefault maxPolarAngle={Math.PI / 2.1} minDistance={2} maxDistance={220} />
        <Suspense fallback={null}>
        {net && scene === 'campus' && <Campus net={net} onOpenNode={openNode} />}
        {scene === 'hardware' && current && <Hardware node={current} />}
        {scene === 'journey' && <Journey />}
        </Suspense>
        {!lowGpu && <EffectComposer><Bloom luminanceThreshold={0.9} intensity={0.35} mipmapBlur /></EffectComposer>}
        {new URLSearchParams(location.search).has('fps') && <Stats />}
      </Canvas></SceneBoundary> : !has3d && isScene(view) && <div className="scene-error"><h2>3D is disabled on this browser</h2><p>Live monitoring and controls remain available.</p><button onClick={() => go('dashboard')}>Return to overview</button></div>}
      <Hud view={view} go={go} node={view === 'hardware' ? current : null} net={net} onAlert={setDetail} />
      {detail != null && <AlertDetail id={detail} onClose={() => setDetail(null)} />}
      {view === 'hardware' && current && <Suspense fallback={null}><HardwareOverlay node={current} /></Suspense>}
      {!net && <div className="loading">Connecting to the campus network…</div>}
    </div>
  )
}
