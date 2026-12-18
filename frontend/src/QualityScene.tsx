import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { OrbitControls, useGLTF } from '@react-three/drei'
import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import * as THREE from 'three'
import type { QualityState } from './qualityTypes'
import { DEVICE_INFO } from './qualityTypes'
import { SceneBoundary, lowGpu } from './SceneBoundary'
type V3 = [number, number, number]
const METAL = '#acb7b5', BRASS = '#b89b50'

function TextureLabel({ text, at, size = [2, .5], dark = false }: { text: string; at: V3; size?: [number, number]; dark?: boolean }) {
  const [width, height] = size
  const texture = useMemo(() => {
    const c = document.createElement('canvas'); c.width = 768; c.height = Math.round(768 * height / width)
    const g = c.getContext('2d')!; g.fillStyle = dark ? '#102023' : '#edf0e7'; g.fillRect(0, 0, c.width, c.height)
    g.fillStyle = dark ? '#a7dfc5' : '#526458'; g.font = dark ? '35px monospace' : 'bold 32px monospace'
    text.split('\n').forEach((line, i) => g.fillText(line, 22, 50 + i * 48))
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t
  }, [text, dark, width, height])
  useEffect(() => () => texture.dispose(), [texture])
  return <mesh position={at} rotation={[-Math.PI / 2, 0, 0]}><planeGeometry args={size} /><meshBasicMaterial map={texture} toneMapped={false} /></mesh>
}

function Box({ at, size, color, metal = 0 }: { at: V3; size: V3; color: string; metal?: number }) {
  return <mesh position={at} castShadow receiveShadow><boxGeometry args={size} /><meshStandardMaterial color={color} metalness={metal} roughness={metal ? .32 : .65} /></mesh>
}
function Cylinder({ at, r, h, color, rotate = false, metal = 0 }: { at: V3; r: number; h: number; color: string; rotate?: boolean; metal?: number }) {
  return <mesh position={at} rotation={rotate ? [0, 0, Math.PI / 2] : [0, 0, 0]} castShadow><cylinderGeometry args={[r, r, h, 24]} /><meshStandardMaterial color={color} metalness={metal} roughness={metal ? .3 : .55} /></mesh>
}

function Chip({ at }: { at: V3 }) { return <group position={at}><Box at={[0, .09, 0]} size={[.48, .15, .35]} color="#202a29" />{Array.from({ length: 5 }, (_, i) => [-1, 1].map((s) => <Box key={`${i}${s}`} at={[-.19 + i * .095, .065, s * .22]} size={[.035, .04, .13]} color={METAL} metal={.8} />))}</group> }

/** Uses the locally credited models already shipped with AquaTwin. */
function Model({ file, size }: { file: string; size: number }) {
  const { scene } = useGLTF(`/models/hw/${file}.glb`)
  const object = useMemo(() => {
    const c = scene.clone(true)
    const d = new THREE.Box3().setFromObject(c).getSize(new THREE.Vector3()).toArray()
    const order = [0, 1, 2].sort((a, b) => d[b] - d[a])
    const axis = (i: number) => new THREE.Vector3().setComponent(order[i], 1)
    const m = new THREE.Matrix4().makeBasis(axis(0), axis(2), axis(1)).transpose()
    if (m.determinant() < 0) m.premultiply(new THREE.Matrix4().makeScale(1, 1, -1))
    c.quaternion.setFromRotationMatrix(m)
    let b = new THREE.Box3().setFromObject(c); const s = b.getSize(new THREE.Vector3()); c.scale.setScalar(size / Math.max(s.x, s.z))
    b = new THREE.Box3().setFromObject(c); const ctr = b.getCenter(new THREE.Vector3()); c.position.set(-ctr.x, -b.min.y, -ctr.z)
    c.traverse((o) => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; o.receiveShadow = true } })
    return c
  }, [scene, size])
  return <primitive object={object} />
}

