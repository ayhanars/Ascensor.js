// A blueprint-style stand-in for the person's own car, to show scale. It uses
// the size under "Your cars" and is only drawn: it is never in the print files.

import { Edges } from '@react-three/drei'
import { useThree } from '@react-three/fiber'
import { useEffect, useMemo } from 'react'
import { CanvasTexture, ExtrudeGeometry, Shape, SRGBColorSpace, type PerspectiveCamera } from 'three'
import type { Design, Piece, Template } from './types'
import { islandOf } from './variants'

const RAD = Math.PI / 180
const GAP = 40 // how far in front of a garage the second car stands

export interface Spot {
  x: number
  y: number
  z: number
  rotation: number // degrees, inside the piece
}

/** Where a car shows the scale of a piece best, in the piece's own coordinates. */
export function carSpots(piece: Piece, template: Template, car: Design['vehicle'], width: number): Spot[] {
  const p = piece.params as Record<string, number>
  if (template.category === 'garage') {
    const across = piece.params.parking === 'side-on'
    const reach = (across ? car.width : car.length) / 2
    const inside = { x: p.opening_width / 2 + p.wall_thickness, y: -(4 + reach + 1), z: p.wall_thickness, rotation: across ? 0 : 90 }
    return [inside, { x: width / 2, y: -(4 + p.depth + GAP + car.width / 2), z: 0, rotation: 0 }]
  }
  if (template.generator === 'road_tower') {
    // In the first bay of the top deck, nose to the wall.
    return [{ x: 10 + p.width / 2, y: -(p.width / 2 + p.bay_length - car.length / 2 - 1), z: p.turns * p.storey + 4, rotation: 90 }]
  }
  if (template.category === 'tower') {
    const inside = { x: 10 + p.bay_width / 2, y: -(2.4 + car.length / 2 + 1), z: 4, rotation: 90 }
    return [inside, { x: width / 2, y: -(p.bay_length + 6.4 + GAP + car.width / 2), z: 0, rotation: 0 }]
  }
  if (template.generator === 'giant') {
    // Next to it: inside, its name would be drawn over the building.
    const half = (p.lanes * p.width + (p.lanes + 1) * islandOf(piece.params)) / 2
    return [{ x: 60, y: -(half + GAP / 2 + car.width / 2), z: 0, rotation: 0 }]
  }
  // On the road if the piece is flat, straight and long enough.
  const lane = template.generator === 'roadhouse' ? ((1 - p.lanes) / 2) * (p.width + p.island) : 0
  if (['Straights', 'Drive-through buildings'].includes(template.group) && p.length >= car.length) return [{ x: p.length / 2, y: lane, z: (p.elevation ?? 0) + 4, rotation: 0 }]
  return []
}

function outlines({ length: l, width: w, height: h }: Design['vehicle']) {
  const wheel = Math.min(h * 0.24, l * 0.11)
  const base = wheel * 0.7
  const side = (points: [number, number][]) => new Shape().setFromPoints(points.map(([x, z]) => ({ x: (x - 0.5) * l, y: base + z * (h - base) }) as never))
  const solid = (shape: Shape, depth: number) => new ExtrudeGeometry(shape, { depth, bevelEnabled: false }).translate(0, 0, -depth / 2).rotateX(Math.PI / 2)
  const body = solid(side([[0, 0], [1, 0], [1, 0.34], [0.95, 0.44], [0.7, 0.55], [0.06, 0.58], [0, 0.45]]), w * 0.94) // prettier-ignore
  const cabin = solid(side([[0.12, 0.57], [0.7, 0.55], [0.56, 1], [0.27, 1]]), w * 0.76) // prettier-ignore
  return { body, cabin, wheel }
}

/** Text that keeps its size on screen however far away the car is. */
function Label({ text, height, dark }: { text: string; height: number; dark: boolean }) {
  const camera = useThree((s) => s.camera) as PerspectiveCamera
  const screen = useThree((s) => s.size.height)
  const { map, aspect } = useMemo(() => {
    const canvas = document.createElement('canvas')
    const c = canvas.getContext('2d')!
    const font = `500 36px ${getComputedStyle(document.body).fontFamily}`
    c.font = font
    canvas.width = Math.ceil(c.measureText(text).width) + 48
    canvas.height = 66
    c.font = font // resizing clears it
    c.fillStyle = dark ? '#1d2530' : '#ffffff'
    c.beginPath()
    c.roundRect(0, 0, canvas.width, canvas.height, 16)
    c.fill()
    c.fillStyle = dark ? '#e8edf3' : '#18212c'
    c.textBaseline = 'middle'
    c.fillText(text, 24, 35)
    const map = new CanvasTexture(canvas)
    map.colorSpace = SRGBColorSpace
    return { map, aspect: canvas.width / canvas.height }
  }, [text, dark])
  useEffect(() => () => map.dispose(), [map])
  const size = (22 / screen) * 2 * Math.tan((camera.fov * RAD) / 2) // 22 px high
  return (
    <sprite position={[0, 0, height]} scale={[size * aspect, size, 1]} renderOrder={10} raycast={() => null}>
      <spriteMaterial map={map} sizeAttenuation={false} depthTest={false} transparent toneMapped={false} />
    </sprite>
  )
}

export function BlueprintCar({ car, at, dark, label }: { car: Design['vehicle']; at: Spot; dark: boolean; label?: boolean }) {
  const { body, cabin, wheel } = useMemo(() => outlines(car), [car])
  const line = dark ? '#a9dcff' : '#0a4f96'
  const paint = <meshBasicMaterial color={dark ? '#4aa8ff' : '#2f86e0'} transparent opacity={0.28} depthWrite={false} />
  const ignore = () => null // clicks go through to the pieces
  return (
    <group position={[at.x, at.y, at.z]} rotation={[0, 0, at.rotation * RAD]}>
      {[body, cabin].map((geometry, i) => (
        <mesh key={i} geometry={geometry} raycast={ignore}>
          {paint}
          <Edges threshold={20} color={line} raycast={ignore} />
        </mesh>
      ))}
      {[-0.31, 0.31].flatMap((x) =>
        [-1, 1].map((side) => (
          <mesh key={`${x}${side}`} position={[x * car.length, side * (car.width / 2 - car.width * 0.09), wheel]} raycast={ignore}>
            <cylinderGeometry args={[wheel, wheel, car.width * 0.18, 20]} />
            {paint}
            <Edges threshold={30} color={line} raycast={ignore} />
          </mesh>
        )),
      )}
      {label && <Label text={`Your car: ${car.length} × ${car.width} × ${car.height} mm`} height={car.height + 14} dark={dark} />}
    </group>
  )
}
