// Geometry rules for each kind of module. Port of backend/studio/generators.py;
// the shared fixture checks that both give the same shapes and messages.

import { ApiError } from '../errors'
import { cube, extrude, flat, fromMesh, outline, union, type Solid, type Vec2 } from './kernel'
import type { Structure } from './garage'
import { MCS } from './mcs'
import { CHORD_TOLERANCE, Path, sweep, type Section } from './sweep'

export const BASE = MCS.baseThickness
export const OVERCUT = 1
export const FLAT_END = 11 // level road at both ends of a slope, for the hook of the next piece
export const MIN_PIECE = 2 * (MCS.keyHalfLength + 3)
const RAD = Math.PI / 180

export type P = Record<string, number>
export interface EnginePort {
  id: string
  direction: string
  x: number
  y: number
  rotation: number
  elevation: number
  type: string
  width?: number | null // of the track here, if it changes along the module
}
export interface Info {
  narrowest?: number
  radius?: number
  crest_radius?: number
  dip_radius?: number
  tunnel_side?: number
  tunnel_height?: number
  canopy_height?: number
  storey_clear?: number
  bay_length?: number
  capacity?: number
  hooks?: [x: number, y: number, rotation: number, low: number, high: number][]
}
/** One part of a module that always prints as several. */
export interface Item {
  note: string
  role: string // '' for the main parts
  solid: Solid // as assembled
  flat?: Solid // as printed, if that differs
}
export type Move = [x: number, y: number, rotation: number]
export interface Module {
  params: P
  ports: EnginePort[]
  length: number
  body: (s0: number, s1: number) => Solid
  split: 'anywhere' | 'nowhere' | number[]
  path?: Path
  info: Info
  grid?: Structure
  parts?: (clearance: number) => Item[] // for a module that always prints as several
  preview?: () => [string, Solid][] // coloured bodies, to show on screen; the first has the joints
  joined?: boolean // parts() already has the joints, and only the built-in ones
  oneBase?: boolean // all ends are on the first part
  // For the road styles (themes.ts); generators.py explains them.
  roads?: [Path, Move][]
  zones?: [from: number, to: number, part: number][]
  busy?: [number, number]
  eave?: number
  ridge?: number
  halfAt?: (s: number) => number
  void?: () => Solid
  // Cuts for a piece that isn't one path: a plane (normal x, y, offset), and the road joints on it (x, y, heading).
  slices?: [plane: [number, number, number], joints: [x: number, y: number, heading: number, lowered?: boolean][]][]
  hub?: Vec2
}

/** Same form as Python's "%g" for the sizes used in messages. */
export const g = (v: number) => String(Number(v.toPrecision(6)))
const mod360 = (d: number) => ((d % 360) + 360) % 360

const RAIL_STEPS = 6
/** Top of a side wall: (distance from the road, height from the top), round unless a road style needs it flat. See generators.py. */
function rail(p: P): Vec2[] {
  const t = p.wall_thickness
  const high = Math.min(t / 2, p.wall_height - 1)
  const { theme = 'plain' } = p as unknown as { theme?: string }
  if (high < 0.4 || theme !== 'plain') return [[t, 0], [0, 0]] // prettier-ignore
  return Array.from({ length: RAIL_STEPS + 1 }, (_, i) => {
    const a = (Math.PI * i) / RAIL_STEPS
    return [(t * (1 + Math.cos(a))) / 2, -high * (1 - Math.sin(a))]
  })
}
const outerSection = (p: P): Section => {
  const half = p.width / 2
  const o = half + p.wall_thickness
  const top = rail(p)
  const back = [...top].reverse()
  return (f) => {
    const left = f.z + p.wall_height
    const right = left + p.width * Math.tan(f.bank)
    return [[-o, 0], [o, 0], ...top.map(([u, z]): Vec2 => [half + u, left + z]), ...back.map(([u, z]): Vec2 => [-half - u, right + z])] // prettier-ignore
  }
}
const channelSection = (p: P): Section => {
  const half = p.width / 2
  const up = p.wall_height + OVERCUT
  return (f) => {
    const right = f.z + p.width * Math.tan(f.bank)
    return [[-half, right], [half, f.z], [half, f.z + up], [-half, right + up]] // prettier-ignore
  }
}
export function trackBody(path: Path, p: P, outer = outerSection(p), channel = channelSection(p)) {
  const half = p.width / 2 + p.wall_thickness
  return (s0: number, s1: number) => sweep(path, outer, s0, s1, half).subtract(sweep(path, channel, s0 - OVERCUT, s1 + OVERCUT, half))
}

