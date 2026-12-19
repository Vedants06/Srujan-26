import { lowGpu } from './SceneBoundary'
// View 1: the campus world (PRD §8.7.5, W1–W9). Everything that moves reads live.msg every frame.
// The WORLD shows the truth (water spraying from an injected fault right away); COLOURS show what the
// system has DETECTED (a pipe turns red only when an alert is open for it).
import { Html, RoundedBox, useGLTF } from '@react-three/drei'
import { useFrame } from '@react-three/fiber'
import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { COLORS, QS, Y as Y_PIPE, alertMap, along, layout, pathLength, type Node, type Pipe, type V3 } from './layout'
import { live, pumpPlanText, useLive, type Building, type Network } from './live'
import { shared } from './daytime'
import { Solenoid, WaterTank } from './QualityScene'
import { Pour, Wires, bundle, sampleLook, ANA, SIG, V12, GND, P5, PG, type Wire } from './HwKit'
import type { QualityState } from './qualityTypes'

const val = (id?: string) => (id ? live.msg?.physical_readings?.[id] ?? live.msg?.readings[id] ?? 0 : 0) || 0
const alerts = () => alertMap(live.msg?.open_alerts ?? [])

/** The pipe's centre line with every corner replaced by a smooth bend, so the tube has no sharp vertex anywhere:
 *  a straight run, a quadratic arc that starts and ends tangent to both runs, then the next straight run. */
const ELBOW = 3.2
function curve(path: V3[], radius = ELBOW) {
  const P = path.map((p) => new THREE.Vector3(...p))
  const c = new THREE.CurvePath<THREE.Vector3>()
  let cur = P[0].clone()
  for (let i = 1; i < P.length - 1; i++) {
    const a = P[i - 1], b = P[i], d = P[i + 1]
    const r = Math.min(radius, a.distanceTo(b) * 0.45, b.distanceTo(d) * 0.45)
    const p1 = b.clone().add(a.clone().sub(b).normalize().multiplyScalar(r))
    const p2 = b.clone().add(d.clone().sub(b).normalize().multiplyScalar(r))
    if (cur.distanceTo(p1) > 1e-4) c.add(new THREE.LineCurve3(cur.clone(), p1))
    c.add(new THREE.QuadraticBezierCurve3(p1, b.clone(), p2))
    cur = p2
  }
  c.add(new THREE.LineCurve3(cur, P[P.length - 1].clone()))
  return c
}
/** True length of a 3D polyline (pathLength ignores height, which the riser pipes need). */
const length3 = (path: V3[]) => path.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - path[i][0], p[1] - path[i][1], p[2] - path[i][2]), 0)

// How far (0..1) the water has travelled along each pipe, and the level each building tank shows. Pipes start empty:
// the water front leaves the pump at the real flow velocity, fills the trunk, then each zone header, then each building
// branch, and a tank only starts filling once the water reaches its inlet. Shut valves or a stopped pump drain a pipe.
const FILL: Record<string, number> = {}           // where the head of the water has got to along each pipe (0..1)
const TAIL: Record<string, number> = {}           // where its tail is: when the supply stops the water that is left runs on, forward only
const SHOWN: Record<string, number> = {}
const TANK_ON = new Set<string>()
const loadedOff: { v: boolean | null } = { v: null }   // opened while the pump was off: the tanks already hold water, so show them as they are
let lastSim = 0

/** Starts the fill-up again when the simulation is reset (the clock jumps back). */
function Commissioning() {
  useFrame(() => {
    const t = live.msg ? Date.parse(live.msg.sim_time) : 0
    if (lastSim && t && t < lastSim - 60000) { for (const k in FILL) delete FILL[k]; for (const k in TAIL) delete TAIL[k]; for (const k in SHOWN) delete SHOWN[k]; TANK_ON.clear(); loadedOff.v = null }
    if (t) lastSim = t
  })
  return null
}

/** Which pipe feeds this one, and how far along that pipe it joins (0..1). The trunk has no parent: the pump feeds it. */
function feeder(pipe: Pipe, all: Pipe[]): { id: string; frac: number } | null {
  const [sx, , sz] = pipe.path[0]
  for (const q of all) {
    if (q.id === pipe.id || (q.path[0][0] === sx && q.path[0][2] === sz)) continue
    const total = pathLength(q.path)
    let run = 0
    for (let i = 1; i < q.path.length; i++) {
      const a = q.path[i - 1], b = q.path[i]
      const L = Math.hypot(b[0] - a[0], b[2] - a[2])
      const t = L ? Math.max(0, Math.min(1, ((sx - a[0]) * (b[0] - a[0]) + (sz - a[2]) * (b[2] - a[2])) / (L * L))) : 0
      if (Math.hypot(sx - (a[0] + t * (b[0] - a[0])), sz - (a[2] + t * (b[2] - a[2]))) < 0.6) return { id: q.id, frac: (run + t * L) / total }
      run += L
    }
  }
  return null
}

const RADIAL = () => (lowGpu ? 10 : 20)
const PIPE_DIAMETER = (id: string) => (id === 'T1' ? 0.1 : id.startsWith('Z') ? 0.08 : 0.05)   // metres: trunk DN100, zone headers DN80, building branches DN50 (assumed)
const VIS_SPEED = 10      // scene units advected per (m/s) of real water velocity, so slow pipes still read as moving

/** Transparent inspection pipes: a continuous water body whose texture is advected at the real
 * velocity (Q / A), with a laminar or turbulent look from the Reynolds number. Flow stops with the live meter/clock. */
