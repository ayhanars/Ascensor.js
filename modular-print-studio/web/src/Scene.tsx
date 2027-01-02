import { Edges, Grid, OrbitControls } from '@react-three/drei'
import { Canvas, useThree, type ThreeEvent } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import { Box3, ExtrudeGeometry, NeutralToneMapping, PerspectiveCamera, Plane, PMREMGenerator, Shape, Vector2, Vector3, type BufferGeometry } from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import type { OrbitControls as Controls } from 'three-stdlib'
import { BlueprintCar, carSpots, type Spot } from './Car'
import { findLinks, toWorld } from './layout'
import { isBuilding, placed, shapeOf, useStudio } from './store'
import type { Design, Piece, Pose, Template } from './types'

export const GROUP_COLORS: Record<string, string> = {
  Straights: '#ff6a13',
  Curves: '#1479ee',
  'Hills & ramps': '#ffb700',
  Structures: '#12b886',
  Junctions: '#9b4dff',
  Garages: '#5f8bff',
  Towers: '#18b0a4',
  'Drive-through buildings': '#ef6f6c',
}
const DECK = 4 // floor thickness: driving surface = elevation + this

// The scene is drawn with Z up, like a print bed, inside a rotated group.
const RAD = Math.PI / 180
const GROUND = new Plane(new Vector3(0, 1, 0), 0)
function groundPoint(e: { ray: ThreeEvent<PointerEvent>['ray'] }) {
  const hit = e.ray.intersectPlane(GROUND, new Vector3())
  return hit && { x: hit.x, y: -hit.z }
}

function TrackPiece({ piece, geometry, color, trouble, ghost }: { piece: Piece; geometry: BufferGeometry; color: string; trouble: boolean; ghost: boolean }) {
  const selected = useStudio((s) => s.selected === piece.id)
  const pose = useStudio((s) => (s.drag?.id === piece.id ? s.drag.pose : piece.pose))
  const { select, dragTo, drop } = useStudio.getState()
  const controls = useThree((s) => s.controls) as unknown as Controls | null
  const grab = useRef<{ dx: number; dy: number; sx: number; sy: number; moving: boolean } | null>(null)

  function down(e: ThreeEvent<PointerEvent>) {
    if (e.button !== 0) return
    e.stopPropagation()
    // On touch, only a piece that is already selected can be dragged, so a
    // finger can still orbit the view from anywhere.
    const at = groundPoint(e)
    if (at && (e.pointerType === 'mouse' || selected)) {
      grab.current = { dx: piece.pose.x - at.x, dy: piece.pose.y - at.y, sx: e.clientX, sy: e.clientY, moving: false }
      ;(e.target as Element).setPointerCapture(e.pointerId)
      if (controls) controls.enabled = false
    }
  }
  function move(e: ThreeEvent<PointerEvent>) {
    const g = grab.current
    if (!g) return
    e.stopPropagation()
    if (!g.moving && Math.hypot(e.clientX - g.sx, e.clientY - g.sy) < 5) return
    g.moving = true
    const at = groundPoint(e)
    if (at) dragTo(piece.id, { ...piece.pose, x: at.x + g.dx, y: at.y + g.dy } satisfies Pose)
  }
  function up() {
    if (grab.current?.moving) void drop()
    grab.current = null
    if (controls) controls.enabled = true
  }

  // Buildings on the road show each part in its own colour.
  const painted = geometry.hasAttribute('color') && !trouble && !piece.printed
  return (
    <mesh
      geometry={geometry}
      position={[pose.x, pose.y, pose.z]}
      rotation={[0, 0, pose.rotation * RAD]}
      castShadow={!ghost}
      receiveShadow={!ghost}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onClick={(e) => {
        e.stopPropagation()
        if (e.delta < 6) select(piece.id)
      }}
      onPointerOver={() => (document.body.style.cursor = 'grab')}
      onPointerOut={() => (document.body.style.cursor = '')}
    >
      <meshPhysicalMaterial key={`${ghost}${painted}`} vertexColors={painted} transparent={ghost || piece.printed} opacity={ghost ? 0.3 : piece.printed ? 0.45 : 1} depthWrite={!ghost} color={trouble ? '#e5383b' : piece.printed ? '#8d99a8' : painted ? '#ffffff' : color} roughness={0.38} clearcoat={0.5} clearcoatRoughness={0.25} emissive={selected ? color : '#000'} emissiveIntensity={selected ? (painted ? 0.12 : 0.28) : 0} />
      {(selected || ghost) && <Edges key={String(ghost)} threshold={35} color={ghost ? color : '#ffffff'} />}
    </mesh>
  )
}

