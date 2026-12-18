// View 2: inside one sensor box (PRD §8.7.2–8.7.3). Every part is drawn in code (no model files) and moves
// with the live readings of the node the user clicked: turbine = flow, needle = pressure, sound rings = level,
// relay + valve = valve state, LED blink + wire pulses = each packet sent.
import { ContactShadows, Html, RoundedBox, useGLTF } from '@react-three/drei'
import { useFrame, useThree } from '@react-three/fiber'
import type { CameraControls } from '@react-three/drei'
import { createContext, Suspense, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import * as THREE from 'three'
import { SceneBoundary, lowGpu } from './SceneBoundary'
import { COLORS, type Node, type V3 } from './layout'
import { live, useLive } from './live'

const val = (id?: string) => (id ? live.msg?.readings[id] ?? 0 : 0) || 0
const PIPE_Z = -2.6
const PIPE_Y = 0.9

function canvasTex(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void) {
  const cv = document.createElement('canvas')
  cv.width = w; cv.height = h
  draw(cv.getContext('2d')!)
  const t = new THREE.CanvasTexture(cv)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

// ---- selection state shared between the 3D scene and the 2D panel (hover, click-to-focus, tour, exploded view)
const hw = { sel: null as string | null, hover: null as string | null, explode: false, home: 0 }
let snap = { ...hw }
const subs = new Set<() => void>()
function setHw(p: Partial<typeof hw>) { Object.assign(hw, p); snap = { ...hw }; subs.forEach((f) => f()) }
const useHw = () => useSyncExternalStore((cb) => { subs.add(cb); return () => { subs.delete(cb) } }, () => snap)

type PartInfo = { id: string; title: string; color: string; at: V3; text: string; how: string; pin: string; live: (n: Node) => string; level?: boolean }
const f1 = (x: number) => x.toFixed(1)
const PARTS: PartInfo[] = [
  { id: 'esp32', title: 'ESP32 · the brain', color: COLORS.water, at: [0, 0.3, 0.4],
    text: 'A tiny Wi-Fi computer. It reads every sensor, decides, and sends one packet to the cloud every tick.',
    how: 'Reads GPIO 27/34/5/18, drives GPIO 26 (valve relay), publishes JSON over Wi-Fi. Blue LED blinks per packet.', pin: 'USB 5 V · 3V3 out',
    live: (n) => `last packet ${n.flow} · tick ${live.tick}` },
  { id: 'oled', title: 'Screen · SSD1306', color: COLORS.i2c, at: [-0.8, 0.2, 3.6],
    text: 'A 0.96″ OLED that shows the readings on site, so a plumber can read the box without a phone.',
    how: 'Talks I2C (2 wires) to the ESP32; the picture is redrawn every tick.', pin: 'SDA 21 · SCL 22',
    live: (n) => `${f1(val(n.flow))} L/min · ${val(n.pressure).toFixed(2)} bar` },
  { id: 'flow', title: 'Flow sensor · YF-S201', color: COLORS.signal, at: [-5, 0.9, -2.6],
    text: 'A little wheel spins with the water. Every turn sends one electrical pulse. Faster wheel = more flow.',
    how: 'Hall sensor counts pulses; L/min = pulses per second ÷ 7.5. Leaks show up as flow that nobody used.', pin: 'Signal GPIO 27',
    live: (n) => `${f1(val(n.flow))} L/min` },
  { id: 'pressure', title: 'Pressure sensor', color: COLORS.analog, at: [-1.8, 1.8, -2.6],
    text: 'Measures how hard the water pushes on the pipe. A sudden drop usually means a burst.',
    how: '0.5–4.5 V analogue signal read on an ADC1 pin (ADC2 stops working while Wi-Fi is on).', pin: 'Signal GPIO 34',
    live: (n) => `${val(n.pressure).toFixed(2)} bar` },
  { id: 'valve', title: 'Water valve · solenoid', color: COLORS.power, at: [3, 1.5, -2.6],
    text: 'An electric tap. When the brain spots a burst it shuts this valve by itself, in seconds.',
    how: '12 V coil: powered = open, unpowered = closed (normally closed type). The relay switches the 12 V.', pin: 'via relay · GPIO 26',
    live: (n) => (n.valve ? live.msg?.valves[n.valve] : live.msg?.pump) ?? '–' },
  { id: 'relay', title: 'Relay module', color: COLORS.i2c, at: [4.4, 0.4, 1.9],
    text: 'The ESP32 only makes 3.3 V, too weak for a valve. The relay is a switch the ESP32 flips to feed the valve 12 V.',
    how: 'GPIO 26 high → coil clicks → 12 V reaches the valve. LED: green = open, red = closed.', pin: 'IN GPIO 26',
    live: (n) => ((n.valve ? live.msg?.valves[n.valve] : live.msg?.pump) === 'CLOSED' || live.msg?.pump === 'OFF' ? 'valve CLOSED' : 'valve OPEN') },
  { id: 'level', title: 'Level sensor · JSN-SR04T', color: COLORS.i2c, at: [7, 1.8, 0.6], level: true,
    text: 'Sends a sound pulse down onto the water and times the echo. Longer echo = emptier tank.',
    how: 'Waterproof ultrasonic probe. distance = echo time × 343 m/s ÷ 2. ECHO is 5 V, so a divider drops it to 3.3 V.', pin: 'TRIG 5 · ECHO 18',
    live: (n) => `${val(n.level).toFixed(0)} % full` },
]
const info = (id: string) => PARTS.find((p) => p.id === id)!

const ActiveCtx = createContext(false)

function Callout({ at, id }: { at: V3; id: string }) {
  const active = useContext(ActiveCtx)
  const { color, title, text } = info(id)
  return (
    <Html position={at} distanceFactor={12} zIndexRange={[10, 0]}>
      <div className={`callout ${active ? 'open' : ''}`}><i style={{ background: color }} /><div><b>{title}</b>{active && <span>{text}</span>}</div></div>
    </Html>
  )
}

/** Wraps one part: hover glow box, click to focus, and the exploded-view lift. */
function Part({ id, lift = [0, 0, 0], children }: { id: string; lift?: V3; children: React.ReactNode }) {
  const s = useHw()
  const g = useRef<THREE.Group>(null!)
  const inner = useRef<THREE.Group>(null!)
  const box = useRef<THREE.LineSegments>(null!)
  const active = s.hover === id || s.sel === id
  const tmp = useMemo(() => new THREE.Vector3(), [])
  const b3 = useMemo(() => new THREE.Box3(), [])
  const edges = useMemo(() => new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), [])
  useFrame((_, dt) => {
    g.current.position.lerp(tmp.set(...lift).multiplyScalar(s.explode ? 1 : 0), Math.min(1, dt * 5))
    box.current.visible = active
    if (active) {
      b3.setFromObject(inner.current)
      b3.getCenter(tmp); g.current.worldToLocal(tmp)
      box.current.position.copy(tmp)
      b3.getSize(box.current.scale).addScalar(0.12)
    }
  })
  const col = info(id).color
  return (
    <group ref={g}>
      <group ref={inner}
        onPointerOver={(e) => { e.stopPropagation(); setHw({ hover: id }); document.body.style.cursor = 'pointer' }}
        onPointerOut={() => { setHw({ hover: hw.hover === id ? null : hw.hover }); document.body.style.cursor = '' }}
        onClick={(e) => { e.stopPropagation(); setHw({ sel: hw.sel === id ? null : id }) }}>
        <ActiveCtx.Provider value={active}>{children}</ActiveCtx.Provider>
      </group>
      <lineSegments ref={box} geometry={edges} visible={false}><lineBasicMaterial color={col} toneMapped={false} /></lineSegments>
    </group>
  )
}

// ---- real 3D models (glTF), if the file is in public/models/hw/. Otherwise the code-drawn part is used.
const known = new Map<string, Promise<boolean>>()
function useFileExists(url: string) {
  const [ok, setOk] = useState(false)
  useEffect(() => {
    let on = true
    if (!known.has(url)) known.set(url, fetch(url, { method: 'HEAD' }).then((r) => r.ok && !(r.headers.get('content-type') || '').includes('html')).catch(() => false))
    known.get(url)!.then((v) => { if (on) setOk(v) })
    return () => { on = false }
  }, [url])
  return ok
}

type Anchor = { c: V3; s: V3 }
function GlbBody({ url, size, rot, flat, anchor, onAnchor }: { url: string; size: number; rot: V3; flat?: boolean; anchor?: string; onAnchor?: (a: Anchor) => void }) {
  const { scene } = useGLTF(url)
  const obj = useMemo(() => {
    const c = scene.clone(true)
    c.rotation.set(...rot)
    if (flat) {   // lay a board down whatever way the file was exported: longest side → X, thinnest → Y
      const d = new THREE.Box3().setFromObject(c).getSize(new THREE.Vector3()).toArray()
      const o = [0, 1, 2].sort((a, b) => d[b] - d[a])
      const row = (i: number) => new THREE.Vector3().setComponent(o[i], 1)
      const m = new THREE.Matrix4().makeBasis(row(0), row(2), row(1)).transpose()
      if (m.determinant() < 0) m.premultiply(new THREE.Matrix4().makeScale(1, 1, -1))
      c.quaternion.premultiply(new THREE.Quaternion().setFromRotationMatrix(m))
    }
    const sz = new THREE.Box3().setFromObject(c).getSize(new THREE.Vector3())
    c.scale.setScalar(size / Math.max(sz.x, sz.y, sz.z))
    const b = new THREE.Box3().setFromObject(c)
    const ctr = b.getCenter(new THREE.Vector3())
    c.position.set(-ctr.x, -b.min.y, -ctr.z)
    c.traverse((o) => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; o.receiveShadow = true } })
    const w = new THREE.Group(); w.add(c); return w
  }, [scene, size, rot, flat])
  useEffect(() => {   // where a named material ended up, so live overlays (the OLED text) can sit exactly on it
    if (!anchor || !onAnchor) return
    obj.updateMatrixWorld(true)
    const b = new THREE.Box3()
    obj.traverse((o) => { const m = (o as THREE.Mesh).material as THREE.Material | undefined; if (m && m.name === anchor) b.expandByObject(o) })
    if (b.isEmpty()) return
    b.applyMatrix4(obj.matrixWorld.clone().invert())   // back into the model's own space
    onAnchor({ c: b.getCenter(new THREE.Vector3()).toArray() as V3, s: b.getSize(new THREE.Vector3()).toArray() as V3 })
  }, [obj, anchor, onAnchor])
  return <primitive object={obj} />
}

