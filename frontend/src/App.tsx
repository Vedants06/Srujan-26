// PureIT: three 3D views (PRD §8.6) + a 2D dashboard (§8.8). The HUD on top shows live status everywhere.
import { CameraControls, Stats } from '@react-three/drei'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Bloom, EffectComposer } from '@react-three/postprocessing'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { AlertDetail, alarm } from './AlertDetail'
import { Chaos } from './Chaos'
import { Dashboard } from './Dashboard'
import { SceneBoundary, webglAvailable, lowGpu } from './SceneBoundary'
import { useT } from './i18n'
import { Icon } from './Icon'
import { body, shared, skyAt } from './daytime'
import { COLORS, JOURNEY_HALF_W, journeyFreeW, layout, type Node } from './layout'
import { live, useConnection, useLive, useNetwork, useTick, type Msg, type Network } from './live'

const Quality = lazy(() => import('./Quality').then((m) => ({ default: m.Quality })))
const Campus = lazy(() => import('./Campus').then((m) => ({ default: m.Campus })))
const Hardware = lazy(() => import('./Hardware').then((m) => ({ default: m.Hardware })))
const HardwareOverlay = lazy(() => import('./Hardware').then((m) => ({ default: m.HardwareOverlay })))
const Combined = lazy(() => import('./Combined').then((m) => ({ default: m.Combined })))
const Journey = lazy(() => import('./Journey').then((m) => ({ default: m.Journey })))

type View = 'campus' | 'hardware' | 'combined' | 'journey' | 'dashboard' | 'quality'
type SceneView = Exclude<View, 'dashboard' | 'quality'>
const isScene = (v: View): v is SceneView => v !== 'dashboard' && v !== 'quality'
type Cam = [number, number, number, number, number, number]
const CAMERA: Record<'campus' | 'hardware' | 'combined', Cam> = {
  campus: [-38, 62, 78, 2, 0, 0],
  hardware: [10, 14, 14, 0, 0.3, 0],
  combined: [16, 22, 24, 0, 0.3, 0],
}
/** The data journey is one long row of stations. Back off until the row fits in the clear part of the window
 *  (left of the alert column, between the top bar and the chaos panel, open or folded) and centre it there. */
function journeyCamera(w = window.innerWidth, h = window.innerHeight): Cam {
  const SPAN = 11.0, LOOK_Y = 2.15, ELEV = 0.3                           // the row's height in world units; camera 17° up
  const tan = Math.tan((40 * Math.PI) / 360)                             // the canvas camera's fov is 40°
  const panel = document.querySelector('.chaos-panel')?.getBoundingClientRect()
  const top = 76, bottom = panel ? h - panel.top + 33 : 300              // HUD: top bar, chaos panel as it is right now
  const freeW = journeyFreeW(w), freeH = Math.max(180, h - top - bottom), right = w - freeW - 24
  const d = Math.max((JOURNEY_HALF_W * h) / (freeW * tan), (SPAN * h) / (2 * freeH * tan))
  const unit = (2 * d * tan) / h                                         // world units per pixel, at the row
  const x = ((right - 12) / 2) * unit                                    // shift the row left of the alert column
  const y = LOOK_Y - (((bottom - top) / 2) * unit) / Math.cos(ELEV)     // and up, clear of the chaos panel
  return [x, y + d * Math.sin(ELEV), d * Math.cos(ELEV), x, y, 0]
}
const cameraFor = (v: SceneView): Cam => (v === 'journey' ? journeyCamera() : CAMERA[v])

/** Points the camera at the current view. It lives inside the canvas because the canvas mounts late (on the first
 *  3D view) and its scenes load lazily: only here do we know the controls exist. */
function Aim({ view }: { view: SceneView }) {
  const controls = useThree((s) => s.controls) as unknown as CameraControls | null
  useEffect(() => { controls?.setLookAt(...cameraFor(view), true) }, [controls, view])
  return null
}