function OpenEnds() {
  const design = useStudio((s) => s.design)
  const target = useStudio((s) => s.target)
  const dragging = useStudio((s) => s.drag !== null)
  const aim = useStudio((s) => s.aim)
  const open = useMemo(() => findLinks(design.modules.map(placed)).open, [design])
  if (dragging) return null
  return open.map((o) => {
    if (o.type.endsWith('_bottom') && o.elevation < 1) return null // on the ground
    const active = target?.piece === o.piece && target.port === o.port
    const out = 16
    const spot: [number, number, number] =
      o.type.endsWith('_top') || o.type.endsWith('_bottom')
        ? [o.x + 20 * Math.sin(o.rotation * RAD), o.y - 20 * Math.cos(o.rotation * RAD), o.elevation + (o.type.endsWith('_top') ? out : -out)]
        : [o.x + out * Math.cos(o.rotation * RAD), o.y + out * Math.sin(o.rotation * RAD), o.elevation + (o.type === 'track' ? DECK + 6 : 20)]
    return (
      <mesh
        key={`${o.piece}.${o.port}`}
        position={spot}
        onClick={(e) => {
          e.stopPropagation()
          if (e.delta < 6) aim({ piece: o.piece, port: o.port })
        }}
        onPointerOver={() => (document.body.style.cursor = 'pointer')}
        onPointerOut={() => (document.body.style.cursor = '')}
      >
        <sphereGeometry args={[active ? 10 : 7, 24, 16]} />
        <meshStandardMaterial color={active ? '#ff6b2c' : '#ffffff'} emissive={active ? '#ff6b2c' : '#8d99a8'} emissiveIntensity={0.4} />
      </mesh>
    )
  })
}

// The I-shaped connector key, as in engine/mcs.ts.
const KEY = new ExtrudeGeometry(
  new Shape(([[-10, -7.5], [-5, -7.5], [-5, -4], [5, -4], [5, -7.5], [10, -7.5], [10, 7.5], [5, 7.5], [5, 4], [-5, 4], [-5, 7.5], [-10, 7.5]] as const).map(([x, y]) => new Vector2(x, y))),
  { depth: 1.9, bevelEnabled: false },
)

// A built-in hook, from just inside its own piece to its tip, as in engine/mcs.ts.
const HOOK = new ExtrudeGeometry(
  new Shape(([[-1, -4], [5, -4], [5, -7.5], [10, -7.5], [10, 7.5], [5, 7.5], [5, 4], [-1, 4]] as const).map(([x, y]) => new Vector2(x, y))),
  { depth: 1, bevelEnabled: false },
)

/** One connector part in orange, seen through the pieces. */
function Connector({ geometry, lies = 0, height = 1 }: { geometry: BufferGeometry; lies?: number; height?: number }) {
  return (
    <mesh geometry={geometry} scale={[1, 1, height]} rotation={[0, 0, lies === 2 ? Math.PI / 2 : 0]} renderOrder={5} raycast={() => null}>
      <meshBasicMaterial color="#ff6b2c" depthTest={false} transparent />
      <Edges threshold={20} color="#8f2f05" renderOrder={6} raycast={() => null}>
        <lineBasicMaterial color="#8f2f05" depthTest={false} transparent />
      </Edges>
    </mesh>
  )
}

/** Every joint: the hooks that are part of the pieces, and the loose keys of garages and older tracks. */
function Joints() {
  const keys = useStudio((s) => s.summary?.keys)
  const hooks = useStudio((s) => s.summary?.hooks)
  const dragging = useStudio((s) => s.drag !== null)
  if (dragging) return null
  return (
    <>
      {hooks?.map(([x, y, turn, low, high], i) => (
        <group key={`h${i}`} position={[x, y, low]} rotation={[0, 0, turn * RAD]}>
          <group position={[0, 10, 0]}>
            <Connector geometry={HOOK} height={high - low} />
          </group>
        </group>
      ))}
      {keys?.map(([x, y, z, turn, lies], i) => (
        <group key={i} position={[x, y, z]} rotation={[0, 0, turn * RAD]}>
          <group rotation={lies ? [Math.PI / 2, 0, 0] : [0, 0, 0]}>
            <Connector geometry={KEY} lies={lies} />
          </group>
        </group>
      ))}
    </>
  )
}