function PipeRun({ pipe, all, feed, supports = true }: { pipe: Pipe; all: Pipe[]; feed?: { id: string; frac: number }; supports?: boolean }) {
  const parent = useMemo(() => feed ?? (pipe.id === 'T1' ? { id: 'T0', frac: 1 } : feeder(pipe, all)), [pipe, all, feed])
  const radius = pipe.id === 'T1' ? .52 : pipe.id.startsWith('Z') ? .43 : .33
  const len = length3(pipe.path)
  const segs = Math.min(700, Math.max(64, Math.round(len * 3)))        // enough rings that every bend is smooth
  const geometry = useMemo(() => {
    const c = curve(pipe.path)
    return {
      c,
      shell: new THREE.TubeGeometry(c, segs, radius, RADIAL(), false),
      water: new THREE.TubeGeometry(c, segs, radius * .82, RADIAL(), false),
    }
  }, [pipe, radius, segs])
  useEffect(() => () => { geometry.shell.dispose(); geometry.water.dispose() }, [geometry])
  const mat = useRef<THREE.MeshStandardMaterial>(null!)
  const uniforms = useMemo(() => ({ travel: { value: 0 }, fillAmt: { value: 0 }, edgeW: { value: 0.01 }, time: { value: 0 }, turb: { value: 0 }, pipeLength: { value: len }, flowOn: { value: 0 }, tint: { value: new THREE.Color('#1086c8') } }), [len])
  uniforms.edgeW.value = 1.6 / len
  const diameter = PIPE_DIAMETER(pipe.id)
  // flanged couplings and supports are placed along the smoothed centre line, only on the straight stretches
  const fittings = useMemo(() => {
    const joints: { position: V3; rotation: THREE.Quaternion }[] = []
    const pads: { position: V3; yaw: number }[] = []
    const up = new THREE.Vector3(0, 1, 0)
    const straight = (u: number) => geometry.c.getTangentAt(Math.max(0, u - .01)).dot(geometry.c.getTangentAt(Math.min(1, u + .01))) > .999
    const every = (step: number, fn: (u: number, p: THREE.Vector3, t: THREE.Vector3) => void) => {
      const n = Math.max(1, Math.round(len / step))
      for (let i = 0; i <= n; i++) {
        const u = i / n
        if (!straight(u)) continue
        fn(u, geometry.c.getPointAt(u), geometry.c.getTangentAt(u))
      }
    }
    every(9, (_u, p, t) => joints.push({ position: p.toArray() as V3, rotation: new THREE.Quaternion().setFromUnitVectors(up, t) }))
    if (supports) every(6, (_u, p, t) => { if (Math.abs(t.y) < .2 && p.y < 2) pads.push({ position: [p.x, 0, p.z], yaw: Math.atan2(t.x, t.z) }) })
    return { joints, pads }
  }, [geometry, len, supports])
  useFrame(({ clock }, dt) => {
    const st = alerts()[pipe.id]
    mat.current.color.set(st === 'alert' ? COLORS.alert : st === 'warn' ? COLORS.warn : '#285d7b')
    mat.current.emissive.set(st === 'alert' ? COLORS.alert : '#000')
    mat.current.emissiveIntensity = st === 'alert' ? .3 + .2 * Math.sin(clock.elapsedTime * 6) : 0
    const flowing = Math.abs(val(pipe.flow)) > .5 && !live.msg?.paused && (!pipe.valve || live.msg?.valves[pipe.valve] !== 'CLOSED')
    uniforms.flowOn.value = flowing ? 1 : 0
    // Fluid mechanics: bulk velocity U = Q / A, Reynolds number Re = U D / nu. Below Re 2300 the flow is laminar (smooth
    // parabolic profile, long streaks); above ~4000 it is turbulent (flat profile, eddies); in between it blends.
    const Q = Math.abs(val(pipe.flow)) / 60000                    // m^3/s from L/min
    const U = flowing ? Q / (Math.PI * diameter * diameter / 4) : 0   // m/s
    const Re = (U * diameter) / 1.0e-6                            // water, ~20 C
    uniforms.turb.value = Math.min(1, Math.max(0, (Re - 2300) / 1700))
    if (live.msg) {
      const open = !pipe.valve || live.msg.valves[pipe.valve] !== 'CLOSED'
      // water reaches the pipes only while the pump runs AND the source water has passed the quality check (V-Q open)
      const reached = !parent || (FILL[parent.id] ?? 0) >= parent.frac - 0.002     // the water has got as far as this pipe's junction
      // a burst lets the water out where the pipe breaks, so none goes on past that point: the water stops there, and the
      // stretches beyond it (and the pipes that branch off beyond it) are no longer supplied and run dry
      const cap = live.msg.faults.some((x) => x.type === 'burst' && x.target === pipe.id) ? 0.55 : 1
      const supplied = open && live.msg.pump !== 'OFF' && live.msg.quality?.valve !== 'CLOSED' && reached
      const front = (Math.max(18, U * VIS_SPEED * 5) * Math.min(dt, .4)) / len        // scene units per second, as a fraction of the pipe
      let f = FILL[pipe.id] ?? 0, tl = TAIL[pipe.id] ?? 0
      if (supplied) {
        tl = 0                                                  // fresh water enters at the pump end
        f = Math.min(cap, f + front)
      } else if (f > 0) {
        // Cut off: nothing flows back to the pump. What is in the pipe keeps moving forward and leaves at the far end,
        // the tail following the head, and a downstream pipe only starts emptying once the one before it has emptied past its junction.
        const upstreamGone = !parent || !reached || (TAIL[parent.id] ?? 0) >= parent.frac - 0.002 || (FILL[parent.id] ?? 0) <= 0.001
        f = Math.min(1, f + front)
        if (upstreamGone) tl = Math.min(1, tl + front)
        if (tl >= f - 0.001 && f >= 1) { f = 0; tl = 0 }
      }
      FILL[pipe.id] = f; TAIL[pipe.id] = tl
      uniforms.fillAmt.value = f
      // only the stretch between the tail and the head is drawn
      const a = Math.floor(tl * segs), b2 = Math.round(f * segs)
      geometry.water.setDrawRange(a * RADIAL() * 6, Math.max(0, b2 - a) * RADIAL() * 6)
    }
    uniforms.time.value += Math.min(dt, .1)
    if (flowing) uniforms.travel.value += Math.sign(val(pipe.flow)) * U * VIS_SPEED * Math.min(dt, .1)
  })
  return <group>
    <mesh geometry={geometry.water}>
      <shaderMaterial transparent depthWrite={false} uniforms={uniforms} vertexShader={`
        varying vec2 vUv; varying vec3 vNormal;
        void main() { vUv=uv; vNormal=normalize(normalMatrix*normal); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }
      `} fragmentShader={`
        uniform float travel; uniform float fillAmt; uniform float edgeW; uniform float time; uniform float turb; uniform float pipeLength; uniform float flowOn; uniform vec3 tint;
        varying vec2 vUv; varying vec3 vNormal;
        float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
          return mix(mix(h(i), h(i + vec2(1., 0.)), f.x), mix(h(i + vec2(0., 1.)), h(i + vec2(1., 1.)), f.x), f.y); }
        void main() {
          float nv = clamp(abs(vNormal.z), 0., 1.);            // 1 on the centre line, 0 at the wall
          float r = sqrt(1. - nv * nv);                          // radial position 0..1 seen from the camera
          // velocity profile across the bore: parabolic when laminar, flat 1/7-power law when turbulent
          float prof = mix(2. * (1. - r * r), 1.22 * pow(max(1. - r, .001), 1. / 7.), turb);
          float x = vUv.x * pipeLength - travel * prof;
          float lam = n(vec2(x * .5, vUv.y * 3.)) * .7 + n(vec2(x * 1.3, vUv.y * 7.)) * .3;
          vec2 q = vec2(x * 1.4 + 2. * n(vec2(x * .6, vUv.y * 5. + time)), vUv.y * 11. + time * 2.);
          float eddy = n(q) * .55 + n(q * 2.3 + 7.) * .3 + n(q * 4.7 + 3.) * .15;
          float body = smoothstep(.3, .8, mix(lam, eddy, turb));
          float wall = smoothstep(.6, 1., r);                    // slow, darker boundary layer
          float shimmer = n(vec2(vUv.x * pipeLength * .9 + time * .6, vUv.y * 6. - time * .4)) * n(vec2(vUv.x * pipeLength * .5 - time * .35, vUv.y * 9. + time * .5));
          vec3 col = tint * (.75 + .5 * nv) * (1. - .3 * wall) + vec3(.02, .1, .16) * shimmer   // still water: blue body with a slow surface shimmer
                   + vec3(.03, .12, .2) * body * flowOn * 2.;
          col += vec3(.03, .14, .22) * pow(.5 + .5 * sin(x * .5 + sin(x * .11) * 2.), 3.) * flowOn;   // slugs of water travelling along
          col += vec3(.1, .2, .3) * pow(1. - nv, 3.);      // rim light
          // aeration: as the water hurries on it entrains air, so bubbles and white water build up towards the outlet
          float splashy = flowOn * (.2 + .8 * turb) * smoothstep(.15, 1., vUv.x);
          float bub = smoothstep(.74, .86, n(vec2(x * 3.2, vUv.y * 15. + time * 3.)) * .7 + n(vec2(x * 7.1 + 3., vUv.y * 31. - time * 4.)) * .3);
          col += vec3(.75, .9, 1.) * bub * splashy * .9;
          col = mix(col, vec3(.6, .8, .95), smoothstep(fillAmt - edgeW, fillAmt, vUv.x) * .7);   // foamy leading edge of the water front
          gl_FragColor = vec4(col, .86);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `} />
    </mesh>
    <mesh geometry={geometry.shell} renderOrder={2}>
      <meshStandardMaterial ref={mat} color="#285d7b" transparent opacity={.32} roughness={.17} metalness={.25} depthWrite={false} />
    </mesh>
    {fittings.joints.map((j, i) => <group key={i} position={j.position} quaternion={j.rotation}>
      <mesh castShadow><cylinderGeometry args={[radius * 1.2, radius * 1.2, .2, 20, 1, true]} /><meshStandardMaterial color="#516d7c" metalness={.28} roughness={.28} side={THREE.DoubleSide} /></mesh>
      {[-.12, .12].map((y) => <mesh key={y} position={[0, y, 0]} rotation={[Math.PI / 2, 0, 0]}><torusGeometry args={[radius * 1.1, .035, 6, 20]} /><meshStandardMaterial color="#bfccd0" metalness={.28} roughness={.25} /></mesh>)}
      {/* bolt heads round the flange */}
      {Array.from({ length: 8 }, (_, k) => <mesh key={k} position={[Math.cos(k * Math.PI / 4) * radius * 1.32, 0, Math.sin(k * Math.PI / 4) * radius * 1.32]}><cylinderGeometry args={[.06, .06, .3, 6]} /><meshStandardMaterial color="#2f3b43" metalness={.28} roughness={.4} /></mesh>)}
    </group>)}
    {/* concrete pedestals with a steel strap hold the pipe off the ground */}
    {fittings.pads.map((q, i) => <group key={i} position={q.position} rotation={[0, q.yaw, 0]}>
      <mesh position={[0, .17, 0]} castShadow receiveShadow><boxGeometry args={[1.5, .34, 1.1]} /><meshStandardMaterial color="#a3acb0" roughness={.95} /></mesh>
      <mesh position={[0, .52, 0]}><boxGeometry args={[radius * 1.5, .3, .5]} /><meshStandardMaterial color="#6d7e87" metalness={.28} roughness={.4} /></mesh>
      <mesh position={[0, Y_PIPE, 0]} rotation={[Math.PI / 2, 0, Math.PI / 2]}><torusGeometry args={[radius * 1.03, .05, 6, 20]} /><meshStandardMaterial color="#3b4850" metalness={.28} roughness={.35} /></mesh>
    </group>)}
  </group>
}

const G = 9.81
/** Water leaving a leak or burst as continuous jets. Each jet is a real projectile path: leaves the hole at a speed set
 *  by the leak size (v0), then x = v0 cos(a) t, y = y0 + v0 sin(a) t - g t^2 / 2 until it hits the ground. The stream is
 *  one unbroken tube of water that breaks into drops towards the end (Rayleigh-Plateau), and a puddle spreads where it lands. */
function Spray({ at, strength }: { at: V3; strength: number }) {
  const v0 = 3 + Math.min(3.5, Math.sqrt(strength) * 0.5)            // m/s
  const jets = useMemo(() => {
    const n = lowGpu ? 3 : 6
    const out = Array.from({ length: n }, (_, i) => {
      const az = (i / n) * Math.PI * 2 + 0.4
      const el = (58 + (i % 3) * 9) * Math.PI / 180                   // launch angle above horizontal
      const speed = v0 * (0.85 + ((i * 0.37) % 1) * 0.3)
      const vh = speed * Math.cos(el), vy = speed * Math.sin(el)
      const T = (vy + Math.sqrt(vy * vy + 2 * G * Math.max(at[1], 0.1))) / G   // time until y = 0
      const pts = Array.from({ length: 28 }, (_, k) => {
        const t = (k / 27) * T
        return new THREE.Vector3(at[0] + Math.cos(az) * vh * t, Math.max(0.02, at[1] + vy * t - 0.5 * G * t * t), at[2] + Math.sin(az) * vh * t)
      })
      return { geo: new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 40, 0.035 + Math.min(0.07, strength / 700), 8), land: pts[pts.length - 1] }
    })
    return out
  }, [at, strength, v0])
  useEffect(() => () => jets.forEach((j) => j.geo.dispose()), [jets])
  const uniforms = useMemo(() => ({ time: { value: 0 } }), [])
  const puddle = useRef<THREE.Mesh>(null!)
  const born = useRef(performance.now())
  const centre = useMemo(() => jets.reduce((c, j) => c.add(j.land), new THREE.Vector3()).multiplyScalar(1 / jets.length), [jets])
  useFrame((_, dt) => {
    uniforms.time.value += dt
    const age = (performance.now() - born.current) / 1000
    const r = Math.min(3.2, 0.5 + 0.55 * Math.sqrt(age * Math.sqrt(strength) * 0.5))   // pool grows with the volume spilled
    puddle.current.scale.set(r, r, r)
  })
  return (
    <group>
      {jets.map((j, i) => (
        <mesh key={i} geometry={j.geo} renderOrder={3}>
          <shaderMaterial transparent depthWrite={false} uniforms={uniforms} vertexShader={`
            varying vec2 vUv; varying vec3 vNormal;
            void main() { vUv = uv; vNormal = normalize(normalMatrix * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }
          `} fragmentShader={`
            uniform float time; varying vec2 vUv; varying vec3 vNormal;
            float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
            float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
              return mix(mix(h(i), h(i + vec2(1., 0.)), f.x), mix(h(i + vec2(0., 1.)), h(i + vec2(1., 1.)), f.x), f.y); }
            void main() {
              float u = vUv.x;
              float streak = n(vec2(u * 16. - time * 7., vUv.y * 5.));
              float breakup = smoothstep(.5, .95, u);                       // the unbroken core fragments into drops downstream
              float drops = smoothstep(.38 + .2 * breakup, .62, n(vec2(u * 46. - time * 11., vUv.y * 4.)));
              float alpha = mix(.88, drops * .9, breakup) * (1. - .25 * u * u);
              float nv = abs(vNormal.z);
              vec3 col = mix(vec3(.45, .74, .92), vec3(.92, .98, 1.), streak * .6 + (1. - nv) * .5);
              gl_FragColor = vec4(col, alpha);
              #include <tonemapping_fragment>
              #include <colorspace_fragment>
            }
          `} />
        </mesh>
      ))}
      <mesh ref={puddle} position={[centre.x, 0.05, centre.z]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={2}>
        <circleGeometry args={[1, 40]} />
        <meshStandardMaterial color="#5fb4d6" transparent opacity={0.55} roughness={0.08} metalness={0.2} depthWrite={false} />
      </mesh>
    </group>
  )
}

function Faults({ pipes, buildings }: { pipes: Pipe[]; buildings: Building[] }) {
  const [list, setList] = useState<{ key: string; at: V3; strength: number }[]>([])
  const last = useRef('')
  const shown = useRef<Record<string, { at: V3; strength: number; until: number }>>({})
  useFrame(() => {
    const f = live.msg?.faults ?? []
    const valves = live.msg?.valves ?? {}
    const out: { key: string; at: V3; strength: number }[] = []
    for (const x of f) {
      if ((x.type === 'leak' || x.type === 'burst') && x.target) {
        const p = pipes.find((q) => q.id === x.target)
        const flowing = (p?.valve ? valves[p.valve] !== 'CLOSED' : true) && (x.target !== 'T1' || live.msg?.pump === 'ON')
        if (p && flowing && val(p.flow) > 0.5) out.push({ key: `${x.id}`, at: along(p.path, 0.55), strength: x.magnitude ?? 20 })
      }
      if (x.type === 'overflow' && x.target) {
        const b = buildings.find((q) => q.id === x.target)
        if (b && val('L' + b.id) >= 98 && val('B' + b.id) > 0.5) out.push({ key: `${x.id}`, at: [b.pos[0] + 2.2, roofY(b) + 2.2, b.pos[1]], strength: 15 })
      }
    }
    const now = performance.now()   // keep each spray ~3 s after it stops, so a burst isolated in one tick is still seen
    for (const o of out) shown.current[o.key] = { at: o.at, strength: o.strength, until: now + 3000 }
    for (const [key, v] of Object.entries(shown.current)) if (v.until < now) delete shown.current[key]
    const k = Object.keys(shown.current).join()
    if (k !== last.current) {
      last.current = k
      setList(Object.entries(shown.current).map(([key, v]) => ({ key, at: v.at, strength: v.strength })))
    }
  })
  return <>{list.map((s) => <Spray key={s.key} at={s.at} strength={s.strength} />)}</>
}