/** Sky, fog and sun. Outdoors they follow the sim clock: day, dusk, night (jump to 02:00 goes dark). */
function Lights({ outdoor, bench }: { outdoor: boolean; bench: boolean }) {
  const { scene, camera } = useThree()
  const amb = useRef<THREE.AmbientLight>(null!)
  const hemi = useRef<THREE.HemisphereLight>(null!)
  const sun = useRef<THREE.DirectionalLight>(null!)
  const sunDisc = useRef<THREE.Mesh>(null!)
  const moonDisc = useRef<THREE.Mesh>(null!)
  const c = useMemo(() => ({ sky: skyAt(12), bg: new THREE.Color(COLORS.bg), bench: new THREE.Color('#e5e9e2'), amb: 0.9, sun: 1.8, night: 0, dir: new THREE.Vector3() }), [])
  useFrame((_, dt) => {
    let hour = 12                                          // indoors (hardware, journey) it is always a bright day
    if (outdoor && live.msg) { const d = new Date(live.msg.sim_time); hour = d.getHours() + d.getMinutes() / 60 }
    const target = skyAt(hour)
    const k = Math.min(1, dt * 3)
    c.bg.lerp(bench ? c.bench : target.hor, k)
    c.sky.light.lerp(target.light, k)
    c.amb += (target.amb - c.amb) * k; c.sun += (target.sun - c.sun) * k; c.night += (target.night - c.night) * k
    shared.night = c.night
    scene.background = c.bg
    if (scene.fog) (scene.fog as THREE.Fog).color.copy(c.bg)
    amb.current.intensity = c.amb
    hemi.current.intensity = 0.25 + 0.3 * (1 - c.night)
    sun.current.intensity = c.sun
    sun.current.color.copy(c.sky.light)
    // the light comes from the sun by day and the moon by night, at the same place as in the dial
    const b = body(hour), a = Math.PI * (1 - b.p)
    c.dir.set(Math.cos(a), 0.1 + Math.sin(a) * 0.8, -0.35).normalize()
    sun.current.position.copy(c.dir).multiplyScalar(110).setY(Math.max(14, c.dir.y * 110))
    // the bodies themselves, far away and carried with the camera, so they are there whenever the sky is in view
    for (const [mesh, show] of [[sunDisc.current, outdoor && b.day], [moonDisc.current, outdoor && !b.day]] as const) {
      mesh.visible = show && c.dir.y > 0.04
      mesh.position.copy(camera.position).addScaledVector(c.dir, 450)
    }
    sunDisc.current.scale.setScalar(1 + (1 - Math.min(1, c.dir.y * 3)) * 0.5)    // bigger and redder as it nears the horizon
    ;(sunDisc.current.material as THREE.MeshBasicMaterial).color.copy(c.sky.light)
  })
  return (
    <>
      <fog attach="fog" args={[COLORS.bg, 120, 300]} />
      <ambientLight ref={amb} intensity={0.55} />
      {/* sky-to-ground bounce light: this is what stops the flat, cut-out look */}
      <hemisphereLight ref={hemi} args={['#EAF4FA', '#8FB88F', 0.55]} />
      <directionalLight ref={sun} position={[40, 80, 30]} intensity={1.6} castShadow shadow-mapSize={[2048, 2048]} shadow-bias={-0.0004}
        shadow-camera-left={-90} shadow-camera-right={90} shadow-camera-top={70} shadow-camera-bottom={-70} />
      <mesh ref={sunDisc} renderOrder={-2}><sphereGeometry args={[16, 24, 16]} /><meshBasicMaterial color="#fff4c2" fog={false} toneMapped={false} depthWrite={false} /></mesh>
      <mesh ref={moonDisc} renderOrder={-2}><sphereGeometry args={[12, 24, 16]} /><meshBasicMaterial color="#e9eeff" fog={false} toneMapped={false} depthWrite={false} /></mesh>
    </>
  )
}