/** Draws /models/hw/<file>.glb scaled so its longest side is `size`, sitting on y=0; else `fallback`. */
const FLIP: V3 = [Math.PI, 0, 0]
const NO_ROT: V3 = [0, 0, 0]   // a stable default: a fresh [] each render would rebuild the model every frame
function Fitted({ file, size, rot = NO_ROT, flat, anchor, onAnchor, fallback }: { file: string; size: number; rot?: V3; flat?: boolean; anchor?: string; onAnchor?: (a: Anchor) => void; fallback: React.ReactNode }) {
  const url = `/models/hw/${file}.glb`
  const ok = useFileExists(url)
  return ok ? <SceneBoundary fallback={fallback}><Suspense fallback={fallback}><GlbBody url={url} size={size} rot={rot} flat={flat} anchor={anchor} onAnchor={onAnchor} /></Suspense></SceneBoundary> : <>{fallback}</>
}

/** H1 ESP32 DevKit V1: the brain of the box. LED blinks on every packet sent. */
function Esp32() {
  const led = useRef<THREE.MeshStandardMaterial>(null!)
  const glow = useRef<THREE.PointLight>(null!)
  const seen = useRef(0)
  const silk = useMemo(() => canvasTex(512, 280, (c) => {
    c.fillStyle = '#15181c'; c.fillRect(0, 0, 512, 280)
    c.strokeStyle = '#2b3138'; c.lineWidth = 2
    for (let i = 0; i < 9; i++) { c.beginPath(); c.moveTo(20, 30 + i * 28); c.lineTo(180 + (i % 3) * 40, 30 + i * 28); c.stroke() }
    c.fillStyle = '#e8e8e8'; c.font = 'bold 30px Consolas'; c.fillText('ESP32 DEVKIT V1', 40, 160)
    c.font = '18px Consolas'; c.fillText('GPIO27  GPIO34  GPIO5  GPIO18  GPIO26', 30, 210); c.fillText('3V3   GND   VIN   EN   BOOT', 30, 240)
  }), [])
  const can = useMemo(() => canvasTex(256, 256, (c) => {
    c.fillStyle = '#c9ced4'; c.fillRect(0, 0, 256, 256); c.fillStyle = '#333'; c.font = 'bold 26px Arial'
    c.fillText('ESP32-WROOM', 30, 120); c.font = '18px Arial'; c.fillText('Wi-Fi · BT · 240 MHz', 40, 160)
  }), [])
  useFrame((_, dt) => {
    if (live.tick !== seen.current) { seen.current = live.tick; if (led.current) led.current.emissiveIntensity = 4; glow.current.intensity = 6 }
    if (led.current) led.current.emissiveIntensity = Math.max(0.1, led.current.emissiveIntensity - dt * 10)
    glow.current.intensity = Math.max(0, glow.current.intensity - dt * 14)
  })
  const pins = Array.from({ length: 15 }, (_, i) => -2.3 + i * 0.33)
  const procedural = (
    <group position={[0, 0.12, 0]}>
      <RoundedBox args={[5.4, 0.12, 2.8]} radius={0.05} castShadow receiveShadow><meshPhysicalMaterial map={silk} roughness={0.45} clearcoat={0.6} clearcoatRoughness={0.3} /></RoundedBox>
      <mesh position={[1.35, 0.22, 0]} castShadow><boxGeometry args={[2.1, 0.3, 1.8]} /><meshStandardMaterial map={can} metalness={0.7} roughness={0.3} /></mesh>
      <mesh position={[2.55, 0.08, 0]}><boxGeometry args={[0.35, 0.03, 1.7]} /><meshStandardMaterial color="#c79a3c" metalness={0.8} /></mesh>
      <mesh position={[-2.75, 0.15, 0]} castShadow><boxGeometry args={[0.4, 0.22, 0.75]} /><meshStandardMaterial color="#b9bfc6" metalness={0.9} roughness={0.2} /></mesh>
      {[-1.25, 1.25].map((z) => (
        <group key={z}>
          <mesh position={[0, -0.25, z]}><boxGeometry args={[5, 0.28, 0.25]} /><meshStandardMaterial color="#111" /></mesh>
          {pins.map((x) => <mesh key={x} position={[x, 0.12, z]}><boxGeometry args={[0.07, 0.25, 0.07]} /><meshStandardMaterial color="#d4a73c" metalness={0.9} /></mesh>)}
        </group>
      ))}
      {[-1.9, -1.4].map((x) => <mesh key={x} position={[x, 0.1, -0.75]}><boxGeometry args={[0.3, 0.1, 0.2]} /><meshStandardMaterial color="#222" /></mesh>)}
      <mesh position={[-1.7, 0.1, 0.7]}><boxGeometry args={[0.15, 0.06, 0.1]} /><meshStandardMaterial ref={led} color="#3D9BFF" emissive="#3D9BFF" toneMapped={false} /></mesh>
    </group>
  )
  return (
    <group position={[0, 0, 0.4]}>
      <Fitted file="esp32" size={5.6} flat fallback={procedural} />
      <pointLight ref={glow} position={[-1.7, 0.9, 0.7]} color="#3D9BFF" distance={4} intensity={0} />
      <Callout at={[1.4, 0.9, 0.3]} id="esp32" />
    </group>
  )
}