// Kenney City Kit Commercial (CC0, www.kenney.nl): one model per building, picked to suit what it is.
const MODEL: Record<string, string> = { '1': 'building-j', '2': 'building-l', '3': 'building-e', '4': 'building-k', '5': 'building-i', '6': 'building-h' }
const FOOT = 9                                   // building footprint on the campus, metres
const HEIGHT: Record<string, number> = { residential: 11, academic: 8, canteen: 5, workshop: 6.5 }
const roofH: Record<string, number> = {}         // measured from each model once loaded
const roofY = (b: Building) => roofH[b.id] ?? HEIGHT[b.type] ?? 7
Object.values(MODEL).forEach((m) => useGLTF.preload(`/models/kenney/${m}.glb`))

function useBuildingModel(id: string) {
  const { scene } = useGLTF(`/models/kenney/${MODEL[id]}.glb`)
  return useMemo(() => {
    const obj = scene.clone(true)
    obj.traverse((o) => {
      const m = o as THREE.Mesh
      if (!m.isMesh) return
      m.castShadow = true
      m.receiveShadow = true
    })
    const box = new THREE.Box3().setFromObject(obj)
    const size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3())
    const k = FOOT / Math.max(size.x, size.z)
    obj.scale.setScalar(k)
    obj.position.set(-c.x * k, -box.min.y * k, -c.z * k)
    roofH[id] = size.y * k
    return { obj, h: size.y * k }
  }, [scene, id])
}

/** Concentric topology gives the surface actual interior vertices for ripples. */
function tankSurface() {
  const segments = lowGpu ? 24 : 48, rings = lowGpu ? 5 : 12
  const vertices: number[] = [0, 0, 0], indices: number[] = []
  for (let ring = 1; ring <= rings; ring++) {
    for (let j = 0; j < segments; j++) {
      const angle = j / segments * Math.PI * 2
      vertices.push(Math.cos(angle) * 1.37 * ring / rings, 0, Math.sin(angle) * 1.37 * ring / rings)
    }
  }
  for (let j = 0; j < segments; j++) indices.push(0, 1 + (j + 1) % segments, 1 + j)
  for (let ring = 1; ring < rings; ring++) {
    for (let j = 0; j < segments; j++) {
      const a = 1 + (ring - 1) * segments + j, b = 1 + (ring - 1) * segments + (j + 1) % segments
      const c = a + segments, d = b + segments
      indices.push(a, b, c, b, d, c)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
  g.setIndex(indices); g.computeVertexNormals()
  return g
}

/** The steel tank on the roof: base plate, a frame of legs, rolled ribs, a rim, a ladder and an overflow pipe. */
function TankFittings({ h }: { h: number }) {
  const steel = { color: '#7c909c', metalness: .28, roughness: .35 }
  return (
    <group position={[2, h, 0]}>
      <mesh position={[0, .15, 0]} receiveShadow><cylinderGeometry args={[1.75, 1.8, .3, 36]} /><meshStandardMaterial color="#93A9B6" metalness={.3} roughness={.6} /></mesh>
      {[0, 1, 2, 3].map((i) => <mesh key={i} position={[Math.cos(i * Math.PI / 2 + .78) * 1.62, .18, Math.sin(i * Math.PI / 2 + .78) * 1.62]}><boxGeometry args={[.28, .36, .28]} /><meshStandardMaterial {...steel} /></mesh>)}
      {[.55, 1.4, 2.25].map((y) => <mesh key={y} position={[0, y + .3, 0]} rotation={[Math.PI / 2, 0, 0]}><torusGeometry args={[1.52, .045, 8, 48]} /><meshStandardMaterial {...steel} /></mesh>)}
      <mesh position={[0, 2.62, 0]} rotation={[Math.PI / 2, 0, 0]}><torusGeometry args={[1.5, .07, 10, 48]} /><meshStandardMaterial {...steel} /></mesh>
      {/* ladder up the +x side */}
      {[-.28, .28].map((z) => <mesh key={z} position={[1.66, 1.4, z]}><cylinderGeometry args={[.03, .03, 2.7, 6]} /><meshStandardMaterial {...steel} /></mesh>)}
      {Array.from({ length: 8 }, (_, i) => <mesh key={i} position={[1.66, .3 + i * .33, 0]} rotation={[Math.PI / 2, 0, 0]}><cylinderGeometry args={[.02, .02, .56, 5]} /><meshStandardMaterial {...steel} /></mesh>)}
      {/* overflow pipe: a short spout through the wall near the top */}
      <mesh position={[-1.7, 2.3, .8]} rotation={[0, 0, Math.PI / 2]}><cylinderGeometry args={[.09, .09, .5, 10]} /><meshStandardMaterial {...steel} /></mesh>
      <mesh position={[-1.95, 2.0, .8]}><cylinderGeometry args={[.09, .09, .6, 10]} /><meshStandardMaterial {...steel} /></mesh>
    </group>
  )
}

/** Air-handling boxes, a vent stack and a roof hatch, so the roof is more than a flat lid. */
function RoofKit({ h }: { h: number }) {
  const fan = useRef<THREE.Group>(null!)
  useFrame((_, dt) => { if (fan.current) fan.current.rotation.y += dt * 5 })
  return (
    <group position={[0, h, 0]}>
      {[[-2.6, 2], [-2.6, -.4]].map(([x, z], i) => (
        <group key={i} position={[x, .5, z]}>
          <RoundedBox args={[1.6, 1, 1.3]} radius={.08} castShadow><meshStandardMaterial color="#b9c4cb" metalness={.4} roughness={.5} /></RoundedBox>
          <mesh position={[0, .51, 0]}><cylinderGeometry args={[.46, .46, .06, 20]} /><meshStandardMaterial color="#2c353b" /></mesh>
          <group ref={i === 0 ? fan : undefined} position={[0, .56, 0]}>{[0, 1, 2].map((k) => <mesh key={k} rotation={[0, k * 2.09, 0]} position={[.18, 0, 0]}><boxGeometry args={[.34, .02, .1]} /><meshStandardMaterial color="#8a979f" /></mesh>)}</group>
          {[-.3, -.1, .1, .3].map((y) => <mesh key={y} position={[.81, y, 0]}><boxGeometry args={[.02, .05, 1]} /><meshStandardMaterial color="#8f9ba2" /></mesh>)}
        </group>
      ))}
      <mesh position={[-1.4, .9, -2.6]} castShadow><cylinderGeometry args={[.16, .16, 1.8, 12]} /><meshStandardMaterial color="#9fb0ba" metalness={.5} roughness={.4} /></mesh>
      <mesh position={[-1.4, 1.85, -2.6]}><coneGeometry args={[.3, .22, 12]} /><meshStandardMaterial color="#6f8390" metalness={.5} roughness={.4} /></mesh>
      <mesh position={[1.2, .12, -3]}><boxGeometry args={[1.1, .24, 1.1]} /><meshStandardMaterial color="#8a979f" /></mesh>
    </group>
  )
}

/** Where the water finally goes: a riser climbs the wall from the branch pipe, bends over the roof and pours into the tank.
 *  The pipe uses the same smooth bends and flowing water as the rest of the network; the pour, splash and ripples start only
 *  once the water front has reached the spout. */
function TankInlet({ b, h, sgn }: { b: Building; h: number; sgn: number }) {
  const outletY = h + 3.05
  const riser = useMemo<Pipe>(() => ({
    id: b.pipe + '~R', flow: 'B' + b.id, valve: b.valve,
    path: [[0, Y_PIPE, -sgn * 4], [0, h + 3.5, -sgn * 4], [2, h + 3.5, -sgn * 4], [2, h + 3.5, 0], [2, outletY, 0]],
  }), [b, h, sgn, outletY])
  const feed = useMemo(() => ({ id: b.pipe, frac: 1 }), [b.pipe])
  const N = lowGpu ? 14 : 40
  const pts = useRef<THREE.Points>(null!)
  const stream = useRef<THREE.Mesh>(null!)
  const rings = useRef<(THREE.Mesh | null)[]>([])
  const st = useMemo(() => ({ pos: new Float32Array(N * 3), vel: new Float32Array(N * 3), alive: new Uint8Array(N), ring: [0, .5] }), [N])
  useFrame((_, dt) => {
    const d = Math.min(dt, .05)
    // pours while there is water in the riser: also after the supply stops, until what is left has run into the tank
    const flowing = (FILL[riser.id] ?? 0) - (TAIL[riser.id] ?? 0) > .04 && !live.msg?.paused
    const lvl = SHOWN[b.id] ?? 0
    const sy = h + .3 + 2.2 * lvl
    const power = THREE.MathUtils.clamp(val('B' + b.id) / 60, .25, 1)
    // the falling stream, from the spout down to the water (or the tank floor when it is empty)
    stream.current.visible = flowing
    if (flowing) {
      const hh = Math.max(.05, outletY - .05 - sy)
      stream.current.scale.set(.6 + .5 * power, hh, .6 + .5 * power)
      stream.current.position.set(2, sy + hh / 2, 0)
    }
    // splash droplets thrown up where the stream lands, falling back under gravity
    for (let i = 0; i < N; i++) {
      if (st.alive[i]) {
        st.vel[i * 3 + 1] -= 9.8 * d
        st.pos[i * 3] += st.vel[i * 3] * d; st.pos[i * 3 + 1] += st.vel[i * 3 + 1] * d; st.pos[i * 3 + 2] += st.vel[i * 3 + 2] * d
        if (st.pos[i * 3 + 1] < sy) st.alive[i] = 0
      } else if (flowing && Math.random() < .35) {
        const a = Math.random() * Math.PI * 2, sp = (.5 + Math.random() * 1.1) * (.7 + .6 * power)
        st.alive[i] = 1
        st.pos[i * 3] = 2 + Math.cos(a) * .1; st.pos[i * 3 + 1] = sy; st.pos[i * 3 + 2] = Math.sin(a) * .1
        st.vel[i * 3] = Math.cos(a) * sp; st.vel[i * 3 + 1] = (2 + Math.random() * 2.4) * (.7 + .5 * power); st.vel[i * 3 + 2] = Math.sin(a) * sp
      } else st.pos[i * 3 + 1] = -50
    }
    const g = pts.current.geometry as THREE.BufferGeometry
    ;(g.attributes.position as THREE.BufferAttribute).needsUpdate = true
    // ripples spreading from the point of impact
    rings.current.forEach((m, i) => {
      if (!m) return
      m.visible = flowing
      if (!flowing) return
      st.ring[i] = (st.ring[i] + d * .9 * (.6 + power)) % 1
      const r = .15 + st.ring[i] * 1.15
      m.scale.set(r, r, r)
      m.position.set(2, sy + .02, 0)
      ;(m.material as THREE.MeshBasicMaterial).opacity = (1 - st.ring[i]) * .6
    })
  })
  return (
    <group>
      <PipeRun pipe={riser} all={[]} feed={feed} supports={false} />
      <mesh position={[0, Y_PIPE, -sgn * 4]} castShadow><sphereGeometry args={[.44, 20, 14]} /><meshStandardMaterial color="#516d7c" metalness={.28} roughness={.3} /></mesh>
      {/* a spout where the riser ends, and posts that carry the run across the roof */}
      <mesh position={[2, outletY + .02, 0]}><cylinderGeometry args={[.42, .38, .16, 20]} /><meshStandardMaterial color="#516d7c" metalness={.28} roughness={.3} /></mesh>
      {[[2, -sgn * 2], [0, -sgn * 4]].map(([x, z], i) => (
        <mesh key={i} position={[x, h + (i ? 1.5 : 1.7), z]}><cylinderGeometry args={[.07, .07, i ? 3 : 3.4, 8]} /><meshStandardMaterial color="#5f717b" metalness={.28} roughness={.4} /></mesh>
      ))}
      <mesh ref={stream} renderOrder={4}>
        <cylinderGeometry args={[.11, .09, 1, 10, 1, true]} />
        <meshStandardMaterial color="#cdeefa" transparent opacity={.72} roughness={.05} emissive="#4fa6c4" emissiveIntensity={.25} depthWrite={false} />
      </mesh>
      <points ref={pts} frustumCulled={false} renderOrder={5}>
        <bufferGeometry><bufferAttribute attach="attributes-position" args={[st.pos, 3]} /></bufferGeometry>
        <pointsMaterial color="#e6f8ff" size={.13} sizeAttenuation transparent opacity={.9} depthWrite={false} />
      </points>
      {[0, 1].map((i) => (
        <mesh key={i} ref={(m) => { rings.current[i] = m }} rotation={[-Math.PI / 2, 0, 0]} renderOrder={4}>
          <ringGeometry args={[.9, 1, 40]} /><meshBasicMaterial color="#e6f8ff" transparent depthWrite={false} />
        </mesh>
      ))}
    </group>
  )
}

function BuildingBlock({ b }: { b: Building }) {
  const { obj, h } = useBuildingModel(b.id)
  const surfaceGeometry = useMemo(tankSurface, [])
  useEffect(() => () => surfaceGeometry.dispose(), [surfaceGeometry])
  const water = useRef<THREE.Mesh>(null!)
  const waterMat = useRef<THREE.MeshStandardMaterial>(null!)
  const surf = useRef<THREE.Mesh>(null!)
  const surfMat = useRef<THREE.MeshStandardMaterial>(null!)
  const waterTime = useRef(0)
  const base = useRef<Float32Array | null>(null)
  const pad = useRef<THREE.MeshStandardMaterial>(null!)
  const label = useRef<HTMLDivElement>(null!)
  const tag = useRef({ inn: 0, use: 0, state: 'idle' as 'fill' | 'drain' | 'full' | 'idle' | 'wait', hold: 0, html: '' })
  const [x, z] = b.pos
  const sgn = z < 0 ? -1 : 1
  useFrame(({ clock }, dt) => {
    const actual = THREE.MathUtils.clamp(val('L' + b.id) / 100, 0, 1)
    if (loadedOff.v === null && live.msg) loadedOff.v = live.msg.pump === 'OFF'
    if (loadedOff.v || (FILL[b.pipe + '~R'] ?? 0) >= 0.98) TANK_ON.add(b.id)             // water has reached the inlet: the tank can start filling
    const target = TANK_ON.has(b.id) ? actual : 0
    const from = SHOWN[b.id] ?? (TANK_ON.has(b.id) ? actual : 0)
    const step = target - from
    const lvl = SHOWN[b.id] = from + Math.sign(step) * Math.min(Math.abs(step), (step > 0 ? .12 : .5) * Math.min(dt, .4))
    if (!live.msg?.paused) waterTime.current += Math.min(dt, .1)
    const surfaceY = h + .3 + 2.2 * lvl
    water.current.visible = surf.current.visible = lvl > 0.002
    surf.current.position.y = surfaceY
    water.current.scale.y = lvl
    water.current.position.y = h + 0.3 + (2.2 * lvl) / 2
    const a = alerts()
    const st = a[b.id] ?? a['S' + b.id]
    // Keep water blue: alarm status belongs to the building ring, not the liquid.
    waterMat.current.color.set('#258fab')
    // status ring around the building: hidden when normal, amber/red (pulsing) when the brain flags it
    pad.current.opacity = st ? 0.55 + 0.35 * Math.sin(clock.elapsedTime * 5) : 0
    pad.current.color.set(st === 'alert' ? COLORS.alert : COLORS.warn)
    // gentle swell on the water surface (straight wave fronts, no concentric rings)
    const g = surf.current?.geometry as THREE.BufferGeometry | undefined
    if (g && !base.current) base.current = (g.attributes.position.array as Float32Array).slice()
    if (g && base.current) {
      const baseArr = base.current
      const pos = g.attributes.position as THREE.BufferAttribute
      const t = waterTime.current
      for (let i = 0; i < pos.count; i++) {
        const bx = baseArr[i * 3], bz = baseArr[i * 3 + 2]
        const r = Math.hypot(bx, bz)
        // Flat at the wall, tiny ripples inside; never above 100% or below 0%.
        const amplitude = Math.min(.025, 2.2 * lvl * .2, 2.2 * (1 - lvl) * .2)
        const edge = Math.max(0, 1 - (r / 1.37) ** 2)
        pos.setY(i, (Math.sin(bx * 2.6 + bz * 1.7 - t * 1.4) + .6 * Math.sin(bx * 1.3 - bz * 2.9 + t)) * amplitude * edge)
      }
      pos.needsUpdate = true
      g.computeVertexNormals()
    }
    // Steady label: the level shown is the one drawn in the tank; flows are smoothed over ~2 s and the state only changes
    // after it has held for a moment, so the text reads "filling", "draining" or "full" instead of flickering numbers.
    const k = 1 - Math.exp(-Math.min(dt, .1) / 2)
    const sm = tag.current
    sm.inn += (val('B' + b.id) - sm.inn) * k
    sm.use += (val('C' + b.id) - sm.use) * k
    const want = !TANK_ON.has(b.id) ? 'wait' : lvl < actual - .02 || sm.inn > 1 ? 'fill' : sm.use > .5 ? 'drain' : lvl > .94 ? 'full' : 'idle'
    if (want !== sm.state) { sm.hold += dt; if (sm.hold > 1.2) { sm.state = want; sm.hold = 0 } } else sm.hold = 0
    const pct = Math.round(lvl * 100)
    const word = { fill: '▲ Filling', drain: '▼ Draining', full: '● Full', idle: '● Steady', wait: '○ Waiting for water' }[sm.state]
    const html = `<b>${b.name}</b><div class="tk"><i style="width:${pct}%"></i></div><span>${pct}% <u class="${sm.state}">${word}</u></span>`
    if (label.current && html !== sm.html) { label.current.innerHTML = html; sm.html = html }
  })
  return (
    <group position={[x, 0, z]}>
      {/* models face +z; turn zone B's round so every front door faces the pipes */}
      <primitive object={obj} rotation={[0, z < 0 ? 0 : Math.PI, 0]} />
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.04, 0]}>
        <ringGeometry args={[FOOT * 0.62, FOOT * 0.75, 48]} />
        <meshStandardMaterial ref={pad} color={COLORS.alert} transparent opacity={0} />
      </mesh>
      {/* rooftop tank: glass shell + water column at the live level */}
      <mesh position={[2, h + 1.4, 0]} castShadow>
        <cylinderGeometry args={[1.5, 1.5, 2.4, 32, 1, true]} />
        <meshStandardMaterial color="#A9C4D2" transparent opacity={0.17} roughness={.12} depthWrite={false} side={THREE.DoubleSide} />
      </mesh>
      <mesh ref={water} position={[2, h + 1.4, 0]}>
        <cylinderGeometry args={[1.38, 1.38, 2.2, 32]} />
        <meshStandardMaterial ref={waterMat} color={COLORS.water} transparent opacity={0.62}
          roughness={0.12} metalness={0.06} depthWrite={false} />
      </mesh>
      {/* the moving surface, sitting on top of the column */}
      <mesh ref={surf} position={[2, h + 1.4, 0]}>
        <primitive object={surfaceGeometry} attach="geometry" />
        <meshStandardMaterial ref={surfMat} color="#72cbd9" emissive="#24879e" emissiveIntensity={0.12}
          transparent opacity={0.7} roughness={0.05} metalness={0.1} toneMapped={false} />
      </mesh>
      <TankFittings h={h} />
      <TankInlet b={b} h={h} sgn={sgn} />
      <RoofKit h={h} />
      <Html position={[0, h + 4.2, 0]} center distanceFactor={60} zIndexRange={[10, 0]}>
        <div ref={label} className="tag" />
      </Html>
    </group>
  )
}