/** Light from all around, as in a photo studio, so that plastic shines. */
function Studio({ dark }: { dark: boolean }) {
  const { gl, scene, invalidate } = useThree()
  useEffect(() => {
    const maker = new PMREMGenerator(gl)
    const room = new RoomEnvironment()
    const { texture } = maker.fromScene(room, 0.03)
    room.dispose()
    maker.dispose()
    scene.environment = texture
    invalidate()
    return () => {
      scene.environment = null
      texture.dispose()
    }
  }, [gl, scene, invalidate])
  useEffect(() => {
    scene.environmentIntensity = dark ? 0.4 : 0.45
    invalidate()
  }, [scene, dark, invalidate])
  return null
}

/** Red markers where two ends touch but don't match. */
function BadJoints() {
  const summary = useStudio((s) => s.summary)
  const modules = useStudio((s) => s.design.modules)
  const spots = useMemo(() => {
    const bad = summary?.issues.filter((i) => i.code === 'incompatible_connection') ?? []
    if (!bad.length) return []
    const byId = new Map(modules.map((m) => [m.id, m]))
    return findLinks(modules.map(placed)).links.flatMap(([a, b]) => {
      if (!bad.some((i) => i.modules.includes(a.piece) && i.modules.includes(b.piece))) return []
      const host = placed(byId.get(a.piece)!)
      return [toWorld(host, host.ports.find((p) => p.id === a.port)!)]
    })
  }, [summary, modules])
  return spots.map((s, i) => (
    <mesh key={i} position={[s.x, s.y, s.elevation + 45]} rotation={[-Math.PI / 2, 0, 0]}>
      <coneGeometry args={[9, 24, 24]} />
      <meshStandardMaterial color="#e5383b" emissive="#e5383b" emissiveIntensity={0.5} />
    </mesh>
  ))
}

/** Where the person's car is drawn to show the scale: see Car.tsx. */
function parkCar(modules: Piece[], templates: Template[], car: Design['vehicle']): { piece: Piece | null; spots: Spot[] } {
  for (const piece of modules) {
    const t = templates.find((x) => x.model_id === piece.template_id)
    const box = shapeOf(piece)?.geometry
    if (!t || !box) continue
    if (!box.boundingBox) box.computeBoundingBox()
    const spots = carSpots(piece, t, car, box.boundingBox!.max.x)
    if (spots.length) return { piece, spots }
  }
  // No straight piece to stand on: park beside the track.
  const y = modules.length ? Math.min(...modules.map((m) => m.pose.y)) - 100 : 0
  return { piece: null, spots: [{ x: 0, y, z: 0, rotation: 0 }] }
}

function ScaleCar({ dark }: { dark: boolean }) {
  const modules = useStudio((s) => s.design.modules)
  const car = useStudio((s) => s.design.vehicle)
  const templates = useStudio((s) => s.templates)
  const drag = useStudio((s) => s.drag)
  const host = useMemo(() => parkCar(modules, templates, car), [modules, car, templates])
  const pose = host.piece && (drag?.id === host.piece.id ? drag.pose : host.piece.pose)
  return (
    <group position={pose ? [pose.x, pose.y, pose.z] : [0, 0, 0]} rotation={[0, 0, (pose?.rotation ?? 0) * RAD]}>
      {host.spots.map((at, i) => (
        <BlueprintCar key={i} car={car} at={at} dark={dark} label={i === host.spots.length - 1} />
      ))}
    </group>
  )
}