function Module({ at, title, turbidity = false }: { at: V3; title: string; turbidity?: boolean }) {
  return <group position={at}>
    <Box at={[0, .05, 0]} size={[2.4, .1, 1.7]} color="#27638a" />
    {[-1, 1].map((x) => [-.64, .64].map((z) => <mesh key={`${x}${z}`} position={[x, .112, z]} rotation={[-Math.PI / 2, 0, 0]}><ringGeometry args={[.045, .09, 16]} /><meshStandardMaterial color="#c8b97d" metalness={.6} roughness={.3} /></mesh>))}
    <Chip at={[0, .11, .1]} />
    <Box at={[.85, .22, .1]} size={[.36, .23, .48]} color="#e4e3d7" />
    <Box at={[.85, .22, -.16]} size={[.22, .17, .05]} color="#6f766d" />
    <Box at={[-.85, .2, 0]} size={[.18, .2, .72]} color="#222e2b" />
    {[0, 1, 2].map((i) => <Cylinder key={i} at={[-.85, .35, -.25 + i * .25]} r={.025} h={.2} color="#c8aa5b" metal={.8} />)}
    {[-.4, .4].map((x) => <group key={x}><Box at={[x, .14, -.45]} size={[.24, .09, .12]} color="#ab9676" /><Box at={[x - .09, .14, -.45]} size={[.04, .1, .14]} color={METAL} metal={.7} /><Box at={[x + .09, .14, -.45]} size={[.04, .1, .14]} color={METAL} metal={.7} /></group>)}
    {turbidity && <group position={[-.48, .24, .38]}><Box at={[0, 0, 0]} size={[.33, .25, .33]} color="#41659d" /><Cylinder at={[0, .15, 0]} r={.09} h={.02} color="#c1ced1" metal={.8} /><Box at={[0, .165, 0]} size={[.14, .01, .025]} color="#4f6682" /></group>}
    <mesh position={[.92, .18, -.52]}><sphereGeometry args={[.05, 12, 12]} /><meshBasicMaterial color="#dc6a50" /></mesh>
    <TextureLabel at={[0, .112, -.69]} size={[1.65, .19]} text={title} />
    {/* Copper routing and silkscreen without external textures. */}
    {[-.3, .3].map((z) => <Box key={z} at={[.4, .107, z]} size={[.55, .006, .012]} color="#6a9c9e" />)}
  </group>
}

function Lead({ points, color, running, phase = 0 }: { points: V3[]; color: string; running: boolean; phase?: number }) {
  const key = JSON.stringify(points)
  const curve = useMemo(() => new THREE.CatmullRomCurve3((JSON.parse(key) as V3[]).map((p) => new THREE.Vector3(...p))), [key])
  const dot = useRef<THREE.Mesh>(null!); const t = useRef(phase)
  useFrame((_, dt) => { if (running) t.current = (t.current + dt * .32) % 1; dot.current.position.copy(curve.getPoint(t.current)) })
  return <group><mesh><tubeGeometry args={[curve, 48, .027, 7, false]} /><meshStandardMaterial color={color} roughness={.5} /></mesh><mesh ref={dot}><sphereGeometry args={[.048, 10, 10]} /><meshBasicMaterial color="#cfe9b5" toneMapped={false} /></mesh></group>
}

function Interactive({ id, at, selected, hover, onSelect, onHover, children }: { id: string; at: V3; selected: string | null; hover: string | null; onSelect: (id: string) => void; onHover: (id: string | null) => void; children: ReactNode }) {
  return <group position={at} onClick={(e) => { e.stopPropagation(); onSelect(id) }} onPointerOver={(e) => { e.stopPropagation(); onHover(id); document.body.style.cursor = 'pointer' }} onPointerOut={() => { onHover(null); document.body.style.cursor = '' }}>
    {children}
    {(selected === id || hover === id) && <mesh position={[0, -.03, 0]} rotation={[-Math.PI / 2, 0, 0]}><ringGeometry args={[1.45, 1.49, 60]} /><meshBasicMaterial color="#5da589" transparent opacity={.8} /></mesh>}
  </group>
}