export const deck = (p: P) => BASE + (p.elevation ?? 0)
export const level = (z: number) => () => z

function portAt(path: Path, s: number, id: string, direction: string): EnginePort {
  const f = path.frame(s)
  return { id, direction, x: f.x, y: f.y, rotation: mod360((s > 0 ? f.heading : f.heading + Math.PI) / RAD), elevation: f.z - BASE, type: 'track' }
}

export function twoEnded(path: Path, p: P, extra: Partial<Module> & { ends?: string } = {}): Module {
  const { ends = 'ab', ...rest } = extra
  const ports: EnginePort[] = []
  if (ends.includes('a')) ports.push(portAt(path, 0, 'a', 'in'))
  if (ends.includes('b')) ports.push(portAt(path, path.length, 'b', 'out'))
  return { params: p, ports, length: path.length, body: rest.body ?? trackBody(path, p), split: 'anywhere', path, info: {}, ...rest }
}

export function pocketsFitCurve(radius: number, angle: number, width: number): boolean {
  const inner = radius - width / 4 - MCS.headHalfWidth - 1
  return inner * Math.tan(Math.min(angle, Math.PI * 0.9) / 2) >= MCS.keyHalfLength + 2
}
function checkCurve(p: P, angle: number) {
  const smallest = Math.ceil(p.width / 2 + p.wall_thickness + 5)
  if (p.radius < smallest) throw new ApiError(`A ${g(p.width)} mm wide track needs a curve radius of at least ${smallest} mm.`, 'radius')
  if (!pocketsFitCurve(p.radius, angle * RAD, p.width)) throw new ApiError('This curve is too short to hold its connectors. Increase the angle or radius.', 'angle')
}
export const smoothstep = (t: number) => {
  const c = Math.min(Math.max(t, 0), 1)
  return c * c * (3 - 2 * c)
}

const straight = (p: P) => twoEnded(new Path([[p.length, 0]], level(deck(p))), p)

function widthChange(p: P): Module {
  const { length } = p
  const a = p.width / 2
  const b = p.end_width / 2
  const shortest = Math.ceil(3 * Math.abs(b - a))
  if (length < shortest) throw new ApiError(`This change of width must be at least ${shortest} mm long.`, 'length')
  const wide = (make: (q: P) => Section): Section => (f) => make({ ...p, width: 2 * (a + (b - a) * smoothstep(f.x / length)) })(f)
  const path = new Path([[length, 0]], level(deck(p)), undefined, false)
  const ports = [{ ...portAt(path, 0, 'a', 'in'), width: 2 * a }, { ...portAt(path, length, 'b', 'out'), width: 2 * b }]
  return { params: p, ports, length, body: trackBody(path, p, wide(outerSection), wide(channelSection)), split: 'anywhere', path, info: { narrowest: 2 * Math.min(a, b) }, halfAt: (s) => a + (b - a) * smoothstep(s / length) }
}

const TRAVEL = 15
const FINGER = 40
const FINGER_WIDTH = 2.8
const SLIDE_GAP = 0.2
/** Two halves with interlocking floors; see generators.py. */
function adjustable(p: P): Module {
  const { length } = p
  const half = p.width / 2 + p.wall_thickness
  const root = (length - FINGER - TRAVEL) / 2
  const edge = Math.max(FINGER_WIDTH, p.wall_thickness + SLIDE_GAP)
  let inner = Math.ceil((2 * (half - edge)) / FINGER_WIDTH - 1e-9)
  inner += 1 - (inner % 2)
  const lane = (2 * (half - edge)) / inner
  const sides = [-half - 1, ...Array.from({ length: inner + 1 }, (_, i) => -half + edge + i * lane), half + 1]
  const path = new Path([[length, 0]], level(deck(p)))
  const slab = (a: number, b: number, y0: number, y1: number) => cube(b - a, y1 - y0, 100).translate([a, y0, -1])
  const part = (plain: Solid, x0: number, x1: number, first: number, tip: number) => {
    const keep = [slab(x0, x1, -half - 1, half + 1)]
    for (let i = first; i < inner + 2; i += 2) keep.push(slab(Math.min(x0, tip), Math.max(x1, tip), sides[i] + SLIDE_GAP, sides[i + 1] - SLIDE_GAP))
    return plain.intersect(union(keep))
  }
  const halves = () => {
    const plain = trackBody(path, p)(0, length)
    return [part(plain, 0, root, 0, root + FINGER), part(plain, length - root, length, 1, length - root - FINGER)]
  }
  const parts = () => halves().map((solid, i) => ({ note: ` (part ${i + 1} of 2)`, role: '', solid }))
  return twoEnded(path, p, { body: () => union(halves()), split: 'nowhere', parts, zones: [[0, root, 0], [length - root, length, 1]] }) // prettier-ignore
}