/** The little water pipe through the box: flow sensor → pressure tee → solenoid valve. Dots = water. */
function MiniPipe({ node }: { node: Node }) {
  const dots = useRef<THREE.InstancedMesh>(null!)
  const phase = useRef(0)
  const m4 = useMemo(() => new THREE.Matrix4(), [])
  const N = 22
  useFrame((_, dt) => {
    const flow = val(node.flow)
    phase.current = (phase.current + (flow > 0.5 ? (0.15 + flow / 600) * dt : 0)) % 1
    for (let i = 0; i < N; i++) {
      m4.makeTranslation(-8 + 16 * ((i / N + phase.current) % 1), PIPE_Y, PIPE_Z)
      if (flow <= 0.5) m4.scale(new THREE.Vector3(0.001, 0.001, 0.001))
      dots.current.setMatrixAt(i, m4)
    }
    dots.current.instanceMatrix.needsUpdate = true
  })
  return (
    <group>
      <mesh position={[0, PIPE_Y, PIPE_Z]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[0.3, 0.3, 16, 20, 1, true]} /><meshStandardMaterial color="#cfe2f2" transparent opacity={0.35} side={THREE.DoubleSide} />
      </mesh>
      <instancedMesh ref={dots} args={[undefined, undefined, N]}>
        <sphereGeometry args={[0.16, 10, 10]} />
        <meshStandardMaterial color={COLORS.water} emissive={COLORS.water} emissiveIntensity={1.3} toneMapped={false} />
      </instancedMesh>
    </group>
  )
}

const Brass = () => <meshStandardMaterial color="#c9a24a" metalness={0.9} roughness={0.3} />
const Steel = () => <meshStandardMaterial color="#d3d8de" metalness={0.95} roughness={0.22} />
const Black = () => <meshStandardMaterial color="#15181c" roughness={0.55} metalness={0.1} />
const Glass = () => <meshPhysicalMaterial color="#dfeefa" transparent opacity={0.22} roughness={0.05} side={THREE.DoubleSide} depthWrite={false} />
const ALONG_X: V3 = [0, 0, Math.PI / 2]