function Valve({ id, pos }: { id: string; pos: V3 }) {
  const wheel = useRef<THREE.Group>(null!)
  const mat = useRef<THREE.MeshStandardMaterial>(null!)
  const lamp = useRef<THREE.MeshStandardMaterial>(null!)
  const target = useRef(0)
  useFrame((_, dt) => {
    const closed = live.msg?.valves[id] === 'CLOSED'
    target.current = closed ? Math.PI / 2 : 0
    wheel.current.rotation.y += (target.current - wheel.current.rotation.y) * Math.min(1, dt * 4)
    mat.current.color.set(closed ? COLORS.alert : COLORS.ok)
    lamp.current.color.set(closed ? COLORS.alert : COLORS.ok); lamp.current.emissive.set(closed ? COLORS.alert : COLORS.ok)
  })
  const brass = { color: '#b08d57', metalness: .28, roughness: .3 }
  const steel = { color: '#5d6e78', metalness: .28, roughness: .3 }
  return (
    <group position={pos}>
      {/* a gate valve in line with the pipe: flanged body, bonnet, rising stem, yoke and hand wheel */}
      <mesh rotation={[Math.PI / 2, 0, 0]} castShadow><cylinderGeometry args={[.62, .62, 1.3, 24]} /><meshStandardMaterial {...brass} /></mesh>
      <mesh position={[0, .45, 0]} castShadow><sphereGeometry args={[.7, 24, 16, 0, Math.PI * 2, 0, Math.PI / 2]} /><meshStandardMaterial {...brass} /></mesh>
      {[-.7, .7].map((z) => <mesh key={z} position={[0, 0, z]} rotation={[Math.PI / 2, 0, 0]}><cylinderGeometry args={[.82, .82, .14, 24]} /><meshStandardMaterial {...steel} /></mesh>)}
      {[-.7, .7].map((z) => Array.from({ length: 6 }, (_, k) => <mesh key={`${z}${k}`} position={[Math.cos(k * 1.047) * .7, Math.sin(k * 1.047) * .7, z]} rotation={[Math.PI / 2, 0, 0]}><cylinderGeometry args={[.05, .05, .24, 6]} /><meshStandardMaterial color="#2f3b43" metalness={.28} roughness={.4} /></mesh>))}
      <mesh position={[0, 1.15, 0]}><cylinderGeometry args={[.32, .4, .55, 16]} /><meshStandardMaterial {...steel} /></mesh>
      <mesh position={[0, 1.7, 0]}><cylinderGeometry args={[.07, .07, .9, 8]} /><meshStandardMaterial color="#c9d2d7" metalness={.28} roughness={.25} /></mesh>
      {[-.3, .3].map((x) => <mesh key={x} position={[x, 1.45, 0]}><boxGeometry args={[.07, .9, .07]} /><meshStandardMaterial {...steel} /></mesh>)}
      <mesh position={[0, 1.92, 0]}><boxGeometry args={[.7, .07, .07]} /><meshStandardMaterial {...steel} /></mesh>
      <group ref={wheel} position={[0, 2.12, 0]}>
        <mesh rotation={[Math.PI / 2, 0, 0]}><torusGeometry args={[.55, .07, 10, 32]} /><meshStandardMaterial ref={mat} color={COLORS.ok} roughness={.5} /></mesh>
        {[0, 1, 2].map((k) => <mesh key={k} rotation={[0, k * Math.PI / 3, 0]}><boxGeometry args={[1.08, .06, .06]} /><meshStandardMaterial color="#444" metalness={.28} roughness={.4} /></mesh>)}
        <mesh><cylinderGeometry args={[.1, .1, .12, 12]} /><meshStandardMaterial color="#444" metalness={.28} /></mesh>
      </group>
      <mesh position={[.55, 1.1, 0]}><sphereGeometry args={[.09, 12, 8]} /><meshStandardMaterial ref={lamp} color={COLORS.ok} emissive={COLORS.ok} emissiveIntensity={1.2} toneMapped={false} /></mesh>
      <Html position={[0, 3.1, 0]} center distanceFactor={60} zIndexRange={[10, 0]}><div className="mini">{id}</div></Html>
    </group>
  )
}

