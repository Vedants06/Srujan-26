// View 3: the data journey (PRD §8.7.4). Each tick a blue packet travels Sensor → Gateway → Brain → NeonDB →
// Dashboard. When the brain raises an alert, its detector blade lights up; an automatic action sends a red
// command packet back to the valve, and a high/critical alert sends one to the phone.
// Every station is drawn in code (the ESP32 inside the sensor box reuses the Hardware view's model).
import { ContactShadows, Html, Line, RoundedBox } from '@react-three/drei'
import { useFrame, useThree } from '@react-three/fiber'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import * as THREE from 'three'
import { Fitted } from './Hardware'
import { COLORS, JOURNEY_HALF_W, journeyFreeW, type V3 } from './layout'
import { live, useTick, type Alert, type Msg } from './live'

// ---- layout: five stations in one row, each on its own plinth ----------------------------------
const X = { sensor: -11, gateway: -5.5, brain: 0, db: 5.5, desk: 11 }
const FLOOR = -0.25
/** Where packets leave and arrive: the top of each device, so they never fly through a model. */
const PORT: Record<string, V3> = {
  sensor: [X.sensor + 0.8, 4.5, -0.5], gateway: [X.gateway, 2.45, -0.2],
  brain: [X.brain, 5.75, 0], db: [X.db, 3.15, 0], dash: [X.desk - 0.75, 4.15, -0.7], phone: [X.desk + 1.9, 3.3, 0.3],
}
const arc = (a: string, b: string, lift = 1.5) => {
  const A = new THREE.Vector3(...PORT[a]), B = new THREE.Vector3(...PORT[b])
  const mid = A.clone().add(B).multiplyScalar(0.5)
  mid.y = Math.max(A.y, B.y) + lift
  return new THREE.QuadraticBezierCurve3(A, mid, B)
}
const LINK = {
  wifi: arc('sensor', 'gateway', 1.3), mqtt: arc('gateway', 'brain', 1.4), sql: arc('brain', 'db', 0.5), ws: arc('db', 'dash', 1.0),   // sql and ws stay low: the alert wire passes above them
  alert: arc('brain', 'phone', 2.0),
}
/** Each wire's protocol sits on its crest, where the wire runs flat. `under`: the wire has no crest of its own, so hang the tag below the middle. */
const TAGS: [keyof typeof LINK, string, 'under'?][] = [['wifi', 'Wi-Fi · MQTT'], ['mqtt', 'Internet'], ['sql', 'SQL', 'under'], ['ws', 'WebSocket'], ['alert', 'WhatsApp alert']]
// The sensor box's two cables (box-local), and the way a valve command gets from the antenna to the valve: down the wire.
const CABLE_FLOW: V3[] = [[-0.45, 1.7, -0.45], [-0.5, 1.35, -0.1], [-0.85, 1.4, 0.7], [-0.9, 1.34, 0.9]]
const CABLE_VALVE: V3[] = [[0.55, 1.7, -0.45], [0.7, 1.35, -0.1], [1.4, 1.5, 0.6], [1.42, 1.45, 0.9]]
const TO_VALVE = new THREE.CatmullRomCurve3(([[0.8, 4.5, -0.5], [0.8, 3.45, -0.5], [0.6, 2.6, -0.5], ...CABLE_VALVE] as V3[])
  .map((p) => new THREE.Vector3(p[0] + X.sensor, p[1], p[2])))

const DETECTORS: [string, string, string][] = [['D1', 'leak', 'water balance'], ['D2', 'burst', 'burst'], ['D3', 'night_flow', 'night flow'],
  ['D4', 'overflow', 'overflow'], ['D5', 'tank_low', 'low tank'], ['D6', 'waste', 'waste'], ['D7', 'sensor_fault', 'sensor health']]
const BLADE_Y = (i: number) => 4.3 - i * 0.58

// ---- wires: light runs inside them. Readings flow one way all the time; an alert or a valve command is one red pulse.
type WireId = keyof typeof LINK | 'valve'
const CURVE: Record<WireId, THREE.Curve<THREE.Vector3>> = { ...LINK, valve: TO_VALVE }
const WIRES = Object.keys(CURVE) as WireId[]
const LEN = Object.fromEntries(WIRES.map((k) => [k, CURVE[k].getLength()])) as Record<WireId, number>
/** A reading's path, and how far along it each wire starts: the light leaves one wire as it enters the next. */
const DATA: WireId[] = ['wifi', 'mqtt', 'sql', 'ws']
const START = Object.fromEntries(DATA.map((k, i) => [k, DATA.slice(0, i).reduce((d, w) => d + LEN[w], 0)])) as Partial<Record<WireId, number>>
type Leg = { w: WireId; back?: boolean }
/** One red pulse. `d` is how far it has run (world units); below zero it is still waiting its turn. */
type Shot = { legs: Leg[]; d: number; done?: () => void }
const ROUTE: Record<'alert' | 'command', Leg[]> = {
  alert: [{ w: 'alert' }],
  command: [{ w: 'mqtt', back: true }, { w: 'wifi', back: true }, { w: 'valve' }],
}
const FLOW_SPEED = 3.2, GAP = 4.2, SHOT_SPEED = 6.5, SLOTS = 4       // world units a second; units between two readings; pulses a wire can show

const FONT = '"Geist Variable", system-ui, sans-serif'
const serious = (a: Alert) => a.severity === 'critical' || a.severity === 'high'
const nice = (s: string) => { const t = s.replace(/_/g, ' '); return t.charAt(0).toUpperCase() + t.slice(1) }
const hhmm = (m: Msg | null) => (m?.sim_time ? m.sim_time.slice(11, 16) : '--:--')

function canvasTex(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void) {
  const cv = document.createElement('canvas')
  cv.width = w; cv.height = h
  draw(cv.getContext('2d')!)
  const t = new THREE.CanvasTexture(cv)
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8
  return t
}
function rr(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath(); c.roundRect(x, y, w, h, r)
}
/** Text that never leaves its box: cut with an ellipsis at `max` pixels. */
function fit(c: CanvasRenderingContext2D, s: string, max: number) {
  if (c.measureText(s).width <= max) return s
  let t = s
  while (t.length > 1 && c.measureText(t + '…').width > max) t = t.slice(0, -1)
  return t.trimEnd() + '…'
}
function wrap(c: CanvasRenderingContext2D, s: string, max: number, lines: number) {
  const out: string[] = []
  let cur = ''
  for (const w of s.split(' ')) {
    const next = cur ? `${cur} ${w}` : w
    if (c.measureText(next).width <= max || !cur) cur = next
    else { out.push(cur); cur = w }
  }
  if (cur) out.push(cur)
  if (out.length > lines) { out.length = lines; out[lines - 1] = fit(c, out[lines - 1] + ' …', max) }
  return out.map((l) => fit(c, l, max))
}

/** Many copies of one small mesh (pins, screws, LEDs) in a single draw call. */
function Many({ at, children }: { at: V3[]; children: ReactNode }) {
  const ref = useRef<THREE.InstancedMesh>(null!)
  useLayoutEffect(() => {
    const m = new THREE.Matrix4()
    at.forEach((p, i) => ref.current.setMatrixAt(i, m.makeTranslation(p[0], p[1], p[2])))
    ref.current.instanceMatrix.needsUpdate = true
  }, [at])
  return <instancedMesh ref={ref} args={[undefined, undefined, at.length]}>{children}</instancedMesh>
}