/** hex nut / threaded barrel lying along the pipe (x axis) */
function Fitting({ x, r, len, hex = false }: { x: number; r: number; len: number; hex?: boolean }) {
  return (
    <mesh position={[x, 0, 0]} rotation={ALONG_X} castShadow><cylinderGeometry args={[r, r, len, hex ? 6 : 24]} /><Brass /></mesh>
  )
}
function Threads({ x, r, n = 4, gap = 0.1 }: { x: number; r: number; n?: number; gap?: number }) {
  return <>{Array.from({ length: n }, (_, i) => (
    <mesh key={i} position={[x + (i - (n - 1) / 2) * gap, 0, 0]} rotation={[0, Math.PI / 2, 0]}><torusGeometry args={[r, 0.03, 6, 24]} /><Brass /></mesh>
  ))}</>
}
/** a short wire stub leaving a part */
function Stub({ from, to, color }: { from: V3; to: V3; color: string }) {
  const geo = useMemo(() => new THREE.TubeGeometry(new THREE.CatmullRomCurve3([new THREE.Vector3(...from), new THREE.Vector3((from[0] + to[0]) / 2, from[1] + 0.25, (from[2] + to[2]) / 2 + 0.1), new THREE.Vector3(...to)]), 12, 0.035, 6), [from, to])
  return <mesh geometry={geo}><meshStandardMaterial color={color} roughness={0.5} /></mesh>
}

/** H2 YF-S201: clear cutaway body so you can see the turbine; each turn = a pulse on the yellow wire. */
function FlowSensor({ node }: { node: Node }) {
  const turbine = useRef<THREE.Group>(null!)
  const sticker = useMemo(() => canvasTex(512, 256, (c) => {
    c.fillStyle = '#eceae2'; c.fillRect(0, 0, 512, 256); c.fillStyle = '#17212b'
    c.font = 'bold 74px Arial'; c.fillText('YF-S201', 28, 96); c.font = '34px Arial'
    c.fillText('1–30 L/min · 5–18 V', 28, 150); c.font = 'bold 40px Arial'; c.fillStyle = '#2c7be5'; c.fillText('FLOW  ➜', 28, 214)
  }), [])
  useFrame((_, dt) => { turbine.current.rotation.x += dt * Math.min(40, val(node.flow) / 6) })
  return (
    <group position={[-5, PIPE_Y, PIPE_Z]}>
      <mesh rotation={ALONG_X}><cylinderGeometry args={[0.64, 0.64, 1.7, 36, 1, true]} /><Glass /></mesh>
      {[-0.85, 0.85].map((x) => <mesh key={x} position={[x, 0, 0]} rotation={[0, Math.PI / 2, 0]} castShadow><torusGeometry args={[0.64, 0.08, 10, 36]} /><meshStandardMaterial color="#20252c" roughness={0.5} /></mesh>)}
      {[-1.1, 1.1].map((x) => <mesh key={x} position={[x, 0, 0]} rotation={ALONG_X} castShadow><cylinderGeometry args={[0.52, 0.52, 0.4, 28]} /><meshStandardMaterial color="#20252c" roughness={0.5} /></mesh>)}
      <Fitting x={-1.5} r={0.5} len={0.4} hex /><Fitting x={1.5} r={0.5} len={0.4} hex />
      <Fitting x={-1.95} r={0.34} len={0.5} /><Fitting x={1.95} r={0.34} len={0.5} />
      <Threads x={-1.95} r={0.34} /><Threads x={1.95} r={0.34} />
      <mesh rotation={ALONG_X}><cylinderGeometry args={[0.04, 0.04, 1.3, 8]} /><Steel /></mesh>
      <group ref={turbine}>
        <mesh rotation={ALONG_X}><cylinderGeometry args={[0.14, 0.14, 0.32, 16]} /><meshStandardMaterial color="#c9ced4" metalness={0.8} roughness={0.3} /></mesh>
        {Array.from({ length: 6 }, (_, i) => (
          <mesh key={i} rotation={[(i * Math.PI) / 3, 0, 0]} position={[0, 0, 0]}>
            <boxGeometry args={[0.34, 0.98, 0.05]} /><meshStandardMaterial color="#F0B53A" emissive="#F0B53A" emissiveIntensity={0.25} roughness={0.4} />
          </mesh>
        ))}
      </group>
      {/* hall-sensor cap: the part that counts the magnet passing by */}
      <mesh position={[0, 0.74, 0]} castShadow><cylinderGeometry args={[0.2, 0.26, 0.2, 16]} /><Black /></mesh>
      <RoundedBox args={[1, 0.46, 0.7]} radius={0.08} position={[0, 0.98, 0]} castShadow><Black /></RoundedBox>
      <mesh position={[0, 0.98, 0.355]}><planeGeometry args={[0.92, 0.41]} /><meshBasicMaterial map={sticker} /></mesh>
      <Stub from={[0.3, 1.2, 0]} to={[1.1, 1.4, -0.6]} color="#d94a4a" />
      <Stub from={[0.38, 1.2, 0]} to={[1.2, 1.35, -0.7]} color="#222" />
      <Stub from={[0.46, 1.2, 0]} to={[1.3, 1.3, -0.8]} color={COLORS.signal} />
      <Callout at={[-1.6, 1.9, 0]} id="flow" />
    </group>
  )
}