function curve(p: P): Module {
  checkCurve(p, p.angle)
  const r = p.radius
  const length = r * p.angle * RAD
  const lean = (p.banking ?? 0) * RAD
  if (!lean) return twoEnded(new Path([[length, 1 / r]], level(deck(p))), p, { info: { radius: r } })
  const bank = (s: number) => Math.atan(Math.tan(lean) * smoothstep((Math.min(s, length - s) - FLAT_END) / Math.max(1, (length - 2 * FLAT_END) * 0.35)))
  return twoEnded(new Path([[length, 1 / r]], level(deck(p)), bank, false), p, { info: { radius: r } })
}
/** A curve that rises on its way; see generators.py. */
function climbingCurve(p: P): Module {
  checkCurve(p, p.angle)
  const r = p.radius
  const z0 = deck(p)
  const length = r * p.angle * RAD
  const run = length - 2 * FLAT_END
  if (run <= 0 || (1.5 * p.height) / run > Math.tan(25 * RAD)) throw new ApiError('This curve climbs too steeply. Lower the climb, or increase the angle or radius.', 'height')
  const side = (p as unknown as { direction: string }).direction === 'left' ? 1 : -1
  const path = new Path([[length, side / r]], (s) => z0 + p.height * smoothstep((s - FLAT_END) / run), undefined, false)
  return twoEnded(path, p, { info: { radius: r, crest_radius: run ** 2 / (6 * p.height) } })
}