function Cable({ pts, color = '#17191c', r = 0.035 }: { pts: V3[]; color?: string; r?: number }) {
  const geo = useMemo(() => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p))), 32, r, 8), [pts, r])
  return <mesh geometry={geo} castShadow><meshStandardMaterial color={color} roughness={0.6} /></mesh>
}

function Plinth({ x, w, d, z = 0 }: { x: number; w: number; d: number; z?: number }) {
  return (
    <RoundedBox args={[w, 0.25, d]} radius={0.06} smoothness={3} position={[x, FLOOR + 0.125, z]} receiveShadow castShadow>
      <meshStandardMaterial color="#D9DFE4" roughness={0.85} />
    </RoundedBox>
  )
}

/** Labels are HTML that shrinks with distance, and the camera backs off until the row fits the window. So their size
 *  follows the window: never wider than the gap between two stations (that ratio depends on the height alone),
 *  and close to their CSS size when the row fills the width. */
function useLabelScale() {
  const { width: w, height: h } = useThree((s) => s.size)
  return Math.min(0.0298 * h, Math.max(22, (2 * JOURNEY_HALF_W * h) / journeyFreeW(w)))
}

/** Station label: hangs under its anchor point and wraps, so it can't spill or cover the model. */
function Label({ x, z, n, title, text }: { x: number; z: number; n: number; title: string; text: string }) {
  return (
    <Html position={[x, FLOOR, z]} distanceFactor={useLabelScale()} zIndexRange={[10, 0]}>
      <div className="jlabel"><b><i>{n}</i>{title}</b><span>{text}</span></div>
    </Html>
  )
}

const WIRE_VERT = /* glsl */ `
  varying vec2 vUv; varying vec3 vN; varying vec3 vV;
  void main() {
    vUv = uv;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vN = normalMatrix * normal; vV = -mv.xyz;
    gl_Position = projectionMatrix * mv;
  }`
// The tube's u runs along the wire by length, so one speed in world units is one speed on screen: no easing at the bends.
const WIRE_FRAG = /* glsl */ `
  uniform float uLen, uOffset, uFlow, uDist, uLive, uBusy;
  uniform vec3 uColor, uHot;
  uniform vec2 uHead[${SLOTS}];                 // red pulses: x = where the head is (world units along the wire), y = direction, 0 = none
  varying vec2 vUv; varying vec3 vN; varying vec3 vV;
  // brightness at "behind" units behind a pulse's head: a sharp front, a long fading tail
  float comet(float behind, float tail) { return behind >= 0.0 ? exp(-behind / tail) : exp(behind / 0.14); }
  void main() {
    float s = vUv.x * uLen;
    float core = pow(abs(dot(normalize(vN), normalize(vV))), 1.5);                // bright middle, soft edge
    float ends = smoothstep(0.0, 0.55, s) * smoothstep(0.0, 0.55, uLen - s);      // sink into a device, rise out of the next
    float behind = mod(uDist - uOffset - s, ${GAP.toFixed(1)});
    if (behind > ${(GAP - 0.4).toFixed(1)}) behind -= ${GAP.toFixed(1)};
    float flow = comet(behind, 0.85) * uFlow * mix(0.3, 1.0, uLive) * (1.0 - 0.9 * uBusy);
    float hot = 0.0;
    for (int i = 0; i < ${SLOTS}; i++) hot = max(hot, comet((uHead[i].x - s) * uHead[i].y, 1.3) * abs(uHead[i].y));
    float a = max(flow, hot);
    vec3 col = mix(uColor, uHot, hot / max(flow + hot, 0.001));
    col = mix(col, vec3(1.0), 0.3 * pow(a, 6.0)) * (1.0 + 1.3 * pow(a, 3.0));     // the head burns brighter, a touch whiter
    gl_FragColor = vec4(col, min(1.0, a * 1.15) * core * ends);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`

function wire(id: WireId) {
  const heads = Array.from({ length: SLOTS }, () => new THREE.Vector2())
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, toneMapped: false, vertexShader: WIRE_VERT, fragmentShader: WIRE_FRAG,
    uniforms: {
      uLen: { value: LEN[id] }, uOffset: { value: START[id] ?? 0 }, uFlow: { value: id in START ? 1 : 0 },
      uDist: { value: 0 }, uLive: { value: 0 }, uBusy: { value: 0 },
      uColor: { value: new THREE.Color('#1570FF') }, uHot: { value: new THREE.Color(COLORS.alert) }, uHead: { value: heads },
    },
  })
  return { id, mat, heads, geo: new THREE.TubeGeometry(CURVE[id], 96, 0.085, 10), n: 0, busy: false }
}

type Fx = { shots: Shot[]; alive: number; frame: number }

/** The links between stations: a faint line with its protocol, and the light that runs inside it. */
function Wires({ fx }: { fx: { current: Fx } }) {
  const scale = useLabelScale()
  const wires = useMemo(() => WIRES.map(wire), [])
  useEffect(() => () => wires.forEach((w) => { w.geo.dispose(); w.mat.dispose() }), [wires])
  const lines = useMemo(() => (Object.keys(LINK) as (keyof typeof LINK)[]).map((k) => ({ k, pts: LINK[k].getSpacedPoints(48) })), [])
  const tags = useMemo(() => TAGS.map(([k, text, under]) => {       // next to the wire, never on it: the light must stay in view
    if (under) {
      const p = LINK[k].getPointAt(0.5), t = LINK[k].getTangentAt(0.5)
      return { k, text, at: [p.x, p.y - 0.46 - Math.abs(t.y / t.x) * (0.2 + 0.085 * text.length), p.z] as V3 }   // steeper wire, lower tag
    }
    const top = LINK[k].getPoints(100).reduce((a, b) => (b.y > a.y ? b : a))
    return { k, text, at: [top.x, top.y + 0.5, top.z] as V3 }
  }), [])
  const run = useRef({ dist: 0, live: 0 })
  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.05)                         // after a long frame the light carries on, it does not leap
    const r = run.current, f = fx.current, now = performance.now()
    if (now - f.frame > 500) f.shots = []                    // back from the dashboard or a hidden tab: a pulse frozen mid-wire is stale
    f.frame = now
    r.live += ((now - f.alive < 600 ? 1 : 0) - r.live) * Math.min(1, dt * 4)      // readings stopped (paused, offline): the flow stops too
    r.dist = (r.dist + dt * FLOW_SPEED * r.live) % (GAP * 64)
    for (const w of wires) { w.n = 0; w.busy = false }
    f.shots = f.shots.filter((sh) => {
      const before = sh.d
      sh.d += dt * SHOT_SPEED
      let start = 0
      for (const leg of sh.legs) {
        const w = wires[WIRES.indexOf(leg.w)], L = LEN[leg.w], at = sh.d - start
        if (at > -0.5 && at < L + 7 && w.n < SLOTS) {        // on this wire, or just past it with the tail still fading
          w.heads[w.n++].set(leg.back ? L - at : at, leg.back ? -1 : 1)
          if (at < L + 1.5) w.busy = true
        }
        start += L
      }
      if (before < start && sh.d >= start) sh.done?.()       // the head has reached the far end
      return sh.d < start + 7
    })
    for (const w of wires) {
      for (let i = w.n; i < SLOTS; i++) w.heads[i].set(0, 0)
      const u = w.mat.uniforms
      u.uDist.value = r.dist; u.uLive.value = r.live
      u.uBusy.value += ((w.busy ? 1 : 0) - u.uBusy.value) * Math.min(1, dt * 6)   // a wire carrying a red pulse dims its readings
    }
  })
  return (
    <>
      {lines.map(({ k, pts }) => (
        <Line key={k} points={pts} color={k === 'alert' ? COLORS.alert : '#3B82C4'} lineWidth={1.3} transparent opacity={k === 'alert' ? 0.32 : 0.4} />
      ))}
      {wires.map((w) => <mesh key={w.id} geometry={w.geo} material={w.mat} frustumCulled={false} renderOrder={2} />)}
      {tags.map(({ k, text, at }) => (
        <Html key={k} position={at} center distanceFactor={scale} zIndexRange={[9, 0]}><div className={`jtag ${k === 'alert' ? 'hot' : ''}`}>{text}</div></Html>
      ))}
    </>
  )
}