/** H4 pressure transducer on a brass tee, with a dial gauge whose needle drops on a burst. */
function PressureSensor({ node }: { node: Node }) {
  const needle = useRef<THREE.Group>(null!)
  const face = useMemo(() => canvasTex(512, 512, (c) => {
    c.fillStyle = '#fbfbf8'; c.beginPath(); c.arc(256, 256, 250, 0, Math.PI * 2); c.fill()
    const ang = (b: number) => (-210 + b * 60) * Math.PI / 180
    c.lineWidth = 22
    ;[[0, 0.5, '#e0a63a'], [0.5, 3.5, '#4cae6a'], [3.5, 4, '#d94a4a']].forEach(([a, z, col]) => { c.strokeStyle = col as string; c.beginPath(); c.arc(256, 256, 208, ang(a as number), ang(z as number)); c.stroke() })
    c.strokeStyle = '#1f2a36'; c.fillStyle = '#1f2a36'; c.lineWidth = 4; c.font = 'bold 40px Arial'; c.textAlign = 'center'; c.textBaseline = 'middle'
    for (let i = 0; i <= 20; i++) { const a = ang(i / 5), big = i % 5 === 0; c.lineWidth = big ? 5 : 2
      c.beginPath(); c.moveTo(256 + Math.cos(a) * (big ? 168 : 180), 256 + Math.sin(a) * (big ? 168 : 180)); c.lineTo(256 + Math.cos(a) * 192, 256 + Math.sin(a) * 192); c.stroke() }
    for (let b = 0; b <= 4; b++) c.fillText(String(b), 256 + Math.cos(ang(b)) * 130, 256 + Math.sin(ang(b)) * 130)
    c.font = 'bold 34px Arial'; c.fillText('bar', 256, 360); c.font = '24px Arial'; c.fillText('WATER PRESSURE', 256, 400)
  }), [])
  useFrame((_, dt) => {
    const pr = Math.min(4, val(node.pressure))
    const target = -(-210 + pr * 60 + 90) * Math.PI / 180
    needle.current.rotation.z += (target - needle.current.rotation.z) * Math.min(1, dt * 5)
  })
  return (
    <group position={[-1.8, PIPE_Y, PIPE_Z]}>
      {/* brass tee on the pipe, then the stainless transducer */}
      <Fitting x={0} r={0.46} len={0.8} /><Threads x={0} r={0.46} n={5} gap={0.13} />
      <mesh position={[0, 0.5, 0]} castShadow><cylinderGeometry args={[0.3, 0.3, 0.6, 24]} /><Brass /></mesh>
      <mesh position={[0, 0.88, 0]} castShadow><cylinderGeometry args={[0.36, 0.36, 0.22, 6]} /><Steel /></mesh>
      <mesh position={[0, 1.4, 0]} castShadow><cylinderGeometry args={[0.26, 0.26, 0.82, 28]} /><Steel /></mesh>
      {[1.15, 1.4, 1.65].map((y) => <mesh key={y} position={[0, y, 0]} rotation={[Math.PI / 2, 0, 0]}><torusGeometry args={[0.26, 0.018, 6, 28]} /><Steel /></mesh>)}
      <mesh position={[0, 1.88, 0]} castShadow><sphereGeometry args={[0.26, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2]} /><Steel /></mesh>
      <mesh position={[0, 2.0, 0]} castShadow><cylinderGeometry args={[0.15, 0.2, 0.25, 16]} /><Black /></mesh>
      <Stub from={[0.1, 2.1, 0]} to={[0.8, 2.2, -0.5]} color="#d94a4a" /><Stub from={[0.04, 2.1, 0]} to={[0.8, 2.1, -0.6]} color="#222" /><Stub from={[-0.04, 2.1, 0]} to={[0.8, 2.0, -0.7]} color={COLORS.analog} />
      {/* dial gauge on the side, linked by a thin tube */}
      <mesh position={[0.9, 0.7, 0.3]} rotation={[0, 0, Math.PI / 2]}><cylinderGeometry args={[0.06, 0.06, 1.3, 10]} /><Steel /></mesh>
      <group position={[1.5, 1.6, 0.3]}>
        <mesh rotation={[Math.PI / 2, 0, 0]} position={[0, 0, -0.12]} castShadow><cylinderGeometry args={[0.92, 0.92, 0.3, 40]} /><Steel /></mesh>
        <mesh position={[0, 0, 0.04]}><torusGeometry args={[0.9, 0.07, 12, 48]} /><Steel /></mesh>
        <mesh position={[0, 0, 0.035]}><circleGeometry args={[0.84, 48]} /><meshStandardMaterial map={face} roughness={0.6} /></mesh>
        <group ref={needle} position={[0, 0, 0.05]}>
          <mesh position={[0, 0.3, 0]}><boxGeometry args={[0.045, 0.72, 0.015]} /><meshStandardMaterial color={COLORS.alert} /></mesh>
          <mesh position={[0, -0.14, 0]}><boxGeometry args={[0.07, 0.22, 0.015]} /><meshStandardMaterial color={COLORS.alert} /></mesh>
        </group>
        <mesh position={[0, 0, 0.07]} rotation={[Math.PI / 2, 0, 0]}><cylinderGeometry args={[0.07, 0.07, 0.05, 16]} /><Steel /></mesh>
        <mesh position={[0, 0, 0.1]}><circleGeometry args={[0.84, 48]} /><meshPhysicalMaterial color="#ffffff" transparent opacity={0.1} roughness={0} clearcoat={1} depthWrite={false} /></mesh>
      </group>
      <Callout at={[-0.9, 2.6, 0]} id="pressure" />
    </group>
  )
}