function Solenoid({ closed, running }: { closed: boolean; running: boolean }) {
  const stem = useRef<THREE.Group>(null!); const dots = useRef<THREE.Group>(null!); const t = useRef(0)
  useFrame((_, dt) => {
    stem.current.position.y = THREE.MathUtils.damp(stem.current.position.y, closed ? 0 : .13, 5, dt)
    if (running && !closed) t.current = (t.current + dt * .8) % 1
    dots.current.visible = !closed
    dots.current.children.forEach((o, i) => { o.position.x = -1.7 + ((t.current + i / 5) % 1) * 3.4 })
  })
  return <group>
    <Cylinder at={[0, .35, 0]} r={.29} h={3.4} color="#a7bab7" rotate metal={.6} />
    <Box at={[0, .37, 0]} size={[1.1, .65, .8]} color={BRASS} metal={.7} />
    {[-.9, .9].map((x) => <group key={x}><mesh position={[x, .35, 0]} rotation={[0, 0, Math.PI / 2]}><cylinderGeometry args={[.4, .4, .32, 6]} /><meshStandardMaterial color={BRASS} metalness={.65} roughness={.3} /></mesh>{Array.from({ length: 7 }, (_, i) => <mesh key={i} position={[x + (i - 3) * .045, .35, 0]} rotation={[0, Math.PI / 2, 0]}><torusGeometry args={[.3, .013, 6, 28]} /><meshStandardMaterial color="#897641" metalness={.7} roughness={.3} /></mesh>)}</group>)}
    <group ref={stem}><Cylinder at={[0, .95, 0]} r={.36} h={.85} color="#252e30" /><Box at={[.25, 1, 0]} size={[.42, .35, .5]} color="#303e3d" /><Cylinder at={[0, 1.44, 0]} r={.2} h={.09} color={METAL} metal={.8} /><TextureLabel at={[0, 1.39, 0]} size={[.45, .25]} dark text="12V DC" /></group>
    <group ref={dots} position={[0, .36, .31]}>{Array.from({ length: 5 }, (_, i) => <mesh key={i}><sphereGeometry args={[.045, 10, 10]} /><meshBasicMaterial color="#70c5d7" /></mesh>)}</group>
  </group>
}

function WaterTank({ q, running }: { q: QualityState; running: boolean }) {
  const particles = useRef<THREE.Group>(null!); const t = useRef(0)
  const muddy = (q.reading.turbidity_ntu ?? 0) > q.limits.turbidity_ntu
  useFrame((_, dt) => { if (running) t.current += dt; particles.current.rotation.y = t.current * .09 })
  return <group>
    <mesh position={[0, 1.2, 0]}><cylinderGeometry args={[1.18, 1.1, 2.4, 48, 1, true]} /><meshPhysicalMaterial color="#d3e9e4" transparent opacity={.15} roughness={.1} side={THREE.DoubleSide} depthWrite={false} /></mesh>
    {[0, 2.4].map((y) => <mesh key={y} position={[0, y, 0]} rotation={[-Math.PI / 2, 0, 0]}><torusGeometry args={[1.14, .045, 10, 48]} /><meshStandardMaterial color="#c2d1c5" metalness={.5} roughness={.3} /></mesh>)}
    <mesh position={[0, .87, 0]}><cylinderGeometry args={[1.08, 1.04, 1.7, 40]} /><meshStandardMaterial color={muddy ? '#9f804c' : '#6daeb9'} transparent opacity={muddy ? .8 : .4} roughness={.2} /></mesh>
    <group ref={particles}>{Array.from({ length: lowGpu ? 10 : 35 }, (_, i) => <mesh key={i} position={[Math.sin(i * 2.4) * .85, .2 + (i * .1337) % 1.45, Math.cos(i * 2.4) * .85]}><sphereGeometry args={[muddy ? .025 : .012, 6, 6]} /><meshBasicMaterial color={muddy ? '#6f542b' : '#d5eeef'} transparent opacity={muddy ? .7 : .45} /></mesh>)}</group>
    {/* Conductivity probe, twin steel pins. */}
    <Cylinder at={[-.45, 2.15, .15]} r={.14} h={1.6} color="#202d2b" />
    {[-.5, -.4].map((x) => <Cylinder key={x} at={[x, 1.15, .15]} r={.024} h={.55} color={METAL} metal={.8} />)}
    {/* Waterproof stainless DS18B20 with cable gland. */}
    <Cylinder at={[.45, 1.65, -.2]} r={.07} h={1.5} color="#bbc7c6" metal={.9} /><Cylinder at={[.45, 2.48, -.2]} r={.1} h={.26} color="#303a34" />
    {/* Forked optical head with emitter and receiver across its gap. */}
    <Box at={[.2, .9, .6]} size={[.6, .18, .36]} color="#2a3531" />
    {[-.03, .43].map((x) => <group key={x}><Box at={[x, 1.13, .6]} size={[.14, .5, .36]} color="#25332e" /><mesh position={[x < .2 ? x + .08 : x - .08, 1.15, .6]} rotation={[0, 0, Math.PI / 2]}><cylinderGeometry args={[.07, .07, .02, 14]} /><meshBasicMaterial color="#b57b4b" /></mesh></group>)}
    <Box at={[.2, 1.15, .6]} size={[.35, .012, .05]} color="#dca26d" />
  </group>
}