// ---- 1 · sensor box: IP65 enclosure with the ESP32 inside, on a pipe with a flow sensor and a solenoid valve
const BOX: V3 = [0, 2.55, -0.5]
const SCREWS: V3[] = [[-0.98, 0.68, 0], [0.98, 0.68, 0], [-0.98, -0.68, 0], [0.98, -0.68, 0]]
function SensorNode() {
  const led = useRef<THREE.MeshStandardMaterial>(null!)
  const ring = useRef<THREE.MeshStandardMaterial>(null!)
  const knob = useRef<THREE.Mesh>(null!)
  const seen = useRef(0)
  const sticker = useMemo(() => canvasTex(256, 80, (c) => {
    c.fillStyle = '#F4C542'; rr(c, 0, 0, 256, 80, 10); c.fill()
    c.fillStyle = '#17191c'; c.font = `700 30px ${FONT}`; c.fillText('PureIT', 14, 36); c.font = `500 20px ${FONT}`; c.fillText('sensor node · IP65', 14, 64)
  }), [])
  const pcb = (
    <group>
      <mesh><boxGeometry args={[1.5, 0.05, 0.8]} /><meshStandardMaterial color="#14161A" roughness={0.5} /></mesh>
      <mesh position={[0.35, 0.07, 0]}><boxGeometry args={[0.6, 0.09, 0.5]} /><meshStandardMaterial color="#C9CED4" metalness={0.8} roughness={0.3} /></mesh>
    </group>
  )
  useFrame((_, dt) => {
    if (live.tick !== seen.current) { seen.current = live.tick; led.current.emissiveIntensity = 6 }
    led.current.emissiveIntensity = Math.max(0.3, led.current.emissiveIntensity - dt * 14)
    const closed = Object.values(live.msg?.valves ?? {}).includes('CLOSED') || live.msg?.pump === 'OFF'
    ring.current.color.set(closed ? COLORS.alert : '#3DD68C'); ring.current.emissive.copy(ring.current.color)
    knob.current.position.y += ((closed ? 1.86 : 2.0) - knob.current.position.y) * Math.min(1, dt * 6)
  })
  const steel = <meshStandardMaterial color="#8E99A4" metalness={0.75} roughness={0.35} />
  const brass = <meshStandardMaterial color="#C9A24B" metalness={0.9} roughness={0.3} />
  return (
    <group position={[X.sensor, 0, 0]}>
      {/* the water pipe, on two stands */}
      <group position={[0, 0.8, 0.9]}>
        <mesh rotation={[0, 0, Math.PI / 2]} castShadow><cylinderGeometry args={[0.3, 0.3, 4.4, 32]} /><meshStandardMaterial color="#6F8798" metalness={0.45} roughness={0.38} /></mesh>
        {[-2.2, 2.2].map((x) => (
          <group key={x} position={[x, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
            <mesh castShadow><cylinderGeometry args={[0.46, 0.46, 0.12, 32]} />{steel}</mesh>
            <mesh position={[0, x > 0 ? -0.065 : 0.065, 0]} rotation={[x > 0 ? Math.PI / 2 : -Math.PI / 2, 0, 0]}><circleGeometry args={[0.24, 24]} />
              <meshStandardMaterial color="#4BA3FF" emissive="#4BA3FF" emissiveIntensity={0.6} /></mesh>
          </group>
        ))}
        {[-1.85, 0.05, 1.85].map((x) => (
          <group key={x} position={[x, 0, 0]}>
            <mesh rotation={[0, Math.PI / 2, 0]} castShadow><torusGeometry args={[0.33, 0.045, 10, 28]} />{steel}</mesh>
            <mesh position={[0, -0.55, 0]} castShadow><cylinderGeometry args={[0.07, 0.07, 0.5, 12]} />{steel}</mesh>
            <mesh position={[0, -0.78, 0]}><cylinderGeometry args={[0.24, 0.24, 0.04, 20]} />{steel}</mesh>
          </group>
        ))}
        {/* flow sensor: black body, brass nuts, hall-sensor housing on top */}
        <group position={[-0.9, 0, 0]}>
          <mesh rotation={[0, 0, Math.PI / 2]} castShadow><cylinderGeometry args={[0.4, 0.4, 0.8, 28]} /><meshStandardMaterial color="#1B1D21" roughness={0.55} /></mesh>
          {[-0.47, 0.47].map((x) => <mesh key={x} position={[x, 0, 0]} rotation={[0, 0, Math.PI / 2]} castShadow><cylinderGeometry args={[0.43, 0.43, 0.14, 6]} />{brass}</mesh>)}
          <RoundedBox args={[0.46, 0.28, 0.5]} radius={0.05} position={[0, 0.46, 0]} castShadow><meshStandardMaterial color="#1B1D21" roughness={0.55} /></RoundedBox>
        </group>
        {/* solenoid valve: brass body, black coil; the ring is green when open, red when the brain closes it */}
        <group position={[1.05, 0, 0]}>
          <mesh rotation={[0, 0, Math.PI / 2]} castShadow><cylinderGeometry args={[0.42, 0.42, 1.0, 6]} />{brass}</mesh>
          <mesh castShadow><boxGeometry args={[0.6, 0.72, 0.6]} />{brass}</mesh>
          <mesh position={[0, 0.66, 0]} castShadow><cylinderGeometry args={[0.36, 0.36, 0.62, 28]} /><meshStandardMaterial color="#17191c" roughness={0.45} /></mesh>
          <mesh position={[0, 0.98, 0]} rotation={[Math.PI / 2, 0, 0]}><torusGeometry args={[0.37, 0.04, 10, 32]} />
            <meshStandardMaterial ref={ring} color="#3DD68C" emissive="#3DD68C" emissiveIntensity={1.6} toneMapped={false} /></mesh>
          <RoundedBox args={[0.3, 0.26, 0.3]} radius={0.04} position={[0.4, 0.62, 0]} castShadow><meshStandardMaterial color="#24272c" roughness={0.5} /></RoundedBox>
        </group>
      </group>
      <mesh ref={knob} position={[1.05, 2.0, 0.9]} castShadow><cylinderGeometry args={[0.1, 0.1, 0.34, 16]} /><meshStandardMaterial color="#D6DAE0" metalness={0.9} roughness={0.2} /></mesh>
      {/* enclosure on a post, lid clear so the board shows */}
      <mesh position={[0, 0.95, -0.98]} castShadow><boxGeometry args={[0.14, 1.9, 0.14]} />{steel}</mesh>
      <mesh position={[0, 0.03, -0.98]}><boxGeometry args={[0.7, 0.06, 0.5]} />{steel}</mesh>
      <group position={BOX}>
        <mesh position={[0, 0, -0.37]} castShadow><boxGeometry args={[2.2, 1.6, 0.06]} /><meshStandardMaterial color="#D5DADF" roughness={0.6} /></mesh>
        {[[0, 0.77, 0, 2.2, 0.07], [0, -0.77, 0, 2.2, 0.07], [-1.065, 0, 0, 0.07, 1.6], [1.065, 0, 0, 0.07, 1.6]].map(([x, y, z, w, h]) => (
          <mesh key={`${x}${y}`} position={[x, y, z]} castShadow><boxGeometry args={[w, h, 0.8]} /><meshStandardMaterial color="#DDE1E6" roughness={0.55} /></mesh>
        ))}
        <group position={[-0.1, 0.1, -0.3]} rotation={[Math.PI / 2, 0, 0]}><Fitted file="esp32" size={1.55} flat fallback={pcb} /></group>
        <mesh position={[0.55, -0.48, -0.28]}><boxGeometry args={[0.7, 0.22, 0.14]} /><meshStandardMaterial color="#2E9E63" roughness={0.5} /></mesh>
        <mesh position={[-0.8, 0.5, -0.2]}><sphereGeometry args={[0.055, 12, 12]} /><meshStandardMaterial ref={led} color="#4BA3FF" emissive="#4BA3FF" emissiveIntensity={0.3} toneMapped={false} /></mesh>
        <RoundedBox args={[2.2, 1.6, 0.05]} radius={0.02} position={[0, 0, 0.4]}>
          <meshStandardMaterial color="#DCEAF3" transparent opacity={0.2} roughness={0.08} metalness={0.1} depthWrite={false} /></RoundedBox>
        <group position={[0, 0, 0.44]}><Many at={SCREWS}><sphereGeometry args={[0.05, 10, 10]} /><meshStandardMaterial color="#9AA3AD" metalness={0.9} roughness={0.3} /></Many></group>
        <mesh position={[-0.62, -0.56, 0.43]}><planeGeometry args={[0.72, 0.225]} /><meshStandardMaterial map={sticker} roughness={0.7} /></mesh>
        {[-0.45, 0.55].map((x) => <mesh key={x} position={[x, -0.88, 0.05]} castShadow><cylinderGeometry args={[0.09, 0.11, 0.18, 12]} /><meshStandardMaterial color="#3a3f46" roughness={0.5} /></mesh>)}
        {/* antenna */}
        <mesh position={[0.8, 0.86, 0]}><cylinderGeometry args={[0.07, 0.07, 0.12, 12]} />{brass}</mesh>
        <mesh position={[0.8, 1.42, 0]} castShadow><cylinderGeometry args={[0.035, 0.045, 1.0, 10]} /><meshStandardMaterial color="#17191c" roughness={0.5} /></mesh>
      </group>
      <Cable pts={CABLE_FLOW} /><Cable pts={CABLE_VALVE} />
    </group>
  )
}

// ---- 2 · gateway: a Raspberry Pi on a tilted stand ------------------------------------------------
const TILT = 0.96                                               // 55°: the board faces the camera
const POWER: V3[] = [[-1.2, 0.2, 0.93], [-1.22, 0.07, 1.16], [-1.5, 0.035, 1.22], [-1.9, 0.035, 0.7]]
const PINS: V3[] = Array.from({ length: 40 }, (_, i) => [-1.5 + Math.floor(i / 2) * 0.1263, 0.2, i % 2 ? -0.89 : -1.01] as V3)
const WEDGE = (() => {
  const s = new THREE.Shape()
  s.moveTo(0.75, 0); s.lineTo(-0.65, 0); s.lineTo(-0.65, 2.0); s.closePath()
  const g = new THREE.ExtrudeGeometry(s, { depth: 3.0, bevelEnabled: true, bevelSize: 0.03, bevelThickness: 0.03, bevelSegments: 2 })
  g.rotateY(-Math.PI / 2); g.translate(1.5, 0, 0)               // profile now in (z, y), extruded along x
  return g
})()
function Gateway() {
  const act = useRef<THREE.MeshStandardMaterial>(null!)
  const seen = useRef(0)
  const silk = useMemo(() => canvasTex(1024, 675, (c) => {
    c.fillStyle = '#1C7A4C'; c.fillRect(0, 0, 1024, 675)
    c.strokeStyle = 'rgba(190,235,200,.28)'; c.lineWidth = 3
    for (let i = 0; i < 26; i++) {                                // copper traces
      const y = 150 + i * 16, x0 = 120 + ((i * 53) % 260), x1 = 520 + ((i * 97) % 330)
      c.beginPath(); c.moveTo(x0, y); c.lineTo(x1 - 30, y); c.lineTo(x1, y + ((i % 2) ? 26 : -26)); c.stroke()
    }
    c.fillStyle = '#E9C46A'
    for (const [x, y] of [[36, 36], [988 - 250, 36], [36, 639], [988 - 250, 639]]) { c.beginPath(); c.arc(x, y, 22, 0, 7); c.fill(); c.fillStyle = '#0d3b24'; c.beginPath(); c.arc(x, y, 11, 0, 7); c.fill(); c.fillStyle = '#E9C46A' }
    c.fillStyle = 'rgba(255,255,255,.92)'; c.font = `600 34px ${FONT}`; c.fillText('Raspberry Pi 4', 110, 560); c.font = `400 22px ${FONT}`; c.fillText('gateway · MQTT broker', 110, 596)
  }), [])
  useFrame((_, dt) => {
    if (live.tick !== seen.current) { seen.current = live.tick; act.current.emissiveIntensity = 5 }
    act.current.emissiveIntensity = Math.max(0.15, act.current.emissiveIntensity - dt * 12)
  })
  const metal = <meshStandardMaterial color="#B4BAC2" metalness={0.6} roughness={0.5} />
  const dark = <meshStandardMaterial color="#141518" roughness={0.5} />
  return (
    <group position={[X.gateway, 0, 0]}>
      <mesh geometry={WEDGE} castShadow receiveShadow><meshStandardMaterial color="#2A2E35" metalness={0.35} roughness={0.5} /></mesh>
      <group position={[0, 1.08, 0.165]} rotation={[TILT, 0, 0]}>
        <RoundedBox args={[3.4, 0.07, 2.24]} radius={0.03} castShadow><meshStandardMaterial color="#17633E" roughness={0.6} /></RoundedBox>
        <mesh position={[0, 0.037, 0]} rotation={[-Math.PI / 2, 0, 0]}><planeGeometry args={[3.36, 2.2]} /><meshStandardMaterial map={silk} roughness={0.55} /></mesh>
        {/* 40-pin header */}
        <mesh position={[-0.3, 0.09, -0.95]}><boxGeometry args={[2.56, 0.1, 0.25]} />{dark}</mesh>
        <Many at={PINS}><boxGeometry args={[0.032, 0.22, 0.032]} /><meshStandardMaterial color="#E0B84C" metalness={0.9} roughness={0.3} /></Many>
        {/* chips */}
        <mesh position={[-0.35, 0.075, 0.1]} castShadow><boxGeometry args={[0.62, 0.07, 0.62]} />{metal}</mesh>
        <mesh position={[0.32, 0.065, 0.1]}><boxGeometry args={[0.5, 0.05, 0.4]} />{dark}</mesh>
        <mesh position={[-1.25, 0.07, -0.42]}><boxGeometry args={[0.52, 0.06, 0.36]} />{metal}</mesh>
        <mesh position={[0.85, 0.06, -0.45]}><boxGeometry args={[0.26, 0.04, 0.26]} />{dark}</mesh>
        {/* Ethernet + 2 × USB on the right edge */}
        <group position={[1.36, 0.31, -0.72]}>
          <mesh castShadow><boxGeometry args={[0.82, 0.54, 0.62]} />{metal}</mesh>
          <mesh position={[0.412, 0, 0]}><boxGeometry args={[0.01, 0.38, 0.46]} />{dark}</mesh>
        </group>
        {[0, 0.67].map((z, i) => (
          <group key={z} position={[1.41, 0.34, z]}>
            <mesh castShadow><boxGeometry args={[0.72, 0.6, 0.55]} />{metal}</mesh>
            {[-0.14, 0.14].map((y) => (
              <group key={y} position={[0.362, y, 0]}>
                <mesh><boxGeometry args={[0.01, 0.2, 0.46]} />{dark}</mesh>
                <mesh position={[0.004, -0.03, 0]}><boxGeometry args={[0.01, 0.06, 0.4]} /><meshStandardMaterial color={i ? '#2a2c30' : '#2F6FD6'} roughness={0.4} /></mesh>
              </group>
            ))}
          </group>
        ))}
        {/* USB-C power, 2 × micro-HDMI, audio on the front edge */}
        <mesh position={[-1.2, 0.1, 1.0]}><boxGeometry args={[0.36, 0.13, 0.3]} />{metal}</mesh>
        {[-0.52, 0.02].map((x) => <mesh key={x} position={[x, 0.095, 1.0]}><boxGeometry args={[0.28, 0.12, 0.3]} />{metal}</mesh>)}
        <mesh position={[0.72, 0.15, 0.95]} rotation={[Math.PI / 2, 0, 0]}><cylinderGeometry args={[0.12, 0.12, 0.5, 16]} />{dark}</mesh>
        <mesh position={[-1.74, -0.045, 0]}><boxGeometry args={[0.22, 0.03, 0.44]} /><meshStandardMaterial color="#22262b" roughness={0.4} /></mesh>
        {/* power + activity LEDs */}
        <mesh position={[-1.5, 0.06, 0.72]}><boxGeometry args={[0.08, 0.04, 0.05]} /><meshStandardMaterial color="#FF5A5A" emissive="#FF5A5A" emissiveIntensity={1.4} toneMapped={false} /></mesh>
        <mesh position={[-1.5, 0.06, 0.58]}><boxGeometry args={[0.08, 0.04, 0.05]} /><meshStandardMaterial ref={act} color="#3DD68C" emissive="#3DD68C" emissiveIntensity={0.15} toneMapped={false} /></mesh>
      </group>
      {/* power lead from the USB-C port down to the plinth */}
      <Cable pts={POWER} r={0.04} />
    </group>
  )
}

// ---- 3 · brain: a server rack, one blade per detector ----------------------------------------------
function Brain({ flash }: { flash: { current: Record<string, number> } }) {
  const leds = useRef<THREE.MeshStandardMaterial[]>([])
  const faces = useRef<THREE.MeshStandardMaterial[]>([])
  const link = useRef<THREE.MeshStandardMaterial>(null!)
  const seen = useRef(0)
  const [hot, setHot] = useState('')
  const hotRef = useRef('')
  const scale = useLabelScale()
  const blades = useMemo(() => DETECTORS.map(([d, , name]) => canvasTex(1024, 160, (c) => {
    const g = c.createLinearGradient(0, 0, 0, 160); g.addColorStop(0, '#2B3038'); g.addColorStop(1, '#20242A')
    c.fillStyle = g; c.fillRect(0, 0, 1024, 160)
    c.fillStyle = '#15181C'; c.fillRect(0, 0, 54, 160); c.fillRect(970, 0, 54, 160)
    c.fillStyle = '#8D96A2'; for (const x of [27, 997]) for (const y of [36, 124]) { c.beginPath(); c.arc(x, y, 9, 0, 7); c.fill() }
    c.fillStyle = '#F2F4F7'; c.font = `700 78px ${FONT}`; c.fillText(d, 84, 108)
    c.fillStyle = '#C3CAD4'; c.font = `500 48px ${FONT}`; c.fillText(fit(c, name, 366), 214, 105)
    c.fillStyle = '#0F1114'; for (let x = 590; x < 800; x += 22) for (let y = 34; y < 134; y += 22) { c.beginPath(); c.arc(x, y, 6.5, 0, 7); c.fill() }
  })), [])
  const head = useMemo(() => canvasTex(1024, 120, (c) => {
    c.fillStyle = '#111316'; c.fillRect(0, 0, 1024, 120)
    c.fillStyle = '#4BA3FF'; rr(c, 36, 34, 52, 52, 13); c.fill()
    c.fillStyle = '#F2F4F7'; c.font = `600 50px ${FONT}`; c.fillText('PureIT brain', 110, 78)
    c.fillStyle = '#7E8691'; c.font = `400 34px ${FONT}`; c.textAlign = 'right'; c.fillText('FastAPI · 7 detectors', 990, 76)
  }), [])
  const vents = useMemo(() => canvasTex(1024, 128, (c) => {
    c.fillStyle = '#1A1D22'; c.fillRect(0, 0, 1024, 128)
    c.fillStyle = '#0B0C0E'; for (let x = 40; x < 990; x += 30) { rr(c, x, 26, 14, 76, 7); c.fill() }
  }), [])
  useFrame((_, dt) => {
    const open = new Set((live.msg?.open_alerts ?? []).map((a) => a.type))
    let key = ''
    DETECTORS.forEach(([, type], i) => {
      const f = (flash.current[type] = Math.max(0, (flash.current[type] ?? 0) - dt * 0.6))
      const on = f > 0 || open.has(type)
      if (on) key += i
      const m = leds.current[i]
      m.color.set(on ? COLORS.alert : '#3DD68C'); m.emissive.copy(m.color)
      m.emissiveIntensity = f > 0 ? 2 + 3 * f : on ? 1.6 : 0.7
      faces.current[i].emissiveIntensity = f > 0 ? 0.1 + 0.45 * f : on ? 0.12 : 0
    })
    if (key !== hotRef.current) { hotRef.current = key; setHot(key) }
    if (live.tick !== seen.current) { seen.current = live.tick; link.current.emissiveIntensity = 5 }
    link.current.emissiveIntensity = Math.max(0.3, link.current.emissiveIntensity - dt * 12)
  })
  return (
    <group position={[X.brain, 0, 0]}>
      <RoundedBox args={[3.6, 5.2, 2.4]} radius={0.07} smoothness={3} position={[0, 2.6, 0]} castShadow receiveShadow>
        <meshStandardMaterial color="#1C1F24" metalness={0.55} roughness={0.42} /></RoundedBox>
      <mesh position={[0, 2.6, 1.205]}><planeGeometry args={[3.3, 4.95]} /><meshStandardMaterial color="#0C0D10" roughness={0.8} /></mesh>
      {[-1.7, 1.7].map((x) => <mesh key={x} position={[x, 2.6, 1.22]}><boxGeometry args={[0.1, 4.95, 0.05]} /><meshStandardMaterial color="#30353D" metalness={0.7} roughness={0.35} /></mesh>)}
      <mesh position={[0, 4.84, 1.235]}><planeGeometry args={[3.2, 0.375]} /><meshStandardMaterial map={head} roughness={0.5} /></mesh>
      {DETECTORS.map(([d], i) => (
        <group key={d} position={[0, BLADE_Y(i), 1.25]}>
          <mesh castShadow><boxGeometry args={[3.2, 0.5, 0.1]} />
            <meshStandardMaterial ref={(m) => { if (m) faces.current[i] = m }} map={blades[i]} metalness={0.35} roughness={0.5} emissive={COLORS.alert} emissiveIntensity={0} /></mesh>
          <mesh position={[1.12, 0, 0.055]}><boxGeometry args={[0.42, 0.09, 0.02]} />
            <meshStandardMaterial ref={(m) => { if (m) leds.current[i] = m }} color="#3DD68C" emissive="#3DD68C" emissiveIntensity={0.7} toneMapped={false} /></mesh>
        </group>
      ))}
      <mesh position={[0, 0.34, 1.235]}><planeGeometry args={[3.2, 0.4]} /><meshStandardMaterial map={vents} roughness={0.6} /></mesh>
      {/* uplink box on top: where packets arrive */}
      <RoundedBox args={[1.3, 0.2, 0.8]} radius={0.05} position={[0, 5.3, 0]} castShadow><meshStandardMaterial color="#E6E9ED" roughness={0.5} /></RoundedBox>
      <mesh position={[0.45, 5.32, 0.405]}><boxGeometry args={[0.16, 0.05, 0.01]} /><meshStandardMaterial ref={link} color="#4BA3FF" emissive="#4BA3FF" emissiveIntensity={0.3} toneMapped={false} /></mesh>
      {[-0.5, 0.5].map((x) => <mesh key={x} position={[x, 5.62, -0.25]} rotation={[0, 0, x * -0.3]} castShadow><cylinderGeometry args={[0.03, 0.04, 0.5, 10]} /><meshStandardMaterial color="#17191c" roughness={0.5} /></mesh>)}
      {/* which detector fired, in words, next to its blade */}
      {DETECTORS.map(([d, , name], i) => hot.includes(String(i)) && (
        <Html key={d} position={[1.95, BLADE_Y(i), 1.3]} distanceFactor={scale} zIndexRange={[11, 0]}><div className="jtag hot side">{d} · {name}</div></Html>
      ))}
    </group>
  )
}

// ---- 4 · database -------------------------------------------------------------------------------
const DB_LEDS: V3[] = [0.54, 1.46, 2.38].flatMap((y) => [-0.95, -0.82, -0.69].map((a) => [Math.sin(a) * 1.46, y + 0.2, Math.cos(a) * 1.46] as V3))
function Db({ hits }: { hits: { current: number } }) {
  const rings = useRef<THREE.MeshStandardMaterial[]>([])
  const plate = useMemo(() => canvasTex(640, 220, (c) => {
    c.fillStyle = '#0E1013'; c.fillRect(0, 0, 640, 220)
    c.fillStyle = '#F2F4F7'; c.font = `700 84px ${FONT}`; c.textAlign = 'center'; c.fillText('NeonDB', 320, 104)
    c.fillStyle = '#2BD4BD'; c.font = `500 36px ${FONT}`; c.fillText('Postgres · every reading', 320, 168)
  }), [])
  useFrame((_, dt) => {
    hits.current = Math.max(0, hits.current - dt * 3)
    rings.current.forEach((m) => { m.emissiveIntensity = 0.5 + 2.4 * hits.current })
  })
  const rim = <meshStandardMaterial color="#9AA3AF" metalness={0.9} roughness={0.25} />
  return (
    <group position={[X.db, 0, 0]}>
      <mesh position={[0, 0.06, 0]} castShadow><cylinderGeometry args={[1.56, 1.6, 0.12, 48]} /><meshStandardMaterial color="#15171A" metalness={0.5} roughness={0.5} /></mesh>
      {[0.54, 1.46, 2.38].map((y) => (
        <group key={y} position={[0, y, 0]}>
          <mesh castShadow><cylinderGeometry args={[1.45, 1.45, 0.8, 56]} /><meshStandardMaterial color="#2A2F37" metalness={0.65} roughness={0.32} /></mesh>
          {[-0.4, 0.4].map((d) => <mesh key={d} position={[0, d, 0]}><cylinderGeometry args={[1.49, 1.49, 0.05, 56]} />{rim}</mesh>)}
        </group>
      ))}
      {[1.0, 1.92].map((y, i) => (
        <mesh key={y} position={[0, y, 0]}><cylinderGeometry args={[1.37, 1.37, 0.12, 48]} />
          <meshStandardMaterial ref={(m) => { if (m) rings.current[i] = m }} color="#2BD4BD" emissive="#2BD4BD" emissiveIntensity={0.5} toneMapped={false} /></mesh>
      ))}
      <mesh position={[0, 2.795, 0]} rotation={[Math.PI / 2, 0, 0]}><torusGeometry args={[1.0, 0.03, 8, 48]} />
        <meshStandardMaterial ref={(m) => { if (m) rings.current[2] = m }} color="#2BD4BD" emissive="#2BD4BD" emissiveIntensity={0.5} toneMapped={false} /></mesh>
      {/* name plate wrapped round the middle disc */}
      <mesh position={[0, 1.46, 0]}><cylinderGeometry args={[1.462, 1.462, 0.5, 32, 1, true, -0.5, 1.0]} /><meshStandardMaterial map={plate} roughness={0.5} /></mesh>
      <Many at={DB_LEDS}><sphereGeometry args={[0.035, 8, 8]} /><meshStandardMaterial color="#3DD68C" emissive="#3DD68C" emissiveIntensity={1.6} toneMapped={false} /></Many>
    </group>
  )
}

// ---- 5 · desk: the dashboard on a monitor, the alert on a phone ----------------------------------
function Screen({ w, h, px, draw, lag = 0 }: { w: number; h: number; px: number; draw: (c: CanvasRenderingContext2D, m: Msg | null) => void; lag?: number }) {
  const cv = useMemo(() => { const c = document.createElement('canvas'); c.width = px; c.height = Math.round(px * h / w); return c }, [w, h, px])
  const tex = useMemo(() => { const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t }, [cv])
  const wait = useRef(-1)
  useFrame((_, dt) => {                // twice a second is plenty for a clock and a chart; a redraw on every reading cost a frame each time
    if (wait.current > 0 && (wait.current -= dt) > 0) return
    wait.current = wait.current < 0 ? 0.5 + lag : 0.5      // `lag` keeps two screens from redrawing in the same frame
    draw(cv.getContext('2d')!, live.msg)
    tex.needsUpdate = true
  })
  return <mesh><planeGeometry args={[w, h]} /><meshBasicMaterial map={tex} toneMapped={false} /></mesh>
}

/** The monitor shows a small version of the real dashboard: KPIs, campus inflow, open alerts. */
function drawDash(c: CanvasRenderingContext2D, m: Msg | null, flow: number[]) {
  const W = 1024, H = 576
  c.textAlign = 'left'
  c.fillStyle = '#0B0C0E'; c.fillRect(0, 0, W, H)
  c.fillStyle = '#4BA3FF'; rr(c, 28, 20, 32, 32, 8); c.fill()
  c.fillStyle = '#ECEEF1'; c.font = `600 26px ${FONT}`; c.fillText('PureIT', 72, 45)
  c.fillStyle = '#7E8691'; c.font = `500 19px ${FONT}`; c.fillText('Overview     Usage patterns     Forecast     Fair supply', 230, 44)
  c.textAlign = 'right'; c.fillStyle = '#B4BAC3'; c.font = `500 22px ${FONT}`; c.fillText(hhmm(m), W - 28, 44); c.textAlign = 'left'
  const open = m?.open_alerts ?? []
  const kpis: [string, string, string][] = [
    ['Open alerts', String(open.length), open.some(serious) ? '#FF6464' : open.length ? '#F5B544' : '#ECEEF1'],
    ['Lost to faults', `₹${Math.round(m?.totals.rupees_lost ?? 0).toLocaleString('en-IN')}`, (m?.totals.rupees_lost ?? 0) > 0 ? '#FF6464' : '#ECEEF1'],
    ['Saved by auto-response', `${Math.round((m?.totals.litres_saved ?? 0) / 1000)} kL`, '#ECEEF1'],
  ]
  kpis.forEach(([k, v, col], i) => {
    const x = 28 + i * 328
    c.fillStyle = '#121418'; rr(c, x, 72, 312, 124, 14); c.fill(); c.strokeStyle = 'rgba(255,255,255,.08)'; c.lineWidth = 1.5; c.stroke()
    c.fillStyle = '#7E8691'; c.font = `500 19px ${FONT}`; c.fillText(k, x + 20, 108)
    c.fillStyle = col; c.font = `600 54px ${FONT}`; c.fillText(fit(c, v, 276), x + 20, 172)
  })
  // campus inflow
  c.fillStyle = '#121418'; rr(c, 28, 212, 584, 340, 14); c.fill(); c.stroke()
  c.fillStyle = '#ECEEF1'; c.font = `600 21px ${FONT}`; c.fillText('Campus inflow', 48, 250)
  c.fillStyle = '#7E8691'; c.font = `400 19px ${FONT}`; c.fillText(`${(flow[flow.length - 1] ?? 0).toFixed(0)} L/min`, 200, 250)
  c.strokeStyle = 'rgba(255,255,255,.06)'; for (let i = 0; i < 4; i++) { c.beginPath(); c.moveTo(48, 290 + i * 76); c.lineTo(592, 290 + i * 76); c.stroke() }
  if (flow.length > 1) {
    const max = Math.max(10, ...flow) * 1.15
    const px = (i: number) => 48 + (544 * i) / (flow.length - 1), py = (v: number) => 532 - (250 * v) / max
    c.beginPath(); flow.forEach((v, i) => (i ? c.lineTo(px(i), py(v)) : c.moveTo(px(i), py(v))))
    c.strokeStyle = '#4BA3FF'; c.lineWidth = 3.5; c.lineJoin = 'round'; c.stroke()
    c.lineTo(592, 532); c.lineTo(48, 532); c.closePath(); c.fillStyle = 'rgba(75,163,255,.14)'; c.fill()
  }
  // open alerts
  c.lineWidth = 1.5; c.strokeStyle = 'rgba(255,255,255,.08)'
  c.fillStyle = '#121418'; rr(c, 628, 212, 368, 340, 14); c.fill(); c.stroke()
  c.fillStyle = '#ECEEF1'; c.font = `600 21px ${FONT}`; c.fillText('Open alerts', 648, 250)
  if (!open.length) { c.fillStyle = '#7E8691'; c.font = `400 21px ${FONT}`; c.fillText('All normal', 648, 296) }
  open.slice(-5).reverse().forEach((a, i) => {
    const y = 296 + i * 52
    c.fillStyle = serious(a) ? '#FF6464' : '#F5B544'; c.beginPath(); c.arc(656, y - 7, 6, 0, 7); c.fill()
    c.fillStyle = '#ECEEF1'; c.font = `500 21px ${FONT}`; c.fillText(fit(c, nice(a.type), 306), 676, y)
    c.fillStyle = '#7E8691'; c.font = `400 17px ${FONT}`; c.fillText(fit(c, a.location_name, 306), 676, y + 22)
  })
}

/** The phone shows the alert as a chat message, like the WhatsApp message the real system sends. */
function drawPhone(c: CanvasRenderingContext2D, m: Msg | null) {
  const W = 420, H = 898
  c.textAlign = 'left'
  c.fillStyle = '#000'; c.fillRect(0, 0, W, H)
  c.save(); rr(c, 0, 0, W, H, 44); c.clip()
  c.fillStyle = '#0B141A'; c.fillRect(0, 0, W, H)
  c.fillStyle = '#1F2C34'; c.fillRect(0, 0, W, 138)
  c.fillStyle = '#E9EDEF'; c.font = `600 20px ${FONT}`; c.fillText(hhmm(m), 30, 38)
  c.fillStyle = '#E9EDEF'; rr(c, 348, 22, 38, 18, 5); c.fill()
  c.fillStyle = '#0B0C0E'; rr(c, 162, 16, 96, 26, 13); c.fill()                      // camera island
  c.fillStyle = '#4BA3FF'; c.beginPath(); c.arc(52, 94, 26, 0, 7); c.fill()
  c.fillStyle = '#E9EDEF'; c.font = `600 25px ${FONT}`; c.fillText('PureIT alerts', 92, 90)
  c.fillStyle = '#8696A0'; c.font = `400 18px ${FONT}`; c.fillText('automatic · online', 92, 116)
  const list = (m?.open_alerts ?? []).filter(serious).slice(-3)
  if (!list.length) {
    c.fillStyle = '#182229'; rr(c, 110, 172, 200, 40, 12); c.fill()
    c.fillStyle = '#8696A0'; c.font = `500 18px ${FONT}`; c.textAlign = 'center'; c.fillText('No alerts today', 210, 198); c.textAlign = 'left'
  }
  let y = 166
  for (const a of list) {
    c.font = `400 21px ${FONT}`
    const body = wrap(c, `${nice(a.type)} · ${a.location_name}`, 316, 2)
    const act = a.action ? wrap(c, a.action, 316, 2) : []
    const h = 64 + body.length * 28 + act.length * 26 + 30
    c.fillStyle = '#1F2C34'; rr(c, 22, y, 364, h, 18); c.fill()
    c.fillStyle = '#FF6464'; c.beginPath(); c.arc(50, y + 34, 9, 0, 7); c.fill()
    c.font = `600 22px ${FONT}`; c.fillText('Water alert', 70, y + 42)
    c.fillStyle = '#E9EDEF'; c.font = `400 21px ${FONT}`; body.forEach((l, i) => c.fillText(l, 42, y + 78 + i * 28))
    c.fillStyle = '#3DD68C'; c.font = `400 19px ${FONT}`; act.forEach((l, i) => c.fillText(l, 42, y + 78 + body.length * 28 + i * 26))
    c.fillStyle = '#8696A0'; c.font = `400 15px ${FONT}`; c.textAlign = 'right'; c.fillText(a.start.slice(11, 16), 368, y + h - 14); c.textAlign = 'left'
    y += h + 14
  }
  c.fillStyle = '#1F2C34'; rr(c, 22, H - 84, 376, 52, 26); c.fill()
  c.fillStyle = '#8696A0'; c.font = `400 20px ${FONT}`; c.fillText('Message', 50, H - 51)
  c.restore()
}

const DESK_LEGS: V3[] = [[-2.4, 0.57, -1.05], [2.4, 0.57, -1.05], [-2.4, 0.57, 1.05], [2.4, 0.57, 1.05]]
function Desk({ flow, buzz }: { flow: { current: number[] }; buzz: { current: number } }) {
  const phone = useRef<THREE.Group>(null!)
  const wood = useMemo(() => canvasTex(512, 256, (c) => {
    c.fillStyle = '#C9A982'; c.fillRect(0, 0, 512, 256)
    let s = 7
    for (let i = 0; i < 90; i++) {                                 // grain: fixed pseudo-random lines
      s = (s * 1103515245 + 12345) & 0x7fffffff
      const y = s % 256, a = 0.04 + ((s >> 8) % 10) / 120
      c.strokeStyle = `rgba(110,74,38,${a})`; c.lineWidth = 1 + ((s >> 4) % 3)
      c.beginPath(); c.moveTo(0, y); c.bezierCurveTo(170, y + ((s >> 3) % 9) - 4, 340, y - ((s >> 5) % 9) + 4, 512, y + ((s >> 7) % 7) - 3); c.stroke()
    }
  }), [])
  const keys = useMemo(() => canvasTex(512, 160, (c) => {
    c.fillStyle = '#E4E7EA'; c.fillRect(0, 0, 512, 160)
    c.fillStyle = '#FAFBFC'
    for (let r = 0; r < 5; r++) for (let k = 0; k < 14; k++) { if (r === 4 && k > 3 && k < 10) continue; rr(c, 12 + k * 35, 10 + r * 29, 29, 23, 5); c.fill() }
    rr(c, 152, 126, 204, 23, 5); c.fill()
  }), [])
  useFrame((state, dt) => {
    buzz.current = Math.max(0, buzz.current - dt * 0.9)
    phone.current.rotation.z = Math.sin(state.clock.elapsedTime * 55) * 0.05 * Math.min(1, buzz.current * 2)
  })
  const frame = <meshStandardMaterial color="#22252A" metalness={0.6} roughness={0.4} />
  const alu = <meshStandardMaterial color="#BEC3CA" metalness={0.85} roughness={0.3} />
  return (
    <group position={[X.desk, 0, 0]}>
      <RoundedBox args={[5.2, 0.12, 2.5]} radius={0.04} position={[0, 1.2, 0]} castShadow receiveShadow><meshStandardMaterial map={wood} roughness={0.65} /></RoundedBox>
      <Many at={DESK_LEGS}><boxGeometry args={[0.1, 1.14, 0.1]} />{frame}</Many>
      {[-2.4, 2.4].map((x) => <mesh key={x} position={[x, 1.09, 0]}><boxGeometry args={[0.1, 0.1, 2.2]} />{frame}</mesh>)}
      <mesh position={[0, 1.09, -1.05]}><boxGeometry args={[4.8, 0.1, 0.1]} />{frame}</mesh>
      {/* monitor */}
      <group position={[-0.75, 1.26, -0.6]}>
        <RoundedBox args={[1.5, 0.05, 0.9]} radius={0.02} position={[0, 0.025, 0.1]} castShadow>{alu}</RoundedBox>
        <mesh position={[0, 0.6, -0.12]} castShadow><boxGeometry args={[0.18, 1.15, 0.07]} />{alu}</mesh>
        <group position={[0, 1.72, 0]} rotation={[-0.05, 0, 0]}>
          <RoundedBox args={[3.5, 2.05, 0.09]} radius={0.04} smoothness={3} castShadow><meshStandardMaterial color="#101214" metalness={0.4} roughness={0.4} /></RoundedBox>
          <group position={[0, 0.02, 0.047]}><Screen w={3.36} h={1.89} px={1024} draw={(c, m) => drawDash(c, m, flow.current)} /></group>
        </group>
      </group>
      {/* keyboard + mouse */}
      <group position={[-0.75, 1.285, 0.62]}>
        <RoundedBox args={[1.9, 0.05, 0.62]} radius={0.02} castShadow><meshStandardMaterial color="#D9DDE1" roughness={0.5} /></RoundedBox>
        <mesh position={[0, 0.027, 0]} rotation={[-Math.PI / 2, 0, 0]}><planeGeometry args={[1.84, 0.575]} /><meshStandardMaterial map={keys} roughness={0.6} /></mesh>
      </group>
      <mesh position={[0.62, 1.31, 0.66]} scale={[1, 0.5, 1.5]} castShadow><sphereGeometry args={[0.13, 20, 14]} /><meshStandardMaterial color="#F1F3F5" roughness={0.35} /></mesh>
      {/* phone on a stand, turned a little towards the viewer */}
      <group position={[1.9, 1.26, 0.3]} rotation={[0, -0.3, 0]}>
        <RoundedBox args={[0.7, 0.06, 0.7]} radius={0.02} position={[0, 0.03, 0]} castShadow>{alu}</RoundedBox>
        <mesh position={[0, 0.55, -0.2]} rotation={[-0.28, 0, 0]} castShadow><boxGeometry args={[0.5, 1.0, 0.05]} />{alu}</mesh>
        <group ref={phone} position={[0, 1.08, -0.06]} rotation={[-0.28, 0, 0]}>
          <RoundedBox args={[0.95, 1.95, 0.09]} radius={0.045} smoothness={4} castShadow><meshStandardMaterial color="#0E0F11" metalness={0.6} roughness={0.3} /></RoundedBox>
          <group position={[0, 0, 0.047]}><Screen w={0.87} h={1.86} px={420} lag={0.25} draw={drawPhone} /></group>
        </group>
      </group>
    </group>
  )
}

export function Journey() {
  const fx = useRef<Fx>({ shots: [], alive: 0, frame: 0 })
  const flash = useRef<Record<string, number>>({})
  const hits = useRef(0)
  const buzz = useRef(0)
  const flow = useRef<number[]>([])
  const onTick = useCallback((m: Msg) => {
    const f = fx.current, now = performance.now()
    if (!m.paused) { f.alive = now; hits.current = 1 }
    flow.current.push(m.readings['M0'] ?? 0)
    if (flow.current.length > 72) flow.current.shift()
    for (const a of m.new_alerts) flash.current[a.type] = 1
    // Red pulses. Nothing is drawn behind the dashboard or in a hidden tab, so don't save them up for later;
    // and pulses born in the same reading leave one after the other, not on top of each other.
    if (now - f.frame > 500) return
    const go = (legs: Leg[], done?: () => void) => { if (f.shots.length < 8) f.shots.push({ legs, d: -1.6 * f.shots.filter((s) => s.d <= 0).length, done }) }
    for (const a of m.new_alerts) if (serious(a)) go(ROUTE.alert, () => { buzz.current = 1 })     // the phone buzzes when the alert lands
    m.new_actions.forEach(() => go(ROUTE.command))
  }, [])
  useTick(onTick)
  return (
    <group>
      {/* studio: one seamless floor that fades into the backdrop, soft contact shadows, a front fill light */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow position={[0, FLOOR, 0]}><planeGeometry args={[900, 900]} /><meshStandardMaterial color="#AEBBC5" roughness={0.95} /></mesh>
      <ContactShadows position={[0, FLOOR + 0.01, 0]} scale={44} blur={2.4} far={7} opacity={0.4} resolution={512} frames={60} />
      <spotLight position={[-12, 22, 16]} angle={0.85} penumbra={1} intensity={360} castShadow shadow-mapSize={[2048, 2048]} shadow-bias={-0.0004} />
      <Plinth x={X.sensor} w={5.0} d={3.6} z={0.1} /><Plinth x={X.gateway} w={3.9} d={3.2} /><Plinth x={X.brain} w={4.4} d={3.4} />
      <Plinth x={X.db} w={3.9} d={3.9} /><Plinth x={X.desk} w={5.9} d={3.4} />
      <SensorNode /><Gateway /><Brain flash={flash} /><Db hits={hits} /><Desk flow={flow} buzz={buzz} />
      <Wires fx={fx} />
      <Label x={X.sensor} z={1.95} n={1} title="Sensor box" text="ESP32 reads flow, pressure and tank level." />
      <Label x={X.gateway} z={1.65} n={2} title="Gateway" text="Raspberry Pi gathers every box over MQTT." />
      <Label x={X.brain} z={1.75} n={3} title="Brain" text="7 detectors check every reading." />
      <Label x={X.db} z={2.0} n={4} title="Database" text="NeonDB stores readings, alerts, actions." />
      <Label x={X.desk} z={1.75} n={5} title="Dashboard + phone" text="Alerts on screen and on WhatsApp." />
    </group>
  )
}