/** H6 normally-closed 12 V solenoid valve: brass body, coil on top, plunger visible in a glass dome. */
function Valve({ node }: { node: Node }) {
  const plunger = useRef<THREE.Mesh>(null!)
  const ring = useRef<THREE.MeshStandardMaterial>(null!)
  const tag = useMemo(() => canvasTex(256, 128, (c) => {
    c.fillStyle = '#15181c'; c.fillRect(0, 0, 256, 128); c.fillStyle = '#e8e8e8'; c.font = 'bold 40px Arial'; c.textAlign = 'center'
    c.fillText('12V DC', 128, 56); c.font = '28px Arial'; c.fillText('N/C  3W', 128, 100)
  }), [])
  useFrame((_, dt) => {
    const closed = node.valve ? live.msg?.valves[node.valve] === 'CLOSED' : live.msg?.pump === 'OFF'
    plunger.current.position.y += ((closed ? 1.58 : 1.82) - plunger.current.position.y) * Math.min(1, dt * 8)
    ring.current.color.set(closed ? COLORS.alert : COLORS.ok)
    ring.current.emissive.set(closed ? COLORS.alert : COLORS.ok)
  })
  return (
    <group position={[3, PIPE_Y, PIPE_Z]}>
      <RoundedBox args={[1.2, 0.8, 0.95]} radius={0.28} castShadow><Brass /></RoundedBox>
      <Fitting x={-0.85} r={0.4} len={0.3} hex /><Fitting x={0.85} r={0.4} len={0.3} hex />
      <Fitting x={-1.2} r={0.3} len={0.4} /><Fitting x={1.2} r={0.3} len={0.4} />
      <Threads x={-1.2} r={0.3} n={3} /><Threads x={1.2} r={0.3} n={3} />
      <mesh position={[0, 0.55, 0]} castShadow><cylinderGeometry args={[0.3, 0.34, 0.35, 6]} /><Brass /></mesh>
      <mesh position={[0.3, 0.42, 0.34]} rotation={[0, 0, -Math.PI / 2]}><coneGeometry args={[0.1, 0.24, 12]} /><meshStandardMaterial color="#8a6a22" metalness={0.8} roughness={0.4} /></mesh>
      <mesh position={[0, 1.02, 0]} castShadow><cylinderGeometry args={[0.5, 0.5, 0.82, 36]} /><meshStandardMaterial color="#14171b" roughness={0.45} metalness={0.2} /></mesh>
      <mesh position={[0, 1.43, 0]} rotation={[Math.PI / 2, 0, 0]}><torusGeometry args={[0.5, 0.05, 10, 36]} /><meshStandardMaterial ref={ring} color={COLORS.ok} emissive={COLORS.ok} emissiveIntensity={1.4} toneMapped={false} /></mesh>
      <mesh position={[0, 1.02, 0.505]}><planeGeometry args={[0.62, 0.31]} /><meshBasicMaterial map={tag} /></mesh>
      <mesh position={[0, 1.72, 0]}><cylinderGeometry args={[0.22, 0.22, 0.58, 20, 1, true]} /><Glass /></mesh>
      <mesh position={[0, 2.02, 0]}><cylinderGeometry args={[0.24, 0.24, 0.06, 20]} /><Steel /></mesh>
      <mesh ref={plunger} position={[0, 1.82, 0]}><cylinderGeometry args={[0.1, 0.1, 0.36, 16]} /><Steel /></mesh>
      {[-0.12, 0.12].map((x) => <mesh key={x} position={[x, 0.92, 0.55]}><boxGeometry args={[0.06, 0.2, 0.03]} /><Brass /></mesh>)}
      <Callout at={[0.9, 2.2, 0]} id="valve" />
    </group>
  )
}

/** H5 relay: green LED = valve open, red = closed. */
function Relay({ node }: { node: Node }) {
  const relayLed = useRef<THREE.MeshStandardMaterial>(null!)
  useFrame(() => {
    const closed = node.valve ? live.msg?.valves[node.valve] === 'CLOSED' : live.msg?.pump === 'OFF'
    relayLed.current.color.set(closed ? COLORS.alert : COLORS.ok)
    relayLed.current.emissive.set(closed ? COLORS.alert : COLORS.ok)
  })
  const board = (
    <group>
      <mesh castShadow><boxGeometry args={[1.6, 0.1, 1]} /><meshStandardMaterial color="#1f5fa8" roughness={0.5} /></mesh>
      <mesh position={[-0.2, 0.38, 0]} castShadow><boxGeometry args={[0.8, 0.65, 0.75]} /><meshStandardMaterial color="#2c7be5" roughness={0.4} /></mesh>
    </group>
  )
  return (
    <group position={[4.4, 0.1, 1.9]}>
      <Fitted file="relay" size={1.8} fallback={board} />
      <mesh position={[0.6, 0.18, 0.3]}><sphereGeometry args={[0.07]} /><meshStandardMaterial ref={relayLed} color={COLORS.ok} emissive={COLORS.ok} emissiveIntensity={2} toneMapped={false} /></mesh>
      <Callout at={[0.6, 0.9, 0.2]} id="relay" />
    </group>
  )
}

/** H3 JSN-SR04T over a glass tank: sound rings go down and back; the water height is the live level. */
function LevelSensor({ node }: { node: Node }) {
  const water = useRef<THREE.Mesh>(null!)
  const rings = useRef<THREE.Group>(null!)
  useFrame(({ clock }) => {
    const lvl = Math.max(0.03, val(node.level) / 100)
    water.current.scale.y = lvl
    water.current.position.y = 0.1 + (2.6 * lvl) / 2
    const surface = 0.1 + 2.6 * lvl
    rings.current.children.forEach((r, i) => {
      const t = (clock.elapsedTime * 0.9 + i / 3) % 1
      const down = t < 0.5 ? t * 2 : 2 - t * 2
      r.position.y = 3.3 - (3.3 - surface) * down
      r.scale.setScalar(0.3 + down * 0.9)
      ;((r as THREE.Mesh).material as THREE.MeshBasicMaterial).opacity = 0.7 * (1 - down * 0.6)
    })
  })
  return (
    <group position={[7, 0, 0.6]}>
      <mesh position={[0, 1.4, 0]}><cylinderGeometry args={[1.1, 1.1, 2.8, 32, 1, true]} /><meshStandardMaterial color="#dfe9f2" transparent opacity={0.3} side={THREE.DoubleSide} /></mesh>
      <mesh ref={water} position={[0, 1, 0]}><cylinderGeometry args={[1.02, 1.02, 2.6, 32]} /><meshStandardMaterial color={COLORS.water} transparent opacity={0.8} /></mesh>
      <group position={[0, 3.3, 0]}><Fitted file="jsn-sr04t" size={1.5} rot={FLIP} fallback={<mesh position={[0, 0.25, 0]} castShadow><cylinderGeometry args={[0.28, 0.28, 0.5, 24]} /><meshStandardMaterial color="#1b1b1b" /></mesh>} /></group>
      <group ref={rings}>
        {[0, 1, 2].map((i) => (
          <mesh key={i} rotation={[Math.PI / 2, 0, 0]}><torusGeometry args={[0.45, 0.025, 6, 32]} /><meshBasicMaterial color="#8E6CEF" transparent /></mesh>
        ))}
      </group>
      <mesh position={[-1.6, 0.1, 1.2]}><boxGeometry args={[1, 0.1, 0.8]} /><meshStandardMaterial color="#2e8b57" /></mesh>
      <Callout at={[1.2, 3.9, 0]} id="level" />
    </group>
  )
}