/** A round analogue clock for the simulation time: no background, hands and ticks only. */
function AnalogClock({ t }: { t: Date | null }) {
  const h = t ? t.getHours() % 12 + t.getMinutes() / 60 : 0, mi = t ? t.getMinutes() : 0
  const hand = (deg: number, len: number, w: number) => <line x1="50" y1="50" x2={50 + len * Math.sin((deg * Math.PI) / 180)} y2={50 - len * Math.cos((deg * Math.PI) / 180)} strokeWidth={w} strokeLinecap="round" />
  return (
    <svg className="analog" viewBox="0 0 100 100" role="img" aria-label={t ? `Simulation time ${t.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false })}` : 'Connecting'}>
      <circle cx="50" cy="50" r="46" fill="none" strokeWidth="2.5" />
      {Array.from({ length: 12 }, (_, i) => <line key={i} x1="50" y1={i % 3 ? 8 : 6} x2="50" y2={i % 3 ? 12 : 15} strokeWidth={i % 3 ? 1.5 : 2.5} strokeLinecap="round" transform={`rotate(${i * 30} 50 50)`} />)}
      {t && <>{hand(h * 30, 25, 4)}{hand(mi * 6, 36, 2.6)}</>}
      <circle cx="50" cy="50" r="3" className="analog-pin" />
    </svg>
  )
}