function Station({ q, selected, onSelect, running, onHover, hover }: { q: QualityState; selected: string | null; onSelect: (id: string) => void; running: boolean; onHover: (id: string | null) => void; hover: string | null }) {
  const interactive = (id: string, at: V3, children: ReactNode) => <Interactive id={id} at={at} selected={selected} hover={hover} onSelect={onSelect} onHover={onHover}>{children}</Interactive>
  const fallback = <Box at={[0, .1, 0]} size={[3, .15, 1.5]} color="#2d4035" />
  return <group>
    <Box at={[0, -.3, 0]} size={[15, .35, 10]} color="#d7dfd7" />
    <TextureLabel at={[-4.5, -.116, -4.2]} size={[4.2, .5]} text="Q-01 / WATER QUALITY STATION" />
    <TextureLabel at={[-5, -.116, 4.3]} size={[3, .35]} text="ESP32 • ADC1 • 1-WIRE • I2C" />
    {Array.from({ length: 15 }, (_, i) => <Box key={i} at={[-7 + i, -.115, 0]} size={[.008, .002, 9.8]} color="#b7c5b6" />)}
    {Array.from({ length: 10 }, (_, i) => <Box key={i} at={[0, -.113, -4.5 + i]} size={[14.8, .002, .008]} color="#b7c5b6" />)}
    {interactive('esp32', [-1.5, 0, 1.1], <><SceneBoundary fallback={fallback}><Suspense fallback={fallback}><Model file="esp32" size={3.8} /></Suspense></SceneBoundary><mesh position={[-1.35, .25, .1]}><sphereGeometry args={[.045, 12, 12]} /><meshBasicMaterial color="#72bca0" /></mesh></>)}
    {interactive('relay', [3.7, 0, 2.7], <SceneBoundary fallback={fallback}><Suspense fallback={fallback}><Model file="relay" size={2.8} /></Suspense></SceneBoundary>)}
    {interactive('tds', [-4.5, 0, -2.15], <Module at={[0, 0, 0]} title="TDS METER V1.0" />)}
    {interactive('turbidity', [-.7, 0, -2.65], <Module at={[0, 0, 0]} title="TURBIDITY INTERFACE" turbidity />)}
    {interactive('temperature', [3.7, 0, -2.5], <WaterTank q={q} running={running} />)}
    {interactive('valve', [4.8, 0, .45], <Solenoid closed={q.valve === 'CLOSED'} running={running} />)}
    {interactive('oled', [-5, 0, 2.5], <><Box at={[0, .1, 0]} size={[2.6, .14, 2]} color="#2d5e83" /><Box at={[0, .23, .1]} size={[2.2, .18, 1.45]} color="#162229" /><TextureLabel at={[0, .327, .1]} size={[2.05, 1.3]} dark text={`${q.status}\nTDS ${q.reading.tds_ppm} ppm\nNTU ${q.reading.turbidity_ntu ?? 'NO DATA'}\nTEMP ${q.reading.temperature_c} C\nV-Q ${q.valve}`} />{[-1.1, 1.1].map((x) => [-.8, .8].map((z) => <Cylinder key={`${x}${z}`} at={[x, .2, z]} r={.065} h={.025} color={METAL} metal={.8} />))}</>)}
    <Lead points={[[-3.65, .2, -2.1], [-3.2, 1.7, -3], [2.6, 3.2, -2.4], [3.25, 2.7, -2.35]]} color="#b9a04c" running={running} />
    <Lead points={[[.2, .2, -2.6], [1.2, 1.5, -3.7], [3.8, 2.5, -1.9], [3.9, 1.4, -1.9]]} color="#4b797b" running={running} phase={.2} />
    <Lead points={[[4.15, 2.7, -2.7], [3, 3.5, -1.5], [.2, 1.8, 1.3], [-.6, .2, 1.3]]} color="#6689a3" running={running} phase={.4} />
    <Lead points={[[-2.7, .2, .6], [-4, .8, -.2], [-4.7, .15, -1.5]]} color="#bda752" running={running} phase={.6} />
    <Lead points={[[-.3, .2, .6], [.8, .7, -.8], [-.3, .16, -2.2]]} color="#467c66" running={running} />
    <Lead points={[[0, .2, 1.6], [1.5, 1.1, 3], [3, .2, 2.7]]} color="#ae6b53" running={running} phase={.3} />
    <Lead points={[[4.6, .4, 2.7], [6.7, 1.1, 1.8], [5, 1.1, .45]]} color="#af604b" running={running} phase={.5} />
    <Lead points={[[-2.8, .2, 1.5], [-3.5, .9, 3.8], [-5, .2, 3.2]]} color="#887ba0" running={running} phase={.7} />
  </group>
}