const WALL_TOP = 75 * RAD
const WALL_STEPS = 12
/** A curve whose outer half rolls up into a wall; see generators.py. */
function wallCurve(p: P): Module {
  checkCurve(p, p.angle)
  const r = p.radius
  const half = p.width / 2
  const t = p.wall_thickness
  const wall = p.wall_height
  const length = r * p.angle * RAD
  const ease = Math.max(1, (length - 2 * FLAT_END) * 0.35)
  const reach = Math.max(half, (p.rise * Math.sin(WALL_TOP)) / (1 - Math.cos(WALL_TOP)))
  const path = new Path([[length, 1 / r]], level(deck(p)), undefined, false)
  const arc = (f: Parameters<Section>[0]): Vec2[] => {
    const turned = Math.atan2(Math.sin(f.heading), Math.cos(f.heading)) * r
    const s = turned >= -OVERCUT - 1 ? turned : turned + 2 * Math.PI * r
    const up = smoothstep((Math.min(s, length - s) - FLAT_END) / ease)
    const wide = half + (reach - half) * up
    const high = p.rise * up
    return Array.from({ length: WALL_STEPS + 1 }, (_, i) => {
      const a = (WALL_TOP * i) / WALL_STEPS
      return [(-wide * Math.sin(a)) / Math.sin(WALL_TOP), f.z + (high * (1 - Math.cos(a))) / (1 - Math.cos(WALL_TOP))]
    })
  }
  const top = rail(p)
  const back = [...top].reverse()
  const outer: Section = (f) => {
    const [u, z] = arc(f).at(-1)!
    return [[u - t, 0], [half + t, 0], ...top.map(([a, b]): Vec2 => [half + a, f.z + wall + b]), ...back.map(([a, b]): Vec2 => [u - a, z + wall + b])] // prettier-ignore
  }
  const channel: Section = (f) => {
    const surface = arc(f).reverse()
    const [u, z] = surface[0]
    return [...surface, [half, f.z], [half, f.z + wall + OVERCUT], [u, z + wall + OVERCUT]]
  }
  const body = (s0: number, s1: number) => sweep(path, outer, s0, s1, reach + t).subtract(sweep(path, channel, s0 - OVERCUT, s1 + OVERCUT, reach + t))
  return twoEnded(path, p, { body, info: { radius: r } })
}
function sCurve(p: P): Module {
  checkCurve(p, p.angle)
  const r = p.radius
  const arc = r * p.angle * RAD
  return twoEnded(new Path([[arc, 1 / r], [arc, -1 / r]], level(deck(p))), p, { info: { radius: r } }) // prettier-ignore
}
function chicane(p: P): Module {
  const a = p.angle * RAD
  const r = p.length / (4 * Math.sin(a))
  try {
    checkCurve({ ...p, radius: r }, p.angle * 2)
  } catch {
    throw new ApiError('This chicane is too tight. Make it longer or reduce the angle.', 'length')
  }
  return twoEnded(new Path([[r * a, 1 / r], [2 * r * a, -1 / r], [r * a, 1 / r]], level(deck(p))), p, { info: { radius: r } }) // prettier-ignore
}
function ramp(p: P): Module {
  const z0 = deck(p)
  const run = p.length - 2 * FLAT_END
  const path = new Path([[p.length, 0]], (s) => z0 + p.height * smoothstep((s - FLAT_END) / run), undefined, false)
  return twoEnded(path, p, { info: { crest_radius: run ** 2 / (6 * p.height) } })
}
function jump(p: P): Module {
  const z0 = deck(p)
  const h = p.height
  const slope = Math.tan(p.incline * RAD)
  const ease = Math.min(80, (2 * h) / slope)
  const length = FLAT_END + ease + (h - (ease * slope) / 2) / slope
  const z = (at: number) => {
    const s = Math.max(0, at - FLAT_END)
    return z0 + (s < ease ? (slope * s * s) / (2 * ease) : slope * (s - ease / 2))
  }
  return twoEnded(new Path([[length, 0]], z, undefined, false), p, { ends: 'a', info: { dip_radius: ease / slope } })
}
function landing(p: P): Module {
  const z0 = deck(p)
  const slope = Math.tan(p.incline * RAD)
  const ease = (p.length - FLAT_END) / 2
  const z = (s: number) => {
    const left = Math.max(0, p.length - FLAT_END - s)
    return z0 + (left < ease ? (slope * left * left) / (2 * ease) : slope * (left - ease / 2))
  }
  return twoEnded(new Path([[p.length, 0]], z, undefined, false), p, { ends: 'b', info: { dip_radius: ease / slope } })
}
function bump(p: P, h: number): Module {
  const z0 = deck(p)
  const run = p.length - 2 * FLAT_END
  const path = new Path([[p.length, 0]], (s) => z0 + (h * (1 - Math.cos(2 * Math.PI * Math.min(Math.max((s - FLAT_END) / run, 0), 1)))) / 2, undefined, false)
  return twoEnded(path, p, { info: { crest_radius: run ** 2 / (2 * Math.PI ** 2 * Math.abs(h)) } })
}
function dip(p: P): Module {
  if (p.depth > p.elevation) throw new ApiError(`A ${g(p.depth)} mm dip has to start at least ${g(p.depth)} mm above the ground.`, 'elevation')
  return bump(p, -p.depth)
}

const FLAT = 6
function tunnel(p: P): Module {
  const half = p.width / 2
  const t = p.wall_thickness
  const side = p.height - (half - FLAT)
  if (side < p.wall_height) {
    const need = Math.ceil(p.wall_height + half - FLAT)
    throw new ApiError(`A ${g(p.width)} mm wide tunnel must be at least ${need} mm high to print without supports.`, 'height')
  }
  const slant = Math.SQRT2 - 1
  const outer: Section = (f) => {
    const o = half + t
    const eave = f.z + side + slant * t
    const top = f.z + p.height + t
    const tf = FLAT + slant * t
    return [[-o, 0], [o, 0], [o, eave], [tf, top], [-tf, top], [-o, eave]] // prettier-ignore
  }
  const channel: Section = (f) => [[-half, f.z], [half, f.z], [half, f.z + side], [FLAT, f.z + p.height], [-FLAT, f.z + p.height], [-half, f.z + side]] // prettier-ignore
  const path = new Path([[p.length, 0]], level(deck(p)))
  return twoEnded(path, p, { body: trackBody(path, p, outer, channel), info: { tunnel_side: side, tunnel_height: p.height }, eave: side + slant * t, ridge: p.height + t })
}