function Pump({ at }: { at: V3 }) {
  const rotor = useRef<THREE.Group>(null!)
  const lamp = useRef<THREE.MeshStandardMaterial>(null!)
  const planTag = useRef<HTMLSpanElement>(null!)
  useFrame((_, dt) => {
    const on = live.msg?.pump === 'ON'
    if (planTag.current) { const txt = pumpPlanText(live.msg); if (planTag.current.textContent !== txt) planTag.current.textContent = txt }
    if (on) rotor.current.rotation.x += dt * 14
    lamp.current.color.set(on ? COLORS.ok : COLORS.alert); lamp.current.emissive.set(on ? COLORS.ok : COLORS.alert)
  })
  const steel = { color: '#6c7f8b', metalness: .28, roughness: .35 }
  const blue = { color: '#2f6fb0', metalness: .5, roughness: .4 }
  return (
    <group position={at}>
      {/* base plate on a concrete pad */}
      <mesh position={[0, .12, 0]} receiveShadow castShadow><boxGeometry args={[9.5, .24, 5.4]} /><meshStandardMaterial color="#a3acb0" roughness={.95} /></mesh>
      <mesh position={[.2, .38, 0]} castShadow><boxGeometry args={[8, .28, 3.4]} /><meshStandardMaterial {...steel} /></mesh>
      {/* motor: a finned drum with an end cap and a terminal box */}
      <mesh position={[-2.2, 1.65, 0]} rotation={[0, 0, Math.PI / 2]} castShadow><cylinderGeometry args={[1.25, 1.25, 3.2, 32]} /><meshStandardMaterial {...blue} /></mesh>
      {Array.from({ length: 9 }, (_, i) => <mesh key={i} position={[-3.5 + i * .34, 1.65, 0]} rotation={[0, 0, Math.PI / 2]}><cylinderGeometry args={[1.32, 1.32, .08, 32]} /><meshStandardMaterial {...blue} /></mesh>)}
      <mesh position={[-4, 1.65, 0]} rotation={[0, 0, Math.PI / 2]}><cylinderGeometry args={[1.0, 1.1, .5, 24]} /><meshStandardMaterial color="#1d4f86" metalness={.5} roughness={.5} /></mesh>
      <RoundedBox args={[1.2, .7, 1]} radius={.08} position={[-2.2, 3.05, 0]}><meshStandardMaterial {...steel} /></RoundedBox>
      <mesh position={[-2.2, 3.45, .2]}><sphereGeometry args={[.1, 10, 8]} /><meshStandardMaterial ref={lamp} color={COLORS.ok} emissive={COLORS.ok} emissiveIntensity={1.4} toneMapped={false} /></mesh>
      {/* coupling guard with the turning shaft inside */}
      <mesh position={[0, 1.65, 0]} rotation={[0, 0, Math.PI / 2]}><cylinderGeometry args={[.85, .85, 1.2, 24, 1, true]} /><meshStandardMaterial color="#F0B53A" transparent opacity={.5} side={THREE.DoubleSide} /></mesh>
      <group ref={rotor} position={[0, 1.65, 0]}>
        <mesh rotation={[0, 0, Math.PI / 2]}><cylinderGeometry args={[.28, .28, 1.3, 12]} /><meshStandardMaterial color="#d7dde0" metalness={.28} roughness={.2} /></mesh>
        <mesh><boxGeometry args={[.5, 1.4, .16]} /><meshStandardMaterial color="#c4472f" /></mesh>
      </group>
      {/* volute casing, the intake and the discharge into the trunk main */}
      <mesh position={[1.9, 1.65, 0]} rotation={[0, 0, Math.PI / 2]} castShadow><cylinderGeometry args={[1.4, 1.4, 1.5, 32]} /><meshStandardMaterial color="#8ca3b1" metalness={.28} roughness={.35} /></mesh>
      <mesh position={[1.9, 1.65, 0]} rotation={[0, 0, Math.PI / 2]}><torusGeometry args={[1.4, .1, 10, 32]} /><meshStandardMaterial {...steel} /></mesh>
      <mesh position={[3.1, 1.2, 0]} rotation={[0, 0, Math.PI / 2]}><cylinderGeometry args={[.6, .6, 1.5, 20]} /><meshStandardMaterial color="#8ca3b1" metalness={.28} roughness={.35} /></mesh>
      <mesh position={[3.7, Y_PIPE, 0]} rotation={[0, 0, Math.PI / 2]}><cylinderGeometry args={[.7, .7, .16, 20]} /><meshStandardMaterial {...steel} /></mesh>
      <mesh position={[1.9, 3.2, 0]}><cylinderGeometry args={[.55, .55, 1, 20]} /><meshStandardMaterial color="#8ca3b1" metalness={.28} roughness={.35} /></mesh>
      <mesh position={[1.9, 3.8, 0]}><cylinderGeometry args={[.1, .1, .5, 10]} /><meshStandardMaterial color="#c9d2d7" /></mesh>
      {/* pressure gauge */}
      <group position={[1.9, 4.3, 0]} rotation={[0, Math.PI / 2, 0]}>
        <mesh rotation={[Math.PI / 2, 0, 0]}><cylinderGeometry args={[.38, .38, .18, 24]} /><meshStandardMaterial color="#e8eef1" metalness={.3} roughness={.4} /></mesh>
        <mesh position={[0, 0, .1]}><boxGeometry args={[.04, .28, .02]} /><meshStandardMaterial color="#c4472f" /></mesh>
      </group>
      <Html position={[0, 5.6, 0]} center distanceFactor={60} zIndexRange={[10, 0]}><div className="tag"><b>Pump P1</b><span ref={planTag}>Municipal supply</span></div></Html>
    </group>
  )
}

/** Sensor box on a pipe: the IoT node. Click to open View 2 (hardware). */
function SensorBox({ node, onOpen }: { node: Node; onOpen: (n: Node) => void }) {
  const [hover, setHover] = useState(false)
  const led = useRef<THREE.MeshStandardMaterial>(null!)
  const seen = useRef(0)
  useFrame((_, dt) => {
    if (live.tick !== seen.current) { seen.current = live.tick; led.current.emissiveIntensity = 3 }
    led.current.emissiveIntensity = Math.max(0.2, led.current.emissiveIntensity - dt * 8)
  })
  return (
    <group position={[node.pos[0], node.pos[1] + 0.9, node.pos[2]]}
      onClick={(e) => { e.stopPropagation(); onOpen(node) }}
      onPointerOver={(e) => { e.stopPropagation(); setHover(true); document.body.style.cursor = 'pointer' }}
      onPointerOut={() => { setHover(false); document.body.style.cursor = '' }}>
      <RoundedBox args={[1.3, 1.1, 0.8]} radius={0.12} castShadow>
        <meshStandardMaterial color={hover ? '#ffffff' : '#c9ced4'} emissive={hover ? '#D3271D' : '#000'} emissiveIntensity={hover ? 0.3 : 0} metalness={.2} roughness={.45} />
      </RoundedBox>
      {/* mounting post, a little solar panel and an antenna: it reads as a field device */}
      <mesh position={[0, -.9, 0]}><cylinderGeometry args={[.09, .11, 1.3, 10]} /><meshStandardMaterial color="#6d7e87" metalness={.28} roughness={.4} /></mesh>
      <mesh position={[0, -1.5, 0]}><cylinderGeometry args={[.36, .42, .16, 14]} /><meshStandardMaterial color="#9aa3a8" roughness={.9} /></mesh>
      <mesh position={[-.1, .78, 0]} rotation={[0, 0, -.45]}><boxGeometry args={[1.1, .05, .7]} /><meshStandardMaterial color="#1c2f4a" metalness={.28} roughness={.25} /></mesh>
      <mesh position={[0.45, 0.9, 0]}><cylinderGeometry args={[0.04, 0.04, 0.8, 8]} /><meshStandardMaterial color="#333" /></mesh>
      <mesh position={[0.45, 1.32, 0]}><sphereGeometry args={[.07, 10, 8]} /><meshStandardMaterial color="#333" /></mesh>
      <mesh position={[0, -.3, .38]} rotation={[Math.PI / 2, 0, 0]}><cylinderGeometry args={[.09, .09, .22, 10]} /><meshStandardMaterial color="#222" /></mesh>
      <mesh position={[-0.35, 0.2, 0.41]}><sphereGeometry args={[0.09, 12, 8]} /><meshStandardMaterial ref={led} color="#D3271D" emissive="#FF6B5A" toneMapped={false} /></mesh>
      {/* always mounted, shown on hover: mounting/unmounting drei Html on every hover makes React warn */}
      <Html position={[0, 1.8, 0]} center distanceFactor={40} zIndexRange={[10, 0]}>
        <div className={`tag ${hover ? '' : 'hidden'}`}><b>{node.label}</b><span>{val(node.flow).toFixed(1)} L/min · {val(node.pressure).toFixed(2)} bar</span><em>click to open the hardware</em></div>
      </Html>
    </group>
  )
}

/** The water-quality station on the trunk line: the pump's water is poured into a sampling glass where the TDS, turbidity and
 *  temperature probes test it, and only if it passes does the V-Q valve let it on through T1 to the campus. If it fails the valve
 *  shuts, T1 runs dry and the community is sent a message. Click it to open the lab. */