/** H8 OLED: shows the readings on site (texture redrawn each tick). */
function Oled({ node }: { node: Node }) {
  const [fit, setFit] = useState<Anchor | null>(null)
  const cv = useMemo(() => { const c = document.createElement('canvas'); c.width = 256; c.height = 128; return c }, [])
  const tex = useMemo(() => new THREE.CanvasTexture(cv), [cv])
  const seen = useRef(-1)
  useFrame(() => {
    if (seen.current === live.tick) return
    seen.current = live.tick
    const c = cv.getContext('2d')!
    c.fillStyle = '#02060c'; c.fillRect(0, 0, 256, 128); c.fillStyle = '#7fd3ff'; c.font = 'bold 22px Consolas'
    c.fillText(`${node.flow}  ${val(node.flow).toFixed(1)} L/min`, 10, 34)
    c.fillText(`${val(node.pressure).toFixed(2)} bar`, 10, 68)
    c.fillText(node.level ? `Tank ${val(node.level).toFixed(0)}%` : (live.msg?.pump === 'ON' ? 'Pump ON' : 'Pump OFF'), 10, 102)
    tex.needsUpdate = true
  })
  return (
    <group position={[-0.8, 0.1, 3.6]}>
      <Fitted file="oled" size={2.6} flat anchor="oled_screen" onAnchor={setFit} fallback={<mesh castShadow><boxGeometry args={[1.8, 0.1, 1.2]} /><meshStandardMaterial color="#0d2b52" roughness={0.5} /></mesh>} />
      <mesh position={fit ? [fit.c[0], fit.c[1] + fit.s[1] / 2 + 0.004, fit.c[2]] : [0, 0.625, 0]} rotation={[-Math.PI / 2, 0, 0]}><planeGeometry args={fit ? [fit.s[0] * 0.96, fit.s[2] * 0.96] : [1.7, 0.85]} /><meshBasicMaterial map={tex} toneMapped={false} /></mesh>
      <Callout at={[0, 2.1, 0]} id="oled" />
    </group>
  )
}

/** H9 jumper wires, with a glowing pulse each time a reading is sent. */
function Wire({ from, to, color, lift = 1.2 }: { from: V3; to: V3; color: string; lift?: number }) {
  const curve = useMemo(() => new THREE.CatmullRomCurve3([
    new THREE.Vector3(...from), new THREE.Vector3(from[0], from[1] + lift, from[2]),
    new THREE.Vector3((from[0] + to[0]) / 2, Math.max(from[1], to[1]) + lift, (from[2] + to[2]) / 2),
    new THREE.Vector3(to[0], to[1] + lift * 0.6, to[2]), new THREE.Vector3(...to)]), [from, to, lift])
  const geo = useMemo(() => new THREE.TubeGeometry(curve, 48, 0.045, 6), [curve])
  const pulse = useRef<THREE.Mesh>(null!)
  const t = useRef(1)
  const seen = useRef(0)
  useFrame((_, dt) => {
    if (live.tick !== seen.current) { seen.current = live.tick; t.current = 0 }
    t.current = Math.min(1, t.current + dt * 1.6)
    pulse.current.visible = t.current < 1
    pulse.current.position.copy(curve.getPoint(1 - t.current))
  })
  return (
    <group>
      <mesh geometry={geo}><meshStandardMaterial color={color} roughness={0.5} /></mesh>
      <mesh ref={pulse}><sphereGeometry args={[0.11, 10, 10]} /><meshStandardMaterial color={color} emissive={color} emissiveIntensity={3} toneMapped={false} /></mesh>
    </group>
  )
}

const HOME: [number, number, number, number, number, number] = [0, 9, 12, 0, 0.6, 0]