function FitView({ car }: { car: boolean }) {
  const signal = useStudio((s) => s.fitView)
  const { camera, controls, invalidate, size } = useThree()
  useEffect(() => {
    const { templates, design } = useStudio.getState()
    // Look at garages and towers from the front, at tracks from above, and lower if they have buildings.
    const upright = design.modules.length > 0 && design.modules.every((m) => isBuilding(templates.find((t) => t.model_id === m.template_id)))
    const tall = design.modules.some((m) => templates.find((t) => t.model_id === m.template_id)?.group === 'Drive-through buildings')
    const box = new Box3()
    for (const m of design.modules) {
      const shape = shapeOf(m)
      if (!shape) continue
      const g = shape.geometry
      if (!g.boundingBox) g.computeBoundingBox()
      const { min, max } = g.boundingBox!
      for (const x of [min.x, max.x])
        for (const y of [min.y, max.y]) {
          const w = toWorld(placed(m), { id: '', x, y, rotation: 0, elevation: 0, type: '' })
          box.expandByPoint(new Vector3(w.x, m.pose.z, -w.y)).expandByPoint(new Vector3(w.x, max.z + m.pose.z, -w.y))
        }
    }
    if (car && !box.isEmpty()) {
      const { piece, spots } = parkCar(design.modules, templates, design.vehicle)
      const pose = piece?.pose ?? { x: 0, y: 0, z: 0, rotation: 0 }
      const r = design.vehicle.length / 2
      for (const at of spots) {
        const w = toWorld({ id: '', pose, ports: [] }, { id: '', ...at, elevation: 0, type: '' })
        box.expandByPoint(new Vector3(w.x - r, pose.z, -w.y - r)).expandByPoint(new Vector3(w.x + r, pose.z, -w.y + r))
      }
    }
    if (box.isEmpty()) box.set(new Vector3(-150, 0, -120), new Vector3(150, 40, 120))
    const c = controls as unknown as Controls | null
    if (!c) return
    const cam = camera as PerspectiveCamera
    const centre = box.getCenter(new Vector3())
    const radius = Math.max(box.getSize(new Vector3()).length() / 2, 110)
    const narrow = Math.min(1, size.width / size.height)
    const distance = (radius / Math.sin((cam.fov * RAD) / 2) / narrow) * 0.85
    cam.position.copy(centre).add(new Vector3(0.35, upright ? 0.4 : tall ? 0.48 : 0.65, 0.75).normalize().multiplyScalar(distance))
    c.target.copy(centre)
    c.update()
    invalidate()
    // Only when asked: resizing or editing must not move the user's view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signal, controls])
  return null
}

export function Scene({ dark, car, joints }: { dark: boolean; car: boolean; joints: boolean }) {
  const modules = useStudio((s) => s.design.modules)
  const templates = useStudio((s) => s.templates)
  const summary = useStudio((s) => s.summary)
  const select = useStudio((s) => s.select)
  const group = useMemo(() => new Map(templates.map((t) => [t.model_id, t.group])), [templates])
  const trouble = useMemo(() => new Set(summary?.issues.filter((i) => i.severity === 'error').flatMap((i) => i.modules)), [summary])
  const floor = dark ? '#151b24' : '#e9edf1'

  return (
    <Canvas
      shadows="percentage"
      frameloop="demand"
      dpr={[1, 2]}
      gl={{ toneMapping: NeutralToneMapping }}
      camera={{ fov: 35, near: 5, far: 30000, position: [250, 500, 500] }}
      onPointerMissed={(e) => e.type === 'click' && select(null)}
      aria-label="3D view of your project"
    >
      <color attach="background" args={[floor]} />
      <Studio dark={dark} />
      <directionalLight
        position={[-450, 1100, 700]}
        intensity={2.3}
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-camera-left={-1200}
        shadow-camera-right={1200}
        shadow-camera-top={1200}
        shadow-camera-bottom={-1200}
        shadow-camera-far={4000}
        shadow-radius={4}
        shadow-normalBias={1.5}
      />
      <mesh position={[0, -0.7, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow raycast={() => null}>
        <planeGeometry args={[6000, 6000]} />
        <shadowMaterial opacity={dark ? 0.45 : 0.2} />
      </mesh>
      <Grid
        position={[0, -0.6, 0]}
        infiniteGrid
        cellSize={10}
        sectionSize={100}
        cellThickness={0.5}
        sectionThickness={1}
        cellColor={dark ? '#26303d' : '#d5dce3'}
        sectionColor={dark ? '#3a4757' : '#b9c4cf'}
        fadeDistance={4000}
        fadeStrength={2}
      />
      <group rotation={[-Math.PI / 2, 0, 0]}>
        {modules.map((m) => {
          const shape = shapeOf(m)
          return (
            shape && (
              <TrackPiece key={m.id} piece={m} geometry={shape.geometry} color={GROUP_COLORS[group.get(m.template_id) ?? ''] ?? '#9aa5b1'} trouble={trouble.has(m.id)} ghost={joints} />
            )
          )
        })}
        {joints ? <Joints /> : <OpenEnds />}
        <BadJoints />
        {car && !joints && <ScaleCar dark={dark} />}
      </group>
      <OrbitControls makeDefault maxPolarAngle={joints ? Math.PI - 0.05 : Math.PI / 2 - 0.03} minDistance={80} maxDistance={8000} />
      <FitView car={car} />
    </Canvas>
  )
}