const ARCH_ROOF = 5
function bridge(p: P, most = 99): Module {
  const q = { ...p, elevation: p.height }
  const { length } = p
  const z = deck(q)
  const opening = p.width + 2 * p.wall_thickness + 6
  const pier = MIN_PIECE
  const count = Math.min(most, Math.floor((length - 30 + pier) / (opening + pier)))
  if (count < 1) throw new ApiError(`This bridge must be at least ${Math.ceil(opening + 30)} mm long to have an opening.`, 'length')
  const rise = opening / 2 - FLAT
  const leg = z - ARCH_ROOF - rise
  if (leg < BASE + p.wall_height) throw new ApiError(`Raise the bridge to at least ${Math.ceil(ARCH_ROOF + rise + p.wall_height)} mm so a track fits underneath.`, 'height')
  const abutment = (length - count * opening - (count - 1) * pier) / 2
  const starts = Array.from({ length: count }, (_, i) => abutment + i * (opening + pier))
  const depth = p.width + 2 * p.wall_thickness + 8
  const top = z - ARCH_ROOF
  const path = new Path([[length, 0]], level(z))
  const plain = trackBody(path, q)
  const arches = () =>
    union(starts.map((x) => {
      const h = opening / 2
      const c = x + h
      const shape: Vec2[] = [[c - h, -OVERCUT], [c + h, -OVERCUT], [c + h, leg], [c + FLAT, top], [c - FLAT, top], [c - h, leg]] // prettier-ignore
      return extrude(outline(shape), depth).rotate([90, 0, 0]).translate([0, depth / 2, 0])
    }))
  const body = (a: number, b: number) => plain(a, b).subtract(arches())
  return twoEnded(path, q, { body, split: starts.slice(1).map((x) => x - pier / 2), void: arches })
}

function finishLine(p: P): Module {
  const path = new Path([[p.length, 0]], level(deck(p)))
  const plain = trackBody(path, p)
  const style = (p as unknown as { decoration: string }).decoration
  if (style === 'none') return twoEnded(path, p, { body: plain })
  const groove = 0.4
  const z = deck(p)
  const mid = p.length / 2
  const cells: [number, number, number, number][] = []
  let reach = 7
  if (style === 'line') cells.push([mid - 4, -p.width / 2 + 2, 8, p.width - 4])
  else {
    const eighths = p.width / 8
    // Round halves to even, as Python does.
    const across = Math.max(4, eighths % 1 === 0.5 ? 2 * Math.round(eighths / 2) : Math.round(eighths))
    const size = p.width / across
    reach = 1.5 * size + 3
    for (let row = 0; row < 3; row++)
      for (let col = 0; col < across; col++)
        if ((row + col) % 2 === 0) cells.push([mid + (row - 1.5) * size + 0.1, -p.width / 2 + col * size + 0.1, size - 0.2, size - 0.2])
  }
  const body = (a: number, b: number) =>
    plain(a, b).subtract(union(cells.map(([x, y, sx, sy]) => cube(sx, sy, groove + OVERCUT).translate([x, y, z - groove]))))
  return twoEnded(path, p, { body, busy: [mid - reach, mid + reach] })
}

function branched(p: P, roads: [Path, Move][], ports: EnginePort[], info: Info): Module {
  const half = p.width / 2 + p.wall_thickness
  const all = (section: Section, over: number) => union(roads.map(([path, [x, y, turn]]) => sweep(path, section, -over, path.length + over, half).rotate([0, 0, turn]).translate([x, y, 0])))
  const body = () => all(outerSection(p), 0).subtract(all(channelSection(p), OVERCUT))
  return { params: p, ports, length: Math.max(...roads.map(([b]) => b.length)), body, split: 'nowhere', info, roads }
}