function Hud({ view, go, node, net, onAlert }: { view: View; go: (v: View) => void; node: Node | null; net: Network | null; onAlert: (id: number) => void }) {
  const connected = useConnection()
  const m = useLive(250)
  const t = m?.sim_time ? new Date(m.sim_time) : null
  const alerts = m?.open_alerts ?? []
  const [menu, setMenu] = useState(false)
  const [bell, setBell] = useState(false)
  const [sound, setSound] = useState(false)
  const [toasts, setToasts] = useState<{ key: number; a: Msg['new_alerts'][number] }[]>([])
  const seq = useRef(0)
  const sourceShut = m?.quality?.valve === 'CLOSED'      // the water-quality station closed the source valve
  const count = alerts.length + (sourceShut ? 1 : 0)
  const onTick = useCallback((x: Msg) => {
    if (sound && x.new_alerts.some((a) => a.severity === 'critical')) alarm()
    for (const a of x.new_alerts) {                       // a new alert pops up for a few seconds
      const key = ++seq.current
      setToasts((l) => [...l.slice(-2), { key, a }])
      setTimeout(() => setToasts((l) => l.filter((q) => q.key !== key)), 8000)
    }
  }, [sound])
  useTick(onTick)
  useEffect(() => {
    const f = (e: KeyboardEvent) => { if (e.key === 'Escape') { setMenu(false); setBell(false) } }
    window.addEventListener('keydown', f)
    return () => window.removeEventListener('keydown', f)
  }, [])
  const { t: tr } = useT()
  const views = ['dashboard', 'campus', 'hardware', 'quality', 'combined', 'journey'] as View[]
  return (
    <>
      <button className="hb" onClick={() => setMenu(true)} aria-label="Open the menu" aria-expanded={menu}><Icon name="menu" size={20} /></button>
      {menu && <div className="side-backdrop" onClick={() => setMenu(false)} />}
      <aside className={`side-menu ${menu ? 'open' : ''}`} aria-hidden={!menu} aria-label="Menu">
        <div className="side-head"><div><b>PureIT</b><span>{tr('hud.tag')}</span></div><button onClick={() => setMenu(false)} aria-label="Close the menu"><Icon name="x" size={16} /></button></div>
        <nav>
          {views.map((v) => (
            <button key={v} className={v === view ? 'on' : ''} tabIndex={menu ? 0 : -1} onClick={() => { go(v); setMenu(false) }}>
              {tr(`nav.${v}`)}{v === 'hardware' && node ? ` (${node.flow})` : ''}
            </button>
          ))}
        </nav>
      </aside>

      <div className="hud-right">
        <div className="hud-cost">
          <b>₹{(m?.totals.rupees_lost ?? 0).toLocaleString('en-IN')}</b><small>{tr('hud.lost')}</small>
          <b className="good">{((m?.totals.litres_saved ?? 0) / 1000).toFixed(0)} kL</b><small>{tr('hud.saved')}</small>
        </div>
        <div className="hud-time">
          <AnalogClock t={t} />
          <div className="hud-under">
            <span className={connected ? '' : 'offline'}>{!connected ? 'Reconnecting…' : t ? `${t.toLocaleString('en-IN', { weekday: 'short' })} · ${m ? `${m.speed}× ${m.paused ? 'paused' : 'live'}` : ''}` : 'Connecting…'}</span>
            <button className="bell" onClick={() => setBell(!bell)} aria-label={`Notifications, ${count} open`} aria-expanded={bell}><Icon name="bell" size={17} />{count > 0 && <i>{count}</i>}</button>
          </div>
        </div>
        {toasts.length > 0 && !bell && <div className="toasts" role="status">{toasts.map(({ key, a }) => (
          <button key={key} className={`toast-alert ${a.severity}`} onClick={() => { onAlert(a.id); setToasts((l) => l.filter((q) => q.key !== key)) }}>
            <b><i className="sev" />{a.type.replace('_', ' ')} · {a.location_name}</b><span>{a.explanation}</span>
          </button>))}</div>}
        {bell && <>
          <div className="side-backdrop clear" onClick={() => setBell(false)} />
          <section className="notif" aria-label="Notifications">
            <h3>{tr('hud.alerts')} <span>{count}</span><button onClick={() => setSound(!sound)} title="alarm sound for critical alerts" aria-label="alarm sound" aria-pressed={sound}><Icon name={sound ? 'bell' : 'bellOff'} size={15} /></button></h3>
            {sourceShut && <button className="quality-side-incident" onClick={() => { go('quality'); setBell(false) }}><b><i className="sev" />Source water not good · supply stopped</b><p>{m?.quality?.reason}</p><small>{m?.community_notice?.kind === 'notice' ? `Residents told at ${m.community_notice.ts.slice(11, 16)}: do not drink tap water for now` : 'Open the water quality check'}</small></button>}
            {count === 0 && <p className="calm">{tr('hud.calm')}</p>}
            {alerts.slice().reverse().map((a) => (
              <div key={a.id} className={`alert ${a.severity}`} onClick={() => { onAlert(a.id); setBell(false) }} title="click for details">
                <b><i className="sev" />{a.type.replace('_', ' ')} · {a.location_name}</b>
                <p>{a.explanation}</p>
                <small>₹{a.rupees_lost.toLocaleString('en-IN')} · {Math.round(a.litres_lost).toLocaleString('en-IN')} L{a.action ? ` · ${a.action}` : ''}</small>
              </div>
            ))}
          </section>
        </>}
      </div>
      <Chaos net={net} autoShut={view === 'dashboard' || view === 'journey'} />
    </>
  )
}

