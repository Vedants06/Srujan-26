import { lowGpu } from './SceneBoundary'
// View 1: the campus world (PRD §8.7.5, W1–W9). Everything that moves reads live.msg every frame.
// The WORLD shows the truth (water spraying from an injected fault right away); COLOURS show what the
// system has DETECTED (a pipe turns red only when an alert is open for it).
import { Html, RoundedBox, useGLTF } from '@react-three/drei'
import { useFrame } from '@react-three/fiber'
import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { COLORS, alertMap, along, layout, pathLength, type Node, type Pipe, type V3 } from './layout'
import { live, type Building, type Network } from './live'

const val = (id?: string) => (id ? live.msg?.readings[id] ?? 0 : 0) || 0
const alerts = () => alertMap(live.msg?.open_alerts ?? [])

function curve(path: V3[]) {
  const c = new THREE.CurvePath<THREE.Vector3>()
  for (let i = 1; i < path.length; i++) c.add(new THREE.LineCurve3(new THREE.Vector3(...path[i - 1]), new THREE.Vector3(...path[i])))
  return c
}

/** A pipe: tube coloured by detection status + water dots moving at a speed that follows the meter. */
function PipeRun({ pipe }: { pipe: Pipe }) {
  const tube = useMemo(() => new THREE.TubeGeometry(curve(pipe.path), 64, pipe.id === 'T1' ? 0.42 : pipe.id.startsWith('Z') ? 0.34 : 0.24, 10), [pipe])
  const mat = useRef<THREE.MeshStandardMaterial>(null!)
  const dots = useRef<THREE.InstancedMesh>(null!)
  const len = pathLength(pipe.path)
  const n = Math.max(6, Math.round(len / 2.2))
  const phase = useRef(0)
  const m4 = useMemo(() => new THREE.Matrix4(), [])
  useFrame(({ clock }, dt) => {
    const st = alerts()[pipe.id]
    const pulse = 0.5 + 0.5 * Math.sin(clock.elapsedTime * 6)
    mat.current.color.set(st === 'alert' ? COLORS.alert : st === 'warn' ? COLORS.warn : COLORS.pipe)
    mat.current.emissive.set(st === 'alert' ? COLORS.alert : '#000')
    mat.current.emissiveIntensity = st === 'alert' ? 0.6 * pulse : 0
    const flow = val(pipe.flow)
    phase.current = (phase.current + (flow > 0.5 ? (1.5 + flow / 30) * dt / len : 0)) % 1
    for (let i = 0; i < n; i++) {
      const p = along(pipe.path, (i / n + phase.current) % 1)
      m4.makeTranslation(p[0], p[1] + 0.05, p[2])
      if (flow <= 0.5) m4.scale(new THREE.Vector3(0.001, 0.001, 0.001))
      dots.current.setMatrixAt(i, m4)
    }
    dots.current.instanceMatrix.needsUpdate = true
  })
  return (
    <group>
      <mesh geometry={tube} castShadow receiveShadow>
        <meshStandardMaterial ref={mat} color={COLORS.pipe} roughness={0.45} metalness={0.3} />
      </mesh>
      <instancedMesh ref={dots} args={[undefined, undefined, n]}>
        <sphereGeometry args={[pipe.id === 'T1' ? 0.4 : pipe.id.startsWith('Z') ? 0.32 : 0.26, 10, 10]} />
        <meshStandardMaterial color={COLORS.water} emissive={COLORS.water} emissiveIntensity={0.7} toneMapped={false} />
      </instancedMesh>
    </group>
  )
}

/** Water spraying out of a leak / burst (from the injected fault = what is really happening). */
function Spray({ at, strength }: { at: V3; strength: number }) {
  const ref = useRef<THREE.InstancedMesh>(null!)
  const N = lowGpu ? 12 : 60
  const seeds = useMemo(() => Array.from({ length: N }, (_, i) => [(i * 0.61803398875) % 1, ((i * 2.399963) % (Math.PI * 2)), 0.6 + ((i * 0.4142) % 1)]), [N])
  const m4 = useMemo(() => new THREE.Matrix4(), [])
  useFrame(({ clock }) => {
    const h = 1 + Math.min(6, strength / 60)
    seeds.forEach(([o, a, v], i) => {
      const t = (clock.elapsedTime * v * 0.9 + o) % 1
      const r = t * (0.6 + h * 0.25)
      m4.makeTranslation(at[0] + Math.cos(a) * r, at[1] + h * 4 * t * (1 - t) * v, at[2] + Math.sin(a) * r)
      ref.current.setMatrixAt(i, m4)
    })
    ref.current.instanceMatrix.needsUpdate = true
  })
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, N]}>
      <sphereGeometry args={[0.13, 6, 6]} />
      <meshStandardMaterial color="#9FE0F5" transparent opacity={0.85} emissive="#6FD3F2" emissiveIntensity={0.6} />
    </instancedMesh>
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