function splitter(p: P, merging: boolean): Module {
  const half = (p.angle / 2) * RAD
  const r = p.radius
  const outer = p.width / 2 + p.wall_thickness
  if (r < outer + 5) throw new ApiError(`A ${g(p.width)} mm wide track needs a curve radius of at least ${Math.ceil(outer + 5)} mm.`, 'radius')
  const apart = outer * Math.cos(half) + 2 - r * (1 - Math.cos(half))
  const run = Math.max(MIN_PIECE / 2, apart / Math.sin(half))
  const [left, right] = [1, -1].map((side) => new Path([[16, 0], [r * half, side / r], [run, 0]], level(deck(p)))) // prettier-ignore
  const [one, two] = merging ? ['out', 'in'] : ['in', 'out']
  const ports = [portAt(left, 0, 'a', one), portAt(left, left.length, 'left', two), portAt(right, right.length, 'right', two)]
  return branched(p, [[left, [0, 0, 0]], [right, [0, 0, 0]]], ports, { radius: r }) // prettier-ignore
}

function crossroad(p: P): Module {
  const { length, elevation } = p
  const smallest = Math.ceil(p.width + 2 * p.wall_thickness + MIN_PIECE)
  if (length < smallest) throw new ApiError(`This crossroad must be at least ${smallest} mm long.`, 'length')
  const path = new Path([[length, 0]], level(deck(p)))
  const port = (id: string, x: number, y: number, rotation: number) => ({ id, direction: 'both', x, y, rotation, elevation, type: 'track' })
  const half = length / 2
  return branched(p, [[path, [0, 0, 0]], [path, [half, -half, 90]]], [port('a', 0, 0, 180), port('b', length, 0, 0), port('left', half, half, 90), port('right', half, -half, 270)], {}) // prettier-ignore
}

const STEM = 10
/** A curved stretch of road, as an outline. */
function sector(x: number, y: number, r: number, half: number, a0: number, a1: number): Vec2[] {
  const n = Math.ceil((a1 - a0) / (2 * Math.acos(1 - CHORD_TOLERANCE / (r + half))))
  const edge = (q: number) => Array.from({ length: n + 1 }, (_, i): Vec2 => [x + q * Math.cos(a0 + ((a1 - a0) * i) / n), y + q * Math.sin(a0 + ((a1 - a0) * i) / n)])
  return [...edge(r + half), ...edge(r - half).reverse()]
}
function disc(r: number) {
  const n = 4 * Math.ceil(Math.PI / Math.acos(1 - CHORD_TOLERANCE / r) / 4)
  return flat([Array.from({ length: n }, (_, i): Vec2 => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)])])
}

/** A round rail along an outline. The edge is given as (distance to the outside, height). */
function tube(line: Vec2[][], edge: Vec2[]): Solid {
  const [right, low] = edge[0]
  const profile: Vec2[] = [[edge.at(-1)![0], low - 0.5], [right, low - 0.5], ...edge] // prettier-ignore
  const n = profile.length
  return union(
    line.map((loop) => {
      const m = loop.length
      const points = loop.flatMap(([x, y], k) => {
        const [ax, ay] = loop[(k + m - 1) % m]
        const [bx, by] = loop[(k + 1) % m]
        const a = Math.hypot(x - ax, y - ay)
        const b = Math.hypot(bx - x, by - y)
        const nx = (y - ay) / a + (by - y) / b
        const ny = -(x - ax) / a - (bx - x) / b
        const s = 2 / Math.max(nx * nx + ny * ny, 2) // so that the sides stay parallel to the line
        return profile.flatMap(([u, h]) => [x + u * nx * s, y + u * ny * s, h])
      })
      const tris: number[] = []
      for (let k = 0; k < m; k++) {
        const i = k * n
        const j = ((k + 1) % m) * n
        for (let a = 0; a < n; a++) {
          const b = (a + 1) % n
          tris.push(i + a, j + a, j + b, i + a, j + b, i + b)
        }
      }
      return fromMesh(new Float64Array(points), tris)
    }),
  )
}