function QualityStation({ onOpen }: { onOpen?: () => void }) {
  const m = useLive(500)
  const q = m?.quality as QualityState | undefined
  const [hover, setHover] = useState(false)
  const led = useRef<THREE.MeshStandardMaterial>(null!)
  const look = sampleLook(q)
  const closed = q?.valve === 'CLOSED'
  useFrame(() => { if (led.current) { led.current.color.set(closed ? COLORS.alert : COLORS.ok); led.current.emissive.set(closed ? COLORS.alert : COLORS.ok) } })
  const S = QS.scale
  const spoutLocal: V3 = [0, 2.75, -0.85]
  const cx = QS.x, cz = QS.z
  const wires = useMemo<Wire[]>(() => {
    const w = (r: number, ws: Wire[]) => ws.map((x) => ({ ...x, r }))
    return [
      ...w(0.07, bundle('qs-probes', [[cx - 0.6, cz - 6.3], [cx - 0.6, cz - 2.3]], 1.4, 0.7, 1, [{ k: 'tds', label: 'TDS · GPIO34', color: ANA }, { k: 'ntu', label: 'turbidity · GPIO35', color: ANA }, { k: 'temp', label: 'DS18B20 · GPIO4', color: SIG }, P5, PG], ['qs'])),
      ...w(0.07, bundle('qs-valve', [[cx + 2.6, cz - 6.3], [cx + 2.6, cz - 5.2], [QS.valveX + 0.4, cz - 5.2], [QS.valveX + 0.4, cz - 1.2]], 1.4, 1.6, 2, [{ k: 'relay', label: 'GPIO25 → relay → V-Q valve', color: V12 }, { k: 'gnd', color: GND }], ['qs'])),
    ]
  }, [cx, cz])
  return (
    <group onClick={(e) => { e.stopPropagation(); onOpen?.() }} onPointerOver={(e) => { e.stopPropagation(); setHover(true); document.body.style.cursor = 'pointer' }}
      onPointerOut={() => { setHover(false); document.body.style.cursor = '' }}>
      {/* concrete plinth */}
      <mesh position={[cx - 1, 0.12, cz - 2.2]} receiveShadow castShadow><boxGeometry args={[15, 0.24, 11.5]} /><meshStandardMaterial color="#aeb7bb" roughness={0.95} /></mesh>
      <mesh position={[cx - 1, 0.26, cz + 3.55]}><boxGeometry args={[15, 0.06, 0.25]} /><meshStandardMaterial color="#d6a826" /></mesh>
      {/* sampling glass with its probes */}
      {q && <group position={[cx, 0.24, cz]} scale={S}><WaterTank q={q} running /><Pour at={spoutLocal} surfaceY={1.72} color={() => look.water} foam={() => look.foam}
        on={() => (FILL.T0 ?? 0) - (TAIL.T0 ?? 0) > 0.04 && !live.msg?.paused} /></group>}
      {/* V-Q valve in the line leaving the glass */}
      <group position={[QS.valveX, Y_PIPE - 0.4, cz]} scale={1.1}><Solenoid closed={closed} running /></group>
      {/* controller cabinet with the ESP32 */}
      <mesh position={[cx - 0.6, 1.1, cz - 7.2]} castShadow><boxGeometry args={[3.4, 2.2, 1.6]} /><meshStandardMaterial color="#d3d9dc" roughness={0.6} /></mesh>
      <mesh position={[cx - 0.6, 2.28, cz - 7.2]}><boxGeometry args={[3.6, 0.12, 1.8]} /><meshStandardMaterial color="#8d999f" /></mesh>
      <mesh position={[cx + 0.6, 1.5, cz - 6.38]}><sphereGeometry args={[0.14, 12, 10]} /><meshStandardMaterial ref={led} color={COLORS.ok} emissive={COLORS.ok} emissiveIntensity={1.6} toneMapped={false} /></mesh>
      <mesh position={[cx - 1.8, 3.3, cz - 7.2]}><cylinderGeometry args={[0.05, 0.05, 2.2, 6]} /><meshStandardMaterial color="#444" /></mesh>
      <Wires wires={wires} sel={hover ? 'qs' : null} />
      <Html position={[cx - 0.6, 6.9, cz - 3.6]} center distanceFactor={60} zIndexRange={[10, 0]}>
        <div className="tag qs-tag"><b>Water quality check</b>
          <span>{q ? `${q.reading.tds_ppm} ppm · ${q.reading.turbidity_ntu ?? '—'} NTU · ${look.name.toLowerCase()}` : '…'}</span>
          <em>{closed ? 'Not good: supply stopped, community told' : 'Good: supply goes on to the campus'}</em></div>
      </Html>
    </group>
  )
}

/** Trees and lawns so the campus reads as a place, kept clear of pipes and buildings. */
function Scenery() {
  const trees = useMemo(() => {
    const out: V3[] = []
    let seed = 7
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    for (let x = -46; x <= 62; x += 7) for (const z of [-44, -38, 38, 44]) out.push([x + rnd() * 3, 0, z + rnd() * 3])
    for (const z of [-26, -20, 20, 26]) for (const x of [-48, -41]) out.push([x + rnd() * 2, 0, z + rnd() * 2])
    for (const x of [10, 30, 52]) for (const z of [-27, 27]) out.push([x + rnd() * 2, 0, z + rnd() * 2])
    return out.map((p) => ({ p, s: 0.8 + rnd() * 0.6 }))
  }, [])
  const trunk = useRef<THREE.InstancedMesh>(null!)
  const crown = useRef<THREE.InstancedMesh>(null!)
  const crown2 = useRef<THREE.InstancedMesh>(null!)
  const crown3 = useRef<THREE.InstancedMesh>(null!)
  useEffect(() => {
    const m = new THREE.Matrix4()
    trees.forEach(({ p, s }, i) => {
      crown2.current.setMatrixAt(i, m.compose(new THREE.Vector3(p[0] + .9 * s, 2.6 * s, p[2] + .5 * s), new THREE.Quaternion(), new THREE.Vector3(.7 * s, .7 * s, .7 * s)))
      crown3.current.setMatrixAt(i, m.compose(new THREE.Vector3(p[0] - .7 * s, 3.9 * s, p[2] - .6 * s), new THREE.Quaternion(), new THREE.Vector3(.62 * s, .62 * s, .62 * s)))
      trunk.current.setMatrixAt(i, m.compose(new THREE.Vector3(p[0], 1 * s, p[2]), new THREE.Quaternion(), new THREE.Vector3(s, s, s)))
      crown.current.setMatrixAt(i, m.compose(new THREE.Vector3(p[0], 3 * s, p[2]), new THREE.Quaternion(), new THREE.Vector3(s, s, s)))
    })
    trunk.current.instanceMatrix.needsUpdate = true
    crown.current.instanceMatrix.needsUpdate = true
    crown2.current.instanceMatrix.needsUpdate = true
    crown3.current.instanceMatrix.needsUpdate = true
  }, [trees])
  return (
    <group>
      <instancedMesh ref={trunk} args={[undefined, undefined, trees.length]} castShadow>
        <cylinderGeometry args={[0.25, 0.35, 2, 8]} /><meshStandardMaterial color="#7D8F9B" />
      </instancedMesh>
      <instancedMesh ref={crown} args={[undefined, undefined, trees.length]} castShadow>
        <icosahedronGeometry args={[1.8, 2]} /><meshStandardMaterial color="#2E6B5A" roughness={0.95} />
      </instancedMesh>
      <instancedMesh ref={crown2} args={[undefined, undefined, trees.length]} castShadow>
        <icosahedronGeometry args={[1.8, 2]} /><meshStandardMaterial color="#3a7d66" roughness={0.95} />
      </instancedMesh>
      <instancedMesh ref={crown3} args={[undefined, undefined, trees.length]} castShadow>
        <icosahedronGeometry args={[1.8, 2]} /><meshStandardMaterial color="#357560" roughness={0.95} />
      </instancedMesh>
      {/* lawns behind the buildings */}
      {[-1, 1].map((s) => (
        <mesh key={s} rotation={[-Math.PI / 2, 0, 0]} position={[20, 0.015, s * 33]} receiveShadow>
          <planeGeometry args={[70, 10]} /><meshStandardMaterial color="#6EA678" />
        </mesh>
      ))}
    </group>
  )
}

/** Street furniture and traffic, so the campus reads as a place rather than a
 *  model on a dark plane. Everything here is decoration: it casts no shadows and
 *  carries no data, so it can be culled without changing any reading. */
function CityLife() {
  const lamps = useMemo(() => {
    const out: V3[] = []
    // A few street lamps along the outer streets, never over a pipe, valve or sensor: the area the pipes and the quality station occupy is kept clear.
    const nearPipes = (x: number, z: number) => (
      (x > -52 && x < -26 && z > -16 && z < 16) ||                                   // pump, quality station, trunk and the first junction
      (x > -34 && x < 48 && ((z > -16 && z < -8) || (z > 8 && z < 16) || Math.abs(z) < 3)) ||   // the two zone headers
      [0, 20, 40].some((bx) => Math.abs(x - bx) < 4.5 && Math.abs(z) > 8 && Math.abs(z) < 24)     // the building branches
    )
    for (const x of ROAD_X) for (let z = -88; z <= 88; z += 44) out.push([x - 3.2, 0, z + 11])
    for (const z of ROAD_Z) for (let x = -66; x <= 88; x += 44) out.push([x + 11, 0, z + 3.2])
    return out.filter(([x, , z]) => !nearPipes(x, z))
  }, [])
  const hedge = useMemo(() => {
    const out: { p: V3; w: number }[] = []
    for (let x = -8; x <= 52; x += 3.2) out.push({ p: [x, 0, -28.5], w: 3 })
    for (let x = -8; x <= 52; x += 3.2) out.push({ p: [x, 0, 28.5], w: 3 })
    return out
  }, [])
  const lampRef = useRef<THREE.InstancedMesh>(null!)
  const headRef = useRef<THREE.InstancedMesh>(null!)
  const headMat = useRef<THREE.MeshStandardMaterial>(null!)
  useFrame(() => {     // street lamps warm up and glow as it gets dark
    headMat.current.emissiveIntensity = 0.25 + 2.6 * shared.night
    headMat.current.emissive.set(shared.night > 0.4 ? '#ffd58a' : '#9FE0F5')
  })
  const hedgeRef = useRef<THREE.InstancedMesh>(null!)
  useEffect(() => {
    const m = new THREE.Matrix4()
    lamps.forEach((p, i) => {
      lampRef.current.setMatrixAt(i, m.makeTranslation(p[0], 2.1, p[2]))
      headRef.current.setMatrixAt(i, m.makeTranslation(p[0], 4.2, p[2]))
    })
    hedge.forEach(({ p, w }, i) => {
      hedgeRef.current.setMatrixAt(i, m.compose(new THREE.Vector3(p[0], 0.45, p[2]), new THREE.Quaternion(), new THREE.Vector3(w, 1, 1)))
    })
    for (const r of [lampRef, headRef, hedgeRef]) r.current.instanceMatrix.needsUpdate = true
  }, [lamps, hedge])

  return (
    <group>
      {/* street lamps: pole instanced, head emissive so it glows at night */}
      <instancedMesh ref={lampRef} args={[undefined, undefined, lamps.length]}>
        <cylinderGeometry args={[0.07, 0.09, 4.2, 6]} /><meshStandardMaterial color="#7B93A2" />
      </instancedMesh>
      <instancedMesh ref={headRef} args={[undefined, undefined, lamps.length]}>
        <boxGeometry args={[0.5, 0.16, 0.3]} /><meshStandardMaterial ref={headMat} color="#D6EFFA" emissive="#9FE0F5" emissiveIntensity={0.7} toneMapped={false} />
      </instancedMesh>
      {/* hedges bounding the lawns */}
      <instancedMesh ref={hedgeRef} args={[undefined, undefined, hedge.length]} castShadow>
        <boxGeometry args={[1, 0.9, 1.1]} /><meshStandardMaterial color="#2F6B52" roughness={1} />
      </instancedMesh>
      {/* parking bay with cars */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[44, 0.025, -14]}><planeGeometry args={[18, 9]} /><meshStandardMaterial color="#93A9B5" /></mesh>
      {Array.from({ length: 5 }, (_, i) => (
        <mesh key={i} rotation={[-Math.PI / 2, 0, 0]} position={[37 + i * 3.4, 0.04, -14]}><planeGeometry args={[0.2, 8]} /><meshStandardMaterial color="#6E8593" /></mesh>
      ))}
      {/* water tower at the pump end */}
      <group position={[-42, 0, 10]}>
        {[[-1.6, -1.6], [1.6, -1.6], [-1.6, 1.6], [1.6, 1.6]].map(([x, z], i) => (
          <mesh key={i} position={[x, 3, z]}><cylinderGeometry args={[0.16, 0.2, 6, 6]} /><meshStandardMaterial color="#7B93A2" /></mesh>
        ))}
        <mesh position={[0, 7.4, 0]} castShadow><cylinderGeometry args={[2.1, 2.1, 2.6, 16]} /><meshStandardMaterial color="#8CA3B1" metalness={0.4} roughness={0.4} /></mesh>
        <mesh position={[0, 7.4, 0]}><cylinderGeometry args={[2.12, 2.12, 1.4, 16]} /><meshStandardMaterial color="#6FD3F2" emissive="#3FD3BE" emissiveIntensity={0.25} transparent opacity={0.85} /></mesh>
        <mesh position={[0, 8.9, 0]}><coneGeometry args={[2.3, 1.1, 16]} /><meshStandardMaterial color="#B9C9D3" /></mesh>
      </group>
      {/* benches and bins along the walk */}
      {[[2, -6], [16, 6], [30, -6], [44, 6]].map(([x, z], i) => (
        <group key={i} position={[x, 0, z]}>
          <mesh position={[0, 0.45, 0]} castShadow><boxGeometry args={[1.6, 0.12, 0.5]} /><meshStandardMaterial color="#7D8F9B" /></mesh>
          <mesh position={[0, 0.22, 0.22]}><boxGeometry args={[1.6, 0.4, 0.08]} /><meshStandardMaterial color="#7D8F9B" /></mesh>
          <mesh position={[0.95, 0.5, 0]}><cylinderGeometry args={[0.22, 0.26, 1, 10]} /><meshStandardMaterial color="#2F6B52" /></mesh>
        </group>
      ))}
    </group>
  )
}