export default function App() {
  const net = useNetwork()
  const [view, setView] = useState<View>('dashboard')
  const [has3d] = useState(webglAvailable)
  const [sceneReady, setSceneReady] = useState(false)      // the canvas mounts on the first 3D view, not before
  const [node, setNode] = useState<Node | null>(null)
  const cam = useRef<CameraControls>(null!)
  const lay = useMemo(() => (net ? layout(net) : null), [net])
  const current = node ?? lay?.nodes.find((n) => n.id === 'B3') ?? null

  const [detail, setDetail] = useState<number | null>(null)
  const [scene, setScene] = useState<SceneView>('campus')     // last 3D view, kept behind the dashboard
  useEffect(() => { if (isScene(view)) setScene(view) }, [view])
  useEffect(() => {                              // the journey row is fitted to the window: refit when it or the chaos panel changes size
    if (view !== 'journey') return
    const fit = () => cam.current?.setLookAt(...journeyCamera(), true)
    const panel = document.querySelector('.chaos-panel')
    const seen = new ResizeObserver(fit)
    if (panel) seen.observe(panel)
    window.addEventListener('resize', fit)
    return () => { seen.disconnect(); window.removeEventListener('resize', fit) }
  }, [view])
  const go = (v: View) => { if (isScene(v)) setSceneReady(true); setView(v); if (isScene(v)) cam.current?.setLookAt(...cameraFor(v), true) }   // a second click re-centres

  const openNode = (n: Node) => {      // fly into the box, then open the hardware view
    setNode(n)
    cam.current.setLookAt(n.pos[0] + 3, n.pos[1] + 3, n.pos[2] + 4, ...n.pos, true).then(() => setView('hardware'))
  }

  return (
    <div className={`app view-${view}`}>
      {view === 'dashboard' && net && <Dashboard net={net} onAlert={setDetail} />}
      {view === 'quality' && <Suspense fallback={<div className="loading">Loading water-quality station…</div>}><Quality /></Suspense>}
      {/* the 3D canvas stays mounted (hidden, paused) on the dashboard: unmounting it mid-render breaks drei's labels */}
      {has3d && sceneReady ? <SceneBoundary fallback={<div className="scene-error"><h2>3D view unavailable</h2><p>Your monitoring dashboard is still running.</p><button onClick={() => go('dashboard')}>Return to dashboard</button></div>}><Canvas
        frameloop={!isScene(view) ? 'never' : 'always'}
        style={{ visibility: !isScene(view) ? 'hidden' : 'visible' }}
        shadows={!lowGpu}
        gl={{ antialias: !lowGpu, powerPreference: 'high-performance' }}
        camera={{ position: [-60, 90, 110], fov: 40, near: 0.1, far: 1000 }}
        dpr={lowGpu ? 1 : [1, 1.5]}
        onCreated={({ gl }) => { gl.toneMapping = THREE.ACESFilmicToneMapping; gl.toneMappingExposure = 1.05 }}>
        <Lights outdoor={scene === 'campus'} bench={scene === 'hardware' || scene === 'combined'} />

        <CameraControls ref={cam} makeDefault minPolarAngle={0} maxPolarAngle={Math.PI} minDistance={2} maxDistance={260} />
        <Aim view={scene} />
        <Suspense fallback={null}>
          {net && scene === 'campus' && <Campus net={net} onOpenNode={openNode} onOpenQuality={() => go('quality')} />}
          {scene === 'hardware' && current && <Hardware node={current} />}
          {scene === 'combined' && current && <Combined node={current} />}
          {scene === 'journey' && <Journey />}
        </Suspense>
        {!lowGpu && <EffectComposer><Bloom luminanceThreshold={0.9} intensity={0.35} mipmapBlur /></EffectComposer>}
        {new URLSearchParams(location.search).has('fps') && <Stats />}
      </Canvas></SceneBoundary> : !has3d && isScene(view) && <div className="scene-error"><h2>3D is disabled on this browser</h2><p>Live monitoring and controls remain available.</p><button onClick={() => go('dashboard')}>Return to dashboard</button></div>}
      <Hud view={view} go={go} node={view === 'hardware' ? current : null} net={net} onAlert={setDetail} />
      {detail != null && <AlertDetail id={detail} onClose={() => setDetail(null)} />}
      {view === 'hardware' && current && <Suspense fallback={null}><HardwareOverlay node={current} /></Suspense>}
      {view === 'combined' && current && <Suspense fallback={null}><HardwareOverlay node={current} combined /></Suspense>}
      {!net && <div className="loading" role="status"><strong>Waiting for the PureIT API</strong><p>The dashboard and ML forecasts need the backend on port 8000.</p><p>From the repository root run <code>python dev.py</code> to start both services.</p><small>If it exits, check the backend terminal for the startup error.</small></div>}
    </div>
  )
}