/** A round road with ends (name, degrees) that curve into it both ways; see generators.py. */
function ring(p: P, ends: [string, number][], closed: boolean): Module {
  const r = p.radius
  const half = p.width / 2
  const t = p.wall_thickness
  const z = deck(p)
  const smallest = Math.ceil(half + t + 5)
  if (r < smallest) throw new ApiError(`A ${g(p.width)} mm wide track needs a curve radius of at least ${smallest} mm.`, 'radius')
  const turn = Math.max(half + t + 6, (r * 2) / 3)
  const far = Math.sqrt((r + turn) ** 2 - turn ** 2)
  const size = far + STEM
  const meet = Math.asin(turn / (r + turn))
  const body = () => {
    const roads = ends.flatMap(([, angle]) => {
      const [c, s] = [Math.cos(angle * RAD), Math.sin(angle * RAD)]
      const shapes: Vec2[][] = [
        [[far - 1, -half], [size + 3, -half], [size + 3, half], [far - 1, half]], // prettier-ignore
        sector(far, turn, turn, half, Math.PI + meet, Math.PI * 1.5),
        sector(far, -turn, turn, half, Math.PI / 2, Math.PI - meet),
      ]
      if (!closed) shapes.push(sector(0, 0, r, half, meet, 2 * Math.PI - meet))
      return shapes.map((q) => q.map(([x, y]): Vec2 => [x * c - y * s, x * s + y * c]))
    })
    let road = flat(roads)
    if (closed) road = road.add(disc(r + half)).subtract(disc(r - half))
    // No slivers of wall between roads that run close together.
    road = road.offset(t + 0.5, 'Round', 2, 48).offset(-t - 0.5, 'Round', 2, 48)
    const ground = road.offset(t, 'Round', 2, 48).intersect(outline([[-size, -size], [size, -size], [size, size], [-size, size]])) // prettier-ignore
    const top = z + p.wall_height
    const edge = rail(p)
    const low = edge[0][1]
    let solid = extrude(ground, top + low)
    if (low) {
      // The rail is a little wider than the wall: what stands out is cut off, without surfaces that almost touch.
      const line = road.offset(t / 2, 'Round', 2, 48).simplify(0.005)
      solid = solid.add(tube(line.toPolygons() as Vec2[][], edge.map(([u, h]): Vec2 => [(u - t / 2) * (1 + 0.04 / t), top + h]))).intersect(extrude(ground, top)) // prettier-ignore
    }
    return solid.subtract(extrude(road, p.wall_height + OVERCUT).translate([0, 0, z])).translate([size, 0, 0])
  }
  const ports = ends.map(([id, a]): EnginePort => ({ id, direction: 'both', x: size + size * Math.cos(a * RAD), y: size * Math.sin(a * RAD), rotation: a, elevation: p.elevation, type: 'track' }))
  const slices: NonNullable<Module['slices']> = closed
    ? [45, 135].map((a) => {
        const [c, s] = [Math.cos(a * RAD), Math.sin(a * RAD)]
        return [[-s, c, -s * size], [[size + r * c, r * s, a + 90], [size - r * c, -r * s, a + 270]]] // prettier-ignore
      })
    : [[[1, 0, size], [[size, r, 0], [size, -r, 0]]]] // prettier-ignore
  return { params: p, ports, length: 2 * size, body, split: 'nowhere', info: { radius: Math.min(r, turn) }, slices, hub: [size, 0] }
}
const block = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => cube(x1 - x0, y1 - y0, z1 - z0).translate([x0, y0, z0])
const bothWays = (id: string, x: number, y: number, rotation: number, elevation: number): EnginePort => ({ id, direction: 'both', x, y, rotation, elevation, type: 'track' })