/** Low cloud banks, drifting. Flat white puffs, no shadows, cheap. */
function Clouds() {
  const N = 11, PUFF = 5
  const ref = useRef<THREE.InstancedMesh>(null!)
  const grp = useRef<THREE.Group>(null!)
  const spots = useMemo(() => {
    let seed = 91
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    return Array.from({ length: N }, () => ({ x: -100 + rnd() * 220, y: 38 + rnd() * 16, z: -70 + rnd() * 110, s: 3.5 + rnd() * 3.5 }))
  }, [])
  useEffect(() => {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion()
    let i = 0
    for (const c of spots) {
      for (let k = 0; k < PUFF; k++) {
        const a = (k / PUFF) * Math.PI * 2
        const r = k === 0 ? 0 : c.s * (0.45 + (k % 2) * 0.18)
        m.compose(new THREE.Vector3(c.x + Math.cos(a) * r, c.y + (k === 0 ? 0 : Math.sin(a) * 0.6), c.z + Math.sin(a) * r * 0.7),
          q, new THREE.Vector3(c.s * (k === 0 ? 1 : 0.72), c.s * 0.5, c.s * 0.8))
        ref.current.setMatrixAt(i++, m)
      }
    }
    ref.current.instanceMatrix.needsUpdate = true
  }, [spots])
  useFrame((_, dt) => { if (grp.current) grp.current.position.x = ((grp.current.position.x + dt * 1.1) % 230) })
  return (
    <group ref={grp}>
      <instancedMesh ref={ref} args={[undefined, undefined, N * PUFF]}>
        <icosahedronGeometry args={[1, 2]} />
        <meshStandardMaterial color="#F4FAFD" emissive="#DCEBF3" emissiveIntensity={0.35} roughness={1} transparent opacity={0.75} flatShading />
      </instancedMesh>
    </group>
  )
}




/** A pond with a fountain: the campus has a water network, so it gets a water feature. */
function Pond() {
  const [cx, cz] = [-30, -30]
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[cx, 0.026, cz]} receiveShadow>
        <circleGeometry args={[9, 48]} /><meshStandardMaterial color="#5FB6D8" roughness={0.15} metalness={0.1} transparent opacity={0.92} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[cx, 0.03, cz]}><ringGeometry args={[8.6, 9.4, 48]} /><meshStandardMaterial color="#C9D6DD" /></mesh>
      {/* fountain: base, column and a pale spray */}
      <mesh position={[cx, 0.35, cz]}><cylinderGeometry args={[1.5, 1.9, 0.7, 16]} /><meshStandardMaterial color="#B9C8D2" /></mesh>
      <mesh position={[cx, 1.5, cz]}><cylinderGeometry args={[0.35, 0.5, 2.2, 12]} /><meshStandardMaterial color="#B9C8D2" /></mesh>
      <mesh position={[cx, 2.7, cz]}><coneGeometry args={[1.5, 1.8, 12, 1, true]} /><meshStandardMaterial color="#DFF3FB" transparent opacity={0.45} side={THREE.DoubleSide} /></mesh>
      {/* benches facing the water */}
      {[[0, -11.5, 0], [0, 11.5, Math.PI], [-11.5, 0, Math.PI / 2], [11.5, 0, -Math.PI / 2]].map(([dx, dz, r], i) => (
        <group key={i} position={[cx + dx, 0, cz + dz]} rotation={[0, r, 0]}>
          <mesh position={[0, 0.45, 0]} castShadow><boxGeometry args={[1.8, 0.12, 0.55]} /><meshStandardMaterial color="#7D8F9B" /></mesh>
          <mesh position={[0, 0.22, 0.24]}><boxGeometry args={[1.8, 0.4, 0.09]} /><meshStandardMaterial color="#7D8F9B" /></mesh>
        </group>
      ))}
    </group>
  )
}

/** A paved plaza with a gazebo and flower beds, for the other empty corner. */
function Plaza() {
  const [cx, cz] = [90, -30]
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[cx, 0.022, cz]} receiveShadow>
        <circleGeometry args={[10, 40]} /><meshStandardMaterial color="#C9D6DD" />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[cx, 0.024, cz]}><ringGeometry args={[4.4, 5.2, 40]} /><meshStandardMaterial color="#9FB0BB" /></mesh>
      {/* gazebo */}
      {[[-2.6, -2.6], [2.6, -2.6], [-2.6, 2.6], [2.6, 2.6]].map(([dx, dz], i) => (
        <mesh key={i} position={[cx + dx, 1.7, cz + dz]} castShadow><cylinderGeometry args={[0.16, 0.16, 3.4, 8]} /><meshStandardMaterial color="#E8EEF2" /></mesh>
      ))}
      <mesh position={[cx, 3.7, cz]} castShadow><coneGeometry args={[4.2, 1.8, 8]} /><meshStandardMaterial color="#4F9463" /></mesh>
      <mesh position={[cx, 0.12, cz]}><cylinderGeometry args={[3.4, 3.4, 0.22, 8]} /><meshStandardMaterial color="#DCE4E9" /></mesh>
      {/* flower beds on the ring */}
      {Array.from({ length: 8 }, (_, i) => {
        const a = (i / 8) * Math.PI * 2
        const colours = ['#E8759A', '#F0B53A', '#C58BE0', '#6FD3F2']
        return (
          <mesh key={i} position={[cx + Math.cos(a) * 6.6, 0.3, cz + Math.sin(a) * 6.6]} castShadow>
            <boxGeometry args={[1.6, 0.5, 1.6]} />
            <meshStandardMaterial color={colours[i % colours.length]} roughness={0.9} />
          </mesh>
        )
      })}
    </group>
  )
}

/** Two plots kept clear of blocks so they can hold something other than more
 *  buildings: a utility yard on the west, a sports ground on the north-east. */
const ZONES: { x: number; z: number; w: number; d: number }[] = [
  { x: -60, z: 30, w: 28, d: 28 },     // utility yard
  { x: 60, z: -90, w: 28, d: 22 },     // sports ground
  { x: 60, z: -60, w: 28, d: 28 },     // garden
  { x: -30, z: -30, w: 24, d: 24 },    // pond
  { x: 90, z: -30, w: 24, d: 24 },     // plaza
]
const inZone = (x: number, z: number) =>
  ZONES.some((q) => Math.abs(x - q.x) < q.w / 2 + 6 && Math.abs(z - q.z) < q.d / 2 + 6)

/** West plot: a working utility yard, because a water campus needs one. */
function UtilityYard() {
  const [cx, cz] = [-60, 30]
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[cx, 0.02, cz]} receiveShadow>
        <planeGeometry args={[28, 28]} /><meshStandardMaterial color="#B4C3CD" />
      </mesh>
      {/* parking bays and cars */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[cx, 0.028, cz + 9]}><planeGeometry args={[24, 9]} /><meshStandardMaterial color="#8FA2AE" /></mesh>
      {Array.from({ length: 6 }, (_, i) => (
        <mesh key={i} rotation={[-Math.PI / 2, 0, 0]} position={[cx - 12 + i * 5, 0.04, cz + 10]}><planeGeometry args={[0.18, 9]} /><meshStandardMaterial color="#DFE7EC" /></mesh>
      ))}
      {/* two bulk storage tanks behind a low wall */}
      {[-6, 4].map((dx, i) => (
        <group key={i} position={[cx + dx, 0, cz - 8]}>
          <mesh position={[0, 1.8, 0]} castShadow><cylinderGeometry args={[2.2, 2.2, 3.6, 18]} /><meshStandardMaterial color="#9FB3BF" metalness={0.3} roughness={0.5} /></mesh>
          <mesh position={[0, 3.65, 0]}><cylinderGeometry args={[2.25, 2.25, 0.3, 18]} /><meshStandardMaterial color="#7B93A2" /></mesh>
          <mesh position={[0, 1.8, 0]}><cylinderGeometry args={[2.24, 2.24, 1.1, 18]} /><meshStandardMaterial color="#6FD3F2" emissive="#3FD3BE" emissiveIntensity={0.2} transparent opacity={0.8} /></mesh>
        </group>
      ))}
      {/* a small plant room */}
      <mesh position={[cx + 10, 1.5, cz - 9]} castShadow><boxGeometry args={[6, 3, 5]} /><meshStandardMaterial color="#A8BAC6" /></mesh>
      <mesh position={[cx + 10, 3.15, cz - 9]}><boxGeometry args={[6.4, 0.3, 5.4]} /><meshStandardMaterial color="#8CA0AE" /></mesh>
      {/* bus shelter on the road edge */}
      <group position={[cx - 14, 0, cz + 15]}>
        <mesh position={[0, 1.3, 0]}><boxGeometry args={[4, 0.18, 2]} /><meshStandardMaterial color="#5E7684" /></mesh>
        <mesh position={[0, 0.65, -0.85]}><boxGeometry args={[4, 1.3, 0.1]} /><meshStandardMaterial color="#BBD0DB" transparent opacity={0.6} /></mesh>
        {[-1.8, 1.8].map((x) => <mesh key={x} position={[x, 0.65, 0.85]}><cylinderGeometry args={[0.08, 0.08, 1.3, 6]} /><meshStandardMaterial color="#5E7684" /></mesh>)}
      </group>
    </group>
  )
}