export function Hardware({ node }: { node: Node }) {
  const pin = (x: number, z = 1.65): V3 => [x, 0.45, z]
  const controls = useThree((st) => st.controls) as CameraControls | null
  const s = useHw()
  const prev = useRef<string | null>(null)
  useEffect(() => {                              // fly to the selected part, or back home when deselected
    if (!controls) return
    if (s.sel) { const p = info(s.sel); controls.setLookAt(p.at[0] + 3, p.at[1] + 4.5, p.at[2] + 8.5, ...p.at, true) }
    else if (prev.current) controls.setLookAt(...HOME, true)
    prev.current = s.sel
  }, [s.sel, s.home, controls])
  useEffect(() => () => { setHw({ sel: null, hover: null, explode: false }); document.body.style.cursor = '' }, [])
  return (
    <group>
      <hemisphereLight args={['#ffffff', '#d9cdb8', 0.7]} />
      <spotLight position={[-6, 14, 8]} angle={0.7} penumbra={0.9} intensity={420} castShadow shadow-mapSize={[2048, 2048]} shadow-bias={-0.0004} />
      {/* studio floor: soft disc + contact shadows instead of a flat beige plane */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow position={[0, -0.3, 0]} onClick={() => setHw({ sel: null })}>
        <circleGeometry args={[26, 64]} /><meshStandardMaterial color="#f3ece0" roughness={1} />
      </mesh>
      {!lowGpu && <ContactShadows position={[0, -0.28, 0]} scale={34} blur={2.6} far={6} opacity={0.5} />}
      {/* H7 IP65 enclosure: grey tray with the clear lid swung open */}
      <RoundedBox args={[19, 0.3, 9.5]} radius={0.15} position={[0.5, -0.15, -0.2]} receiveShadow castShadow><meshStandardMaterial color="#aeb6bf" roughness={0.55} metalness={0.15} /></RoundedBox>
      <mesh position={[0.5, 2.2, -5.3]} rotation={[-0.25, 0, 0]}><boxGeometry args={[19, 4.8, 0.08]} /><meshPhysicalMaterial color="#cfe0ee" transparent opacity={0.16} roughness={0.05} /></mesh>
      <Html position={[-9, 0.4, 4.6]} distanceFactor={12} zIndexRange={[10, 0]}><div className="callout"><i style={{ background: '#8a939c' }} /><div><b>WEATHER-PROOF BOX</b><span>{node.label}: one per pipe joint.</span></div></div></Html>
      <Part id="esp32" lift={[0, 2.6, 0]}><Esp32 /></Part>
      <MiniPipe node={node} />
      <Part id="flow" lift={[0, 2.2, 0]}><FlowSensor node={node} /></Part>
      <Part id="pressure" lift={[0, 1.6, 0]}><PressureSensor node={node} /></Part>
      <Part id="valve" lift={[0, 2.2, 0]}><Valve node={node} /></Part>
      <Part id="relay" lift={[0, 2.4, 0]}><Relay node={node} /></Part>
      {node.level && <Part id="level" lift={[0, 1.8, 0]}><LevelSensor node={node} /></Part>}
      <Part id="oled" lift={[0, 2.4, 0]}><Oled node={node} /></Part>
      <Wire from={pin(-1.5, 2.05)} to={[-4.6, PIPE_Y + 1.25, PIPE_Z]} color={COLORS.signal} lift={1.6} />
      <Wire from={pin(-0.5, 2.05)} to={[-1.7, PIPE_Y + 2.15, PIPE_Z]} color={COLORS.analog} lift={1.4} />
      <Wire from={pin(1.2, 2.05)} to={[3.8, 0.3, 1.9]} color={COLORS.i2c} lift={0.8} />
      <Wire from={[4.2, 0.3, 1.6]} to={[3, PIPE_Y + 0.95, PIPE_Z + 0.55]} color={COLORS.power} lift={1.2} />
      <Wire from={pin(-2.2, 2.05)} to={[-1.0, 0.3, 3.2]} color={COLORS.i2c} lift={0.6} />
      {node.level && <Wire from={pin(2.2, 2.05)} to={[5.4, 0.25, 1.8]} color={COLORS.signal} lift={0.8} />}
      {node.level && <Wire from={[5.9, 0.25, 1.8]} to={[7, 3.4, 0.6]} color={COLORS.gnd} lift={1} />}
    </group>
  )
}

const WIRING = [
  ['Flow sensor signal', 'GPIO 27', COLORS.signal, 'pulses ÷ 7.5 = L/min'],
  ['Pressure sensor', 'GPIO 34', COLORS.analog, 'ADC1 (ADC2 stops when Wi-Fi is on)'],
  ['Level TRIG / ECHO', 'GPIO 5 / 18', COLORS.signal, 'ECHO 5 V → divider to 3.3 V'],
  ['Relay IN → valve', 'GPIO 26', COLORS.i2c, 'switches 12 V to the solenoid'],
  ['Screen SDA / SCL', 'GPIO 21 / 22', COLORS.i2c, 'I2C'],
  ['Status LED', 'GPIO 2', COLORS.water, 'blinks on every publish'],
] as const

/** 2D panel next to View 2: the JSON the box sends (H11) and the wiring map (H12). */
function Card({ title, children }: { title: React.ReactNode; children: React.ReactNode }) {
  const [shut, setShut] = useState(false)
  return <div className={`card ${shut ? 'shut' : ''}`}><h4 onClick={() => setShut(!shut)} title="click to show / hide">{title} {shut ? '▸' : '▾'}</h4>{children}</div>
}

export function HardwareOverlay({ node }: { node: Node }) {
  const m = useLive(400)
  const r = m?.readings ?? {}
  const packet = {
    sensor_id: node.flow, type: 'flow', node: node.label, ts: m?.sim_time, value: r[node.flow], unit: 'L/min',
    pressure_bar: r[node.pressure], ...(node.level ? { tank_pct: r[node.level] } : {}),
    valve: node.valve ? m?.valves[node.valve] : m?.pump,
  }
  const hs = useHw()
  const parts = PARTS.filter((p) => !p.level || node.level)
  const idx = parts.findIndex((p) => p.id === hs.sel)
  const step = (d: number) => setHw({ sel: parts[(idx + d + parts.length) % parts.length].id })
  const p = idx >= 0 ? parts[idx] : null
  return (
    <div className="hw">
      <div className="card partcard">
        <div className="tour">
          <button onClick={() => (p ? step(-1) : setHw({ sel: parts[0].id }))}>{p ? '◀' : '▶ Start tour'}</button>
          {p && <button onClick={() => step(1)}>▶</button>}
          <button className={hs.explode ? 'on' : ''} onClick={() => setHw({ explode: !hs.explode })}>Exploded view</button>
          {p && <button onClick={() => setHw({ sel: null, home: hs.home + 1 })}>✕</button>}
        </div>
        {p ? (
          <>
            <h4 style={{ cursor: 'default' }}><span className="dot" style={{ background: p.color }} />{p.title} <small>{idx + 1}/{parts.length}</small></h4>
            <p>{p.text}</p>
            <p className="how">{p.how}</p>
            <div className="livebar"><span>{p.pin}</span><b>{String(p.live(node))}</b></div>
          </>
        ) : <p className="how">Hover a part to see what it is. Click it to zoom in, or start the tour.</p>}
      </div>
      <Card title={<>Sensor packet · <code>campus/water/{node.flow}</code></>}>
        <pre>{JSON.stringify(packet, null, 2)}</pre>
      </Card>
      <Card title="Wiring (ESP32 DevKit V1)">
        <table><tbody>
          {WIRING.map(([what, pin, color, note]) => (
            <tr key={what}><td><span className="dot" style={{ background: color }} />{what}</td><td>{pin}</td><td style={{ color: '#7a6f63' }}>{note}</td></tr>
          ))}
        </tbody></table>
      </Card>
      <div className="card" style={{ fontSize: 11, color: '#6a5f53' }}>3D models: ESP32 by davydtovstyj, relay by peddintiudaykiran176, OLED by jamie3d (CC BY 4.0, via Sketchfab).</div>
    </div>
  )
}