function BuildingBlock({ b }: { b: Building }) {
  const { obj, h } = useBuildingModel(b.id)
  const water = useRef<THREE.Mesh>(null!)
  const waterMat = useRef<THREE.MeshStandardMaterial>(null!)
  const surf = useRef<THREE.Mesh>(null!)
  const surfMat = useRef<THREE.MeshStandardMaterial>(null!)
  const rimMat = useRef<THREE.MeshBasicMaterial>(null!)
  const base = useRef<Float32Array | null>(null)
  const pad = useRef<THREE.MeshStandardMaterial>(null!)
  const label = useRef<HTMLDivElement>(null!)
  const [x, z] = b.pos
  useFrame(({ clock }) => {
    const lvl = Math.max(0.02, val('L' + b.id) / 100)
    water.current.scale.y = lvl
    water.current.position.y = h + 0.3 + (2.2 * lvl) / 2
    const a = alerts()
    const st = a[b.id] ?? a['S' + b.id]
    waterMat.current.color.set(lvl >= 0.98 ? COLORS.alert : lvl >= 0.95 ? COLORS.warn : lvl <= 0.1 ? COLORS.warn : COLORS.water)
    // status ring around the building: hidden when normal, amber/red (pulsing) when the brain flags it
    pad.current.opacity = st ? 0.55 + 0.35 * Math.sin(clock.elapsedTime * 5) : 0
    pad.current.color.set(st === 'alert' ? COLORS.alert : COLORS.warn)
    // ripple the water surface: rings travelling out from the centre, so the
    // tank reads as liquid rather than a blue cylinder
    const g = surf.current?.geometry as THREE.BufferGeometry | undefined
    if (g && !base.current) base.current = (g.attributes.position.array as Float32Array).slice()
    if (g && base.current) {
      const baseArr = base.current
      const pos = g.attributes.position as THREE.BufferAttribute
      const t = clock.elapsedTime
      for (let i = 0; i < pos.count; i++) {
        const bx = baseArr[i * 3], bz = baseArr[i * 3 + 2]
        const r = Math.hypot(bx, bz)
        pos.setY(i, Math.sin(r * 3.4 - t * 2.1) * 0.045 + Math.sin(bx * 2.2 + t * 1.3) * 0.025)
      }
      pos.needsUpdate = true
    }
    if (surfMat.current) surfMat.current.opacity = 0.55 + 0.18 * Math.sin(clock.elapsedTime * 1.7)
    if (rimMat.current) rimMat.current.opacity = 0.35 + 0.2 * Math.sin(clock.elapsedTime * 2.3)
    if (label.current) label.current.innerHTML =
      `<b>${b.name}</b><span>${val('C' + b.id).toFixed(1)} L/min · tank ${val('L' + b.id).toFixed(0)}%</span>`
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
        <cylinderGeometry args={[1.5, 1.5, 2.4, 24, 1, true]} />
        <meshStandardMaterial color="#A9C4D2" transparent opacity={0.35} side={THREE.DoubleSide} />
      </mesh>
      <mesh ref={water} position={[2, h + 1.4, 0]}>
        <cylinderGeometry args={[1.38, 1.38, 2.2, 28]} />
        <meshStandardMaterial ref={waterMat} color={COLORS.water} transparent opacity={0.62}
          roughness={0.12} metalness={0.06} depthWrite={false} />
      </mesh>
      {/* the moving surface, sitting on top of the column */}
      <mesh ref={surf} position={[2, h + 1.4, 0]}>
        <cylinderGeometry args={[1.37, 1.37, 0.05, 40, 1]} />
        <meshStandardMaterial ref={surfMat} color="#BEEBFA" emissive="#6FD3F2" emissiveIntensity={0.55}
          transparent opacity={0.7} roughness={0.05} metalness={0.1} toneMapped={false} />
      </mesh>
      {/* bright waterline where the water meets the glass */}
      <mesh ref={undefined} position={[2, h + 1.4, 0]}>
        <torusGeometry args={[1.39, 0.035, 8, 40]} />
        <meshBasicMaterial ref={rimMat} color="#BEEBFA" transparent opacity={0.4} toneMapped={false} />
      </mesh>
      <mesh position={[2, h + 0.15, 0]}><cylinderGeometry args={[1.6, 1.6, 0.3, 24]} /><meshStandardMaterial color="#93A9B6" /></mesh>
      <Html position={[0, h + 4.2, 0]} center distanceFactor={60} zIndexRange={[10, 0]}>
        <div ref={label} className="tag" />
      </Html>
    </group>
  )
}

function Valve({ id, pos }: { id: string; pos: V3 }) {
  const wheel = useRef<THREE.Group>(null!)
  const mat = useRef<THREE.MeshStandardMaterial>(null!)
  const target = useRef(0)
  useFrame((_, dt) => {
    const closed = live.msg?.valves[id] === 'CLOSED'
    target.current = closed ? Math.PI / 2 : 0
    wheel.current.rotation.y += (target.current - wheel.current.rotation.y) * Math.min(1, dt * 4)
    mat.current.color.set(closed ? COLORS.alert : COLORS.ok)
  })
  return (
    <group position={pos}>
      <mesh castShadow><boxGeometry args={[0.9, 0.9, 0.9]} /><meshStandardMaterial color="#b08d57" metalness={0.6} roughness={0.35} /></mesh>
      <mesh position={[0, 0.8, 0]}><cylinderGeometry args={[0.08, 0.08, 0.7]} /><meshStandardMaterial color="#555" /></mesh>
      <group ref={wheel} position={[0, 1.2, 0]}>
        <mesh rotation={[Math.PI / 2, 0, 0]}><torusGeometry args={[0.55, 0.09, 8, 24]} /><meshStandardMaterial ref={mat} color={COLORS.ok} /></mesh>
        <mesh><boxGeometry args={[1.1, 0.08, 0.08]} /><meshStandardMaterial color="#444" /></mesh>
      </group>
      <Html position={[0, 2, 0]} center distanceFactor={60} zIndexRange={[10, 0]}><div className="mini">{id}</div></Html>
    </group>
  )
}

function Pump({ at }: { at: V3 }) {
  const rotor = useRef<THREE.Mesh>(null!)
  useFrame((_, dt) => { if (live.msg?.pump === 'ON') rotor.current.rotation.x += dt * 12 })
  return (
    <group position={at}>
      <RoundedBox args={[6, 3, 5]} radius={0.3} position={[0, 1.5, 0]} castShadow><meshStandardMaterial color="#8CA3B1" /></RoundedBox>
      <mesh position={[3.2, 1.5, 0]} rotation={[0, 0, Math.PI / 2]} castShadow><cylinderGeometry args={[1.1, 1.1, 1.4, 24]} /><meshStandardMaterial color="#2f6fb0" metalness={0.4} /></mesh>
      <mesh ref={rotor} position={[4, 1.5, 0]}>
        <boxGeometry args={[0.15, 1.8, 0.3]} /><meshStandardMaterial color="#F0B53A" />
      </mesh>
      <Html position={[0, 4.4, 0]} center distanceFactor={60} zIndexRange={[10, 0]}><div className="tag"><b>Pump P1</b><span>Municipal supply</span></div></Html>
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
        <meshStandardMaterial color={hover ? '#ffffff' : '#c9ced4'} emissive={hover ? '#3D9BFF' : '#000'} emissiveIntensity={hover ? 0.3 : 0} />
      </RoundedBox>
      <mesh position={[0.45, 0.9, 0]}><cylinderGeometry args={[0.04, 0.04, 0.8]} /><meshStandardMaterial color="#333" /></mesh>
      <mesh position={[-0.35, 0.2, 0.41]}><sphereGeometry args={[0.09]} /><meshStandardMaterial ref={led} color="#3D9BFF" emissive="#6FD3F2" toneMapped={false} /></mesh>
      {/* always mounted, shown on hover: mounting/unmounting drei Html on every hover makes React warn */}
      <Html position={[0, 1.8, 0]} center distanceFactor={40} zIndexRange={[10, 0]}>
        <div className={`tag ${hover ? '' : 'hidden'}`}><b>{node.label}</b><span>{val(node.flow).toFixed(1)} L/min · {val(node.pressure).toFixed(2)} bar</span><em>click to open the hardware</em></div>
      </Html>
    </group>
  )
}

/** Trees, a road and lawns so the campus reads as a place, kept clear of pipes and buildings. */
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
  useEffect(() => {
    const m = new THREE.Matrix4()
    trees.forEach(({ p, s }, i) => {
      trunk.current.setMatrixAt(i, m.compose(new THREE.Vector3(p[0], 1 * s, p[2]), new THREE.Quaternion(), new THREE.Vector3(s, s, s)))
      crown.current.setMatrixAt(i, m.compose(new THREE.Vector3(p[0], 3 * s, p[2]), new THREE.Quaternion(), new THREE.Vector3(s, s, s)))
    })
    trunk.current.instanceMatrix.needsUpdate = true
    crown.current.instanceMatrix.needsUpdate = true
  }, [trees])
  return (
    <group>
      <instancedMesh ref={trunk} args={[undefined, undefined, trees.length]} castShadow>
        <cylinderGeometry args={[0.25, 0.35, 2, 8]} /><meshStandardMaterial color="#7D8F9B" />
      </instancedMesh>
      <instancedMesh ref={crown} args={[undefined, undefined, trees.length]} castShadow>
        <icosahedronGeometry args={[1.8, 1]} /><meshStandardMaterial color="#2E6B5A" roughness={0.95} />
      </instancedMesh>
      {/* main road through the middle, with dashed centre line */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[14, 0.02, 0]} receiveShadow><planeGeometry args={[80, 5]} /><meshStandardMaterial color="#B9C9D3" /></mesh>
      {Array.from({ length: 16 }, (_, i) => (
        <mesh key={i} rotation={[-Math.PI / 2, 0, 0]} position={[-23 + i * 5, 0.03, 0]}><planeGeometry args={[2.2, 0.25]} /><meshStandardMaterial color="#6E8593" /></mesh>
      ))}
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
    // one lamp either side of every road on the shared grid, plus the campus road
    for (const x of ROAD_X) for (let z = -88; z <= 88; z += 22) out.push([x - 3.2, 0, z], [x + 3.2, 0, z + 11])
    for (const z of ROAD_Z) for (let x = -88; x <= 88; x += 22) out.push([x, 0, z - 3.2], [x + 11, 0, z + 3.2])
    for (let x = -34; x <= 60; x += 11) out.push([x, 0, -3.6], [x + 5, 0, 3.6])
    return out
  }, [])
  const hedge = useMemo(() => {
    const out: { p: V3; w: number }[] = []
    for (let x = -8; x <= 52; x += 3.2) out.push({ p: [x, 0, -28.5], w: 3 })
    for (let x = -8; x <= 52; x += 3.2) out.push({ p: [x, 0, 28.5], w: 3 })
    return out
  }, [])
  const lampRef = useRef<THREE.InstancedMesh>(null!)
  const headRef = useRef<THREE.InstancedMesh>(null!)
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
      {/* kerbs along the main road */}
      {[-2.7, 2.7].map((z) => (
        <mesh key={z} rotation={[-Math.PI / 2, 0, 0]} position={[14, 0.035, z]}><planeGeometry args={[80, 0.5]} /><meshStandardMaterial color="#7C93A0" /></mesh>
      ))}
      {/* a second street crossing the campus, with its own markings */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[14, 0.021, 0]}><planeGeometry args={[80, 4.4]} /><meshStandardMaterial color="#8299A6" /></mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[-26, 0.022, 0]}><planeGeometry args={[4.4, 66]} /><meshStandardMaterial color="#8299A6" /></mesh>
      {Array.from({ length: 12 }, (_, i) => (
        <mesh key={i} rotation={[-Math.PI / 2, 0, 0]} position={[-26, 0.04, -30 + i * 5.4]}><planeGeometry args={[0.25, 2.2]} /><meshStandardMaterial color="#6E8593" /></mesh>
      ))}
      {/* street lamps: pole instanced, head emissive so it glows at night */}
      <instancedMesh ref={lampRef} args={[undefined, undefined, lamps.length]}>
        <cylinderGeometry args={[0.07, 0.09, 4.2, 6]} /><meshStandardMaterial color="#7B93A2" />
      </instancedMesh>
      <instancedMesh ref={headRef} args={[undefined, undefined, lamps.length]}>
        <boxGeometry args={[0.5, 0.16, 0.3]} /><meshStandardMaterial color="#D6EFFA" emissive="#9FE0F5" emissiveIntensity={0.7} toneMapped={false} />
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

export function Campus({ net, onOpenNode }: { net: Network; onOpenNode: (n: Node) => void }) {
  const lay = useMemo(() => layout(net), [net])
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow position={[0, 0, 0]}>
        <planeGeometry args={[600, 500]} />
        <meshStandardMaterial color={COLORS.ground} roughness={1} />
      </mesh>
      {lay.pipes.map((p) => <PipeRun key={p.id} pipe={p} />)}
      {lay.valves.map((v) => <Valve key={v.id} id={v.id} pos={v.pos} />)}
      {lay.nodes.map((n) => <SensorBox key={n.id} node={n} onOpen={onOpenNode} />)}
      <Suspense fallback={null}>{net.buildings.map((b) => <BuildingBlock key={b.id} b={b} />)}</Suspense>
      <Pump at={lay.pump} />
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