/** North-east plot: a sports ground, so the campus reads as a place people use. */
function SportsGround() {
  const [cx, cz] = [60, -90]
  const line = '#EAF3F7'
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[cx, 0.02, cz]} receiveShadow>
        <planeGeometry args={[28, 22]} /><meshStandardMaterial color="#3F8455" />
      </mesh>
      {/* boundary and halfway line */}
      {[[0, -10.4, 26, 0.25], [0, 10.4, 26, 0.25], [-12.4, 0, 0.25, 21], [12.4, 0, 0.25, 21], [0, 0, 0.25, 21]].map(([dx, dz, w, d], i) => (
        <mesh key={i} rotation={[-Math.PI / 2, 0, 0]} position={[cx + dx, 0.035, cz + dz]}><planeGeometry args={[w, d]} /><meshStandardMaterial color={line} /></mesh>
      ))}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[cx, 0.035, cz]}><ringGeometry args={[3.2, 3.45, 40]} /><meshStandardMaterial color={line} /></mesh>
      {/* goals */}
      {[-1, 1].map((sx) => (
        <group key={sx} position={[cx + sx * 12, 0, cz]}>
          {[-2.2, 2.2].map((z) => <mesh key={z} position={[0, 1.2, z]}><cylinderGeometry args={[0.09, 0.09, 2.4, 6]} /><meshStandardMaterial color="#EAF3F7" /></mesh>)}
          <mesh position={[0, 2.4, 0]} rotation={[Math.PI / 2, 0, 0]}><cylinderGeometry args={[0.09, 0.09, 4.4, 6]} /><meshStandardMaterial color="#EAF3F7" /></mesh>
        </group>
      ))}
      {/* floodlights at the corners */}
      {[[-13, -11], [13, -11], [-13, 11], [13, 11]].map(([dx, dz], i) => (
        <group key={i} position={[cx + dx, 0, cz + dz]}>
          <mesh position={[0, 3.4, 0]}><cylinderGeometry args={[0.11, 0.14, 6.8, 6]} /><meshStandardMaterial color="#7B93A2" /></mesh>
          <mesh position={[0, 6.9, 0]}><boxGeometry args={[1.5, 0.35, 0.7]} /><meshStandardMaterial color="#D6EFFA" emissive="#9FE0F5" emissiveIntensity={0.6} toneMapped={false} /></mesh>
        </group>
      ))}
    </group>
  )
}

/** A planted garden on the north-east corner: lawn, hedge border, paths and trees. */
function Garden() {
  const trees = useMemo(() => {
    const out: V3[] = []
    let seed = 53
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    for (let i = 0; i < 12; i++) out.push([49 + rnd() * 22, 0, -72 + rnd() * 22])
    return out
  }, [])
  const ref = useRef<THREE.InstancedMesh>(null!)
  useEffect(() => {
    const m = new THREE.Matrix4()
    trees.forEach((p, i) => ref.current.setMatrixAt(i, m.makeTranslation(p[0], 2.4, p[2])))
    ref.current.instanceMatrix.needsUpdate = true
  }, [trees])
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[60, 0.02, -60]} receiveShadow>
        <planeGeometry args={[28, 28]} /><meshStandardMaterial color="#4F9463" />
      </mesh>
      {/* paths crossing the garden */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[60, 0.03, -60]}><planeGeometry args={[28, 2]} /><meshStandardMaterial color="#CFD9DF" /></mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[60, 0.031, -60]}><planeGeometry args={[2, 28]} /><meshStandardMaterial color="#CFD9DF" /></mesh>
      {/* hedge border */}
      {[[46, -60, 1, 28], [74, -60, 1, 28], [60, -74, 28, 1], [60, -46, 28, 1]].map(([x, z, w, d], i) => (
        <mesh key={i} position={[x, 0.5, z]} castShadow><boxGeometry args={[w, 1, d]} /><meshStandardMaterial color="#2F6B52" /></mesh>
      ))}
      <instancedMesh ref={ref} args={[undefined, undefined, trees.length]} castShadow>
        <icosahedronGeometry args={[1.8, 1]} /><meshStandardMaterial color="#2E6B5A" roughness={0.95} />
      </instancedMesh>
    </group>
  )
}

/** One of the real campus building models, reused as a city block, so the
 *  surroundings look like the same world rather than grey filler. */
function DummyModel({ url, spots }: { url: string; spots: { p: V3; rot: number; k: number }[] }) {
  const { scene } = useGLTF(`/models/kenney/${url}.glb`)
  const objs = useMemo(() => spots.map((sp) => {
    const o = scene.clone(true)
    o.traverse((n) => {
      const m = n as THREE.Mesh
      if (!m.isMesh) return
      m.castShadow = false
      m.receiveShadow = true
    })
    const box = new THREE.Box3().setFromObject(o)
    const size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3())
    const k = sp.k / Math.max(size.x, size.z)
    o.scale.setScalar(k)
    o.position.set(-c.x * k, -box.min.y * k, -c.z * k)
    const g = new THREE.Group()
    g.add(o)
    g.position.set(sp.p[0], 0, sp.p[2])
    g.rotation.y = sp.rot
    return g
  }), [scene, spots])
  return <>{objs.map((g, i) => <primitive key={i} object={g} />)}</>
}

/** The city around the campus: street grid, ring road and blocks built from the
 *  same six models as the campus itself. None of it carries data. */
/** One street grid for the whole map. Roads run on these lines and every block
 *  sits at the centre of the cell between them, so nothing can drift out of
 *  alignment with the street it fronts. */
const ROAD_X = [-75, -45, -15, 15, 45, 75]
const ROAD_Z = [-75, -45, -15, 15, 45, 75]
const CELL_X = [-90, -60, -30, 0, 30, 60, 90]
const CELL_Z = [-90, -60, -30, 0, 30, 60, 90]
const SPAN = 210

/** The city around the campus: one street grid, blocks centred in the cells. */
function OuterCity() {
  const groups = useMemo(() => {
    let seed = 31
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    const spots: { p: V3; rot: number; k: number }[] = []
    for (const x of CELL_X) {
      for (const z of CELL_Z) {
        // leave the campus itself clear, and anything inside a plot zone
        if (Math.abs(x - 20) <= 55 && Math.abs(z) <= 38) continue
        if (inZone(x, z)) continue
        spots.push({ p: [x, 0, z], rot: 0, k: 9 + rnd() * 4 })
      }
    }
    const names = ['building-j', 'building-l', 'building-e', 'building-k', 'building-i', 'building-h']
    return names.map((n, i) => ({ url: n, spots: spots.filter((_, j) => j % names.length === i) }))
  }, [])
  return (
    <group>
      {/* the grid: every road on a cell boundary, every block centred in a cell */}
      {ROAD_X.map((x) => (
        <group key={`vx${x}`}>
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[x, 0.018, 0]}><planeGeometry args={[5, SPAN]} /><meshStandardMaterial color="#8299A6" /></mesh>
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[x, 0.028, 0]}><planeGeometry args={[0.22, SPAN]} /><meshStandardMaterial color="#9FB2BD" /></mesh>
        </group>
      ))}
      {ROAD_Z.map((z) => (
        <group key={`hz${z}`}>
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.019, z]}><planeGeometry args={[SPAN, 5]} /><meshStandardMaterial color="#8299A6" /></mesh>
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.029, z]}><planeGeometry args={[SPAN, 0.22]} /><meshStandardMaterial color="#9FB2BD" /></mesh>
        </group>
      ))}
      <Suspense fallback={null}>
        {groups.map((g) => <DummyModel key={g.url} url={g.url} spots={g.spots} />)}
      </Suspense>
    </group>
  )
}

/** Where one pipe branches off another the two are joined by a fitted tee collar, so no tube just ends against another. */
function Hubs({ pipes }: { pipes: Pipe[] }) {
  const spots = useMemo(() => {
    const out: { p: V3; r: number }[] = []
    for (const q of pipes) {
      const [sx, y, sz] = q.path[0]
      const onSide = pipes.some((x) => x.id !== q.id && x.path.length >= 2 && x.path.slice(1).some((pt, i) => {
        const a = x.path[i], bpt = pt; const L = Math.hypot(bpt[0] - a[0], bpt[2] - a[2]); if (!L) return false
        const t = ((sx - a[0]) * (bpt[0] - a[0]) + (sz - a[2]) * (bpt[2] - a[2])) / (L * L)
        return t > .05 && t < .95 && Math.hypot(sx - (a[0] + t * (bpt[0] - a[0])), sz - (a[2] + t * (bpt[2] - a[2]))) < .6
      }))
      const [ex0, , ez0] = q.path[0]
      const joinsEnd = pipes.some((x) => x.id !== q.id && Math.hypot(ex0 - x.path[x.path.length - 1][0], ez0 - x.path[x.path.length - 1][2]) < .01)
      if (onSide || joinsEnd) out.push({ p: [sx, y, sz], r: q.id.startsWith('Z') ? .62 : q.id === 'T1' ? .72 : .5 })
    }
    return out
  }, [pipes])
  return <>{spots.map((h, i) => (
    <mesh key={i} position={h.p} castShadow><sphereGeometry args={[h.r * 1.28, 24, 16]} /><meshStandardMaterial color="#516d7c" metalness={.28} roughness={.3} /></mesh>
  ))}</>
}

export function Campus({ net, onOpenNode, onOpenQuality }: { net: Network; onOpenNode: (n: Node) => void; onOpenQuality?: () => void }) {
  const lay = useMemo(() => layout(net), [net])
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow position={[0, 0, 0]}>
        <planeGeometry args={[600, 500]} />
        <meshStandardMaterial color={COLORS.ground} roughness={1} />
      </mesh>
      <Commissioning />
      {lay.pipes.map((p) => <PipeRun key={p.id} pipe={p} all={lay.pipes} />)}
      <Hubs pipes={lay.pipes} />
      {lay.valves.map((v) => <Valve key={v.id} id={v.id} pos={v.pos} />)}
      {lay.nodes.map((n) => <SensorBox key={n.id} node={n} onOpen={onOpenNode} />)}
      <Suspense fallback={null}>{net.buildings.map((b) => <BuildingBlock key={b.id} b={b} />)}</Suspense>
      <Pump at={lay.pump} />
      <Suspense fallback={null}><QualityStation onOpen={onOpenQuality} /></Suspense>
      <Scenery />
      {!lowGpu && <CityLife />}
      {!lowGpu && <OuterCity />}
      <Garden />
      <UtilityYard />
      <SportsGround />
      <Pond />
      <Plaza />
      {!lowGpu && <Clouds />}
      <Faults pipes={lay.pipes} buildings={net.buildings} />
    </group>
  )
}