/** Two roads that cross, one over the other, as one part. */
function overpass(p: P): Module {
  const { length, elevation: base } = p
  const over = bridge({ ...p, height: p.height + base }, 1)
  const opening = p.width + 2 * p.wall_thickness + 6
  const leg = BASE + p.height - ARCH_ROOF - (opening / 2 - FLAT)
  if (leg < BASE + p.wall_height) throw new ApiError(`Raise the upper road to at least ${Math.ceil(ARCH_ROOF + opening / 2 - FLAT + p.wall_height)} mm so cars fit underneath.`, 'height')
  const half = p.width / 2
  const outer = half + p.wall_thickness
  const at = length / 2
  const path = new Path([[length, 0]], level(deck(p)))
  const body = () =>
    union([
      over.body(0, length).rotate([0, 0, 90]).translate([at, -at, 0]),
      trackBody(path, p)(0, length),
      // Fills the gap between the walls of the lower road and the legs of the bridge.
      block(at - outer + 0.5, at + outer - 0.5, half + 1, opening / 2 + 1, 0, deck(p) + p.wall_height),
      block(at - outer + 0.5, at + outer - 0.5, -opening / 2 - 1, -half - 1, 0, deck(p) + p.wall_height),
    ])
  const ports = [bothWays('a', 0, 0, 180, base), bothWays('b', length, 0, 0, base), bothWays('left', at, at, 90, base + p.height), bothWays('right', at, -at, 270, base + p.height)]
  return { params: p, ports, length, body, split: 'nowhere', info: { tunnel_height: p.height - ARCH_ROOF, tunnel_side: leg - BASE + p.wall_thickness + 3 } }
}

const DROP = 6 // a landing starts this much lower than the take-off ends
/** A take-off and a landing with another road between them; see generators.py. */
function jumpOver(p: P): Module {
  const z0 = deck(p)
  const slope = Math.tan(p.incline * RAD)
  const half = p.width / 2
  const outer = half + p.wall_thickness
  const gap = 2 * Math.ceil(outer)
  const across = gap + 2 * STEM
  // Whole millimetres, so that the parts share a face.
  const rise = (h: number) => {
    const ease = Math.min(80, (2 * h) / slope)
    const run = ease + (h - (ease * slope) / 2) / slope
    const length = Math.ceil(FLAT_END + run)
    const z = (at: number) => {
      const s = Math.max(0, at - (length - run))
      return z0 + (s < ease ? (slope * s * s) / (2 * ease) : slope * (s - ease / 2))
    }
    return { length, ease, z }
  }
  const up = rise(p.height)
  const down = rise(p.height - DROP)
  const start = up.length + gap
  const end = start + down.length
  const middle = up.length + gap / 2
  const takeOff = new Path([[up.length, 0]], up.z, undefined, false)
  const landing = new Path([[down.length, 0]], (s) => down.z(down.length - s), undefined, false)
  const body = () => {
    const top = z0 + p.wall_height
    const walls = sweep(new Path([[across, 0]], level(z0)), outerSection(p), 0, across, outer).rotate([0, 0, 90]).translate([middle, -across / 2, 0])
    const road = union([walls, block(up.length, start, -outer, outer, 0, top)]).subtract(block(middle - half, middle + half, -across, across, z0, z0 + p.wall_height + OVERCUT))
    return union([trackBody(takeOff, p)(0, up.length), road, trackBody(landing, p)(0, down.length).translate([start, 0, 0])])
  }
  const e = p.elevation
  const ports = [{ ...bothWays('a', 0, 0, 180, e), direction: 'in' }, { ...bothWays('b', end, 0, 0, e), direction: 'out' }, bothWays('left', middle, across / 2, 90, e), bothWays('right', middle, -across / 2, 270, e)]
  const slices: Module['slices'] = [[[1, 0, up.length], [[up.length, 0, 180, true]]], [[1, 0, start], [[start, 0, 0, true]]]] // prettier-ignore
  return { params: p, ports, length: end, body, split: 'nowhere', info: { dip_radius: Math.min(up.ease, down.ease) / slope }, slices, hub: [middle, 0] }
}
const ENDS: [string, number][] = [['a', 180], ['b', 0], ['left', 90], ['right', 270]] // prettier-ignore

export const GENERATORS: Record<string, (p: P) => Module> = {
  straight,
  width_change: widthChange,
  adjustable,
  curve,
  s_curve: sCurve,
  climbing_curve: climbingCurve,
  wall_curve: wallCurve,
  roundabout: (p) => ring(p, ENDS.slice(0, p.exits), true),
  overpass,
  jump_over: jumpOver,
  turnaround: (p) => ring(p, ENDS.slice(0, 1), false),
  chicane,
  ramp,
  jump,
  landing,
  hill: (p) => bump(p, p.height),
  dip,
  tunnel,
  bridge: (p) => bridge(p),
  finish_line: finishLine,
  splitter: (p) => splitter(p, false),
  merge: (p) => splitter(p, true),
  crossroad,
}