const POSITIONS: Record<string, V3> = { esp32: [-1.5, .2, 1.1], tds: [-4.5, .2, -2.15], turbidity: [-.7, .2, -2.65], temperature: [3.7, 1, -2.5], valve: [4.8, .5, .45], relay: [3.7, .3, 2.7], oled: [-5, .2, 2.5] }
function Focus({ selected }: { selected: string | null }) {
  const { camera } = useThree()
  const controls = useThree((s) => s.controls) as unknown as { target: THREE.Vector3; update: () => void } | null
  const motion = useRef({ remaining: 0, target: new THREE.Vector3(), eye: new THREE.Vector3(9, 12.8, 12) })
  useEffect(() => {
    const p = selected ? POSITIONS[selected] : [0, .3, -.1]
    motion.current.target.set(p[0], p[1], p[2])
    motion.current.eye.set(...(selected ? [p[0] + 4, p[1] + 6, p[2] + 6] as V3 : [9, 12.8, 12] as V3))
    motion.current.remaining = 1.3
  }, [selected])
  useFrame((_, dt) => {
    if (!controls || motion.current.remaining <= 0) return
    motion.current.remaining -= dt
    camera.position.lerp(motion.current.eye, Math.min(1, dt * 6))
    controls.target.lerp(motion.current.target, Math.min(1, dt * 6))
    controls.update()
  })
  return null
}

export default function QualityScene({ q, selected, onSelect, running = true }: { q: QualityState; selected: string | null; onSelect: (id: string) => void; running?: boolean }) {
  const [hover, setHover] = useState<string | null>(null)
  useEffect(() => () => { document.body.style.cursor = '' }, [])
  return <div className="device-workbench"><Canvas shadows={!lowGpu} dpr={lowGpu ? 1 : [1, 1.5]} camera={{ position: [9, 12.8, 12], fov: 42 }}>
    <color attach="background" args={['#e5e9e2']} /><ambientLight intensity={1.2} /><hemisphereLight args={['#faf9ed', '#a1ad9b', 1]} /><directionalLight position={[-5, 12, 6]} intensity={2.4} castShadow={!lowGpu} shadow-mapSize={[2048, 2048]} shadow-bias={-.0005} shadow-camera-left={-12} shadow-camera-right={12} shadow-camera-top={12} shadow-camera-bottom={-12} />
    <Station q={q} selected={selected} onSelect={onSelect} running={running} onHover={setHover} hover={hover} />
    <OrbitControls makeDefault minDistance={7} maxDistance={26} maxPolarAngle={Math.PI / 2.15} target={[0, .3, -.1]} /><Focus selected={selected} />
  </Canvas>{hover && <div className="device-hover-label">{DEVICE_INFO[hover].title}<span>Click to inspect</span></div>}</div>
}
