// Geometry rules for each kind of module. Port of backend/studio/generators.py;
// the shared fixture checks that both give the same shapes and messages.

import { ApiError } from '../errors'
import { cube, extrude, outline, union, type Solid, type Vec2 } from './kernel'
import type { Structure } from './garage'
import { MCS } from './mcs'
import { Path, sweep, type Section } from './sweep'

const BASE = MCS.baseThickness
const OVERCUT = 1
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
}
export interface Info {
  radius?: number
  crest_radius?: number
  dip_radius?: number
  tunnel_side?: number
  tunnel_height?: number
}
export interface Module {
  params: P
  ports: EnginePort[]
  length: number
  body: (s0: number, s1: number) => Solid
  split: 'anywhere' | 'nowhere' | number[]
  path?: Path
  info: Info
  grid?: Structure
}

/** Same form as Python's "%g" for the sizes used in messages. */
export const g = (v: number) => String(Number(v.toPrecision(6)))
const mod360 = (d: number) => ((d % 360) + 360) % 360

const outerSection = (p: P): Section => {
  const half = p.width / 2
  const o = half + p.wall_thickness
  return (f) => {
    const left = f.z + p.wall_height
    const right = left + p.width * Math.tan(f.bank)
    return [[-o, 0], [o, 0], [o, left], [half, left], [-half, right], [-o, right]] // prettier-ignore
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
function trackBody(path: Path, p: P, outer = outerSection(p), channel = channelSection(p)) {
  const half = p.width / 2 + p.wall_thickness
  return (s0: number, s1: number) => sweep(path, outer, s0, s1, half).subtract(sweep(path, channel, s0 - OVERCUT, s1 + OVERCUT, half))
}

const deck = (p: P) => BASE + (p.elevation ?? 0)
const level = (z: number) => () => z

function portAt(path: Path, s: number, id: string, direction: string): EnginePort {
  const f = path.frame(s)
  return { id, direction, x: f.x, y: f.y, rotation: mod360((s > 0 ? f.heading : f.heading + Math.PI) / RAD), elevation: f.z - BASE, type: 'track' }
}

function twoEnded(path: Path, p: P, extra: Partial<Module> & { ends?: string } = {}): Module {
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
const smoothstep = (t: number) => {
  const c = Math.min(Math.max(t, 0), 1)
  return c * c * (3 - 2 * c)
}

const straight = (p: P) => twoEnded(new Path([[p.length, 0]], level(deck(p))), p)

function curve(p: P): Module {
  checkCurve(p, p.angle)
  const r = p.radius
  const length = r * p.angle * RAD
  const lean = (p.banking ?? 0) * RAD
  if (!lean) return twoEnded(new Path([[length, 1 / r]], level(deck(p))), p, { info: { radius: r } })
  const bank = (s: number) => Math.atan(Math.tan(lean) * smoothstep(Math.min(s, length - s) / (length * 0.35)))
  return twoEnded(new Path([[length, 1 / r]], level(deck(p)), bank, false), p, { info: { radius: r } })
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
  const path = new Path([[p.length, 0]], (s) => z0 + p.height * smoothstep(s / p.length), undefined, false)
  return twoEnded(path, p, { info: { crest_radius: p.length ** 2 / (6 * p.height) } })
}
function jump(p: P): Module {
  const z0 = deck(p)
  const h = p.height
  const slope = Math.tan(p.incline * RAD)
  const ease = Math.min(80, (2 * h) / slope)
  const length = ease + (h - (ease * slope) / 2) / slope
  const z = (s: number) => z0 + (s < ease ? (slope * s * s) / (2 * ease) : slope * (s - ease / 2))
  return twoEnded(new Path([[length, 0]], z, undefined, false), p, { ends: 'a', info: { dip_radius: ease / slope } })
}
function landing(p: P): Module {
  const z0 = deck(p)
  const slope = Math.tan(p.incline * RAD)
  const ease = p.length / 2
  const z = (s: number) => {
    const left = p.length - s
    return z0 + (left < ease ? (slope * left * left) / (2 * ease) : slope * (left - ease / 2))
  }
  return twoEnded(new Path([[p.length, 0]], z, undefined, false), p, { ends: 'b', info: { dip_radius: ease / slope } })
}
function bump(p: P, h: number): Module {
  const z0 = deck(p)
  const path = new Path([[p.length, 0]], (s) => z0 + (h * (1 - Math.cos((2 * Math.PI * s) / p.length))) / 2, undefined, false)
  return twoEnded(path, p, { info: { crest_radius: p.length ** 2 / (2 * Math.PI ** 2 * Math.abs(h)) } })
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
  return twoEnded(path, p, { body: trackBody(path, p, outer, channel), info: { tunnel_side: side, tunnel_height: p.height } })
}

const ARCH_ROOF = 5
function bridge(p: P): Module {
  const q = { ...p, elevation: p.height }
  const { length } = p
  const z = deck(q)
  const opening = p.width + 2 * p.wall_thickness + 6
  const pier = MIN_PIECE
  const count = Math.floor((length - 30 + pier) / (opening + pier))
  if (count < 1) throw new ApiError(`This bridge must be at least ${Math.ceil(opening + 30)} mm long to have an opening.`, 'length')
  const rise = opening / 2 - FLAT
  const leg = z - ARCH_ROOF - rise
  if (leg < BASE + p.wall_height) throw new ApiError(`Raise the bridge to at least ${Math.ceil(ARCH_ROOF + rise + p.wall_height)} mm so a track fits underneath.`, 'height')
  const abutment = (length - count * opening - (count - 1) * pier) / 2
  const starts = Array.from({ length: count }, (_, i) => abutment + i * (opening + pier))
  const depth = p.width + 2 * p.wall_thickness + 2 * OVERCUT
  const top = z - ARCH_ROOF
  const path = new Path([[length, 0]], level(z))
  const plain = trackBody(path, q)
  const body = (a: number, b: number) => {
    const arches = starts.map((x) => {
      const h = opening / 2
      const c = x + h
      const shape: Vec2[] = [[c - h, -OVERCUT], [c + h, -OVERCUT], [c + h, leg], [c + FLAT, top], [c - FLAT, top], [c - h, leg]] // prettier-ignore
      return extrude(outline(shape), depth).rotate([90, 0, 0]).translate([0, depth / 2, 0])
    })
    return plain(a, b).subtract(union(arches))
  }
  return twoEnded(path, q, { body, split: starts.slice(1).map((x) => x - pier / 2) })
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
  if (style === 'line') cells.push([mid - 4, -p.width / 2 + 2, 8, p.width - 4])
  else {
    const eighths = p.width / 8
    // Round halves to even, as Python does.
    const across = Math.max(4, eighths % 1 === 0.5 ? 2 * Math.round(eighths / 2) : Math.round(eighths))
    const size = p.width / across
    for (let row = 0; row < 3; row++)
      for (let col = 0; col < across; col++)
        if ((row + col) % 2 === 0) cells.push([mid + (row - 1.5) * size + 0.1, -p.width / 2 + col * size + 0.1, size - 0.2, size - 0.2])
  }
  const body = (a: number, b: number) =>
    plain(a, b).subtract(union(cells.map(([x, y, sx, sy]) => cube(sx, sy, groove + OVERCUT).translate([x, y, z - groove]))))
  return twoEnded(path, p, { body })
}

function branched(p: P, branches: [Path, (m: Solid) => Solid][], ports: EnginePort[], info: Info): Module {
  const half = p.width / 2 + p.wall_thickness
  const body = () =>
    union(branches.map(([path, turn]) => turn(sweep(path, outerSection(p), 0, path.length, half)))).subtract(
      union(branches.map(([path, turn]) => turn(sweep(path, channelSection(p), -OVERCUT, path.length + OVERCUT, half)))),
    )
  return { params: p, ports, length: Math.max(...branches.map(([b]) => b.length)), body, split: 'nowhere', info }
}
const same = (m: Solid) => m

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
  return branched(p, [[left, same], [right, same]], ports, { radius: r }) // prettier-ignore
}

function crossroad(p: P): Module {
  const { length, elevation } = p
  const smallest = Math.ceil(p.width + 2 * p.wall_thickness + MIN_PIECE)
  if (length < smallest) throw new ApiError(`This crossroad must be at least ${smallest} mm long.`, 'length')
  const path = new Path([[length, 0]], level(deck(p)))
  const port = (id: string, x: number, y: number, rotation: number) => ({ id, direction: 'both', x, y, rotation, elevation, type: 'track' })
  const half = length / 2
  const turn = (m: Solid) => m.rotate([0, 0, 90]).translate([half, -half, 0])
  return branched(p, [[path, same], [path, turn]], [port('a', 0, 0, 180), port('b', length, 0, 0), port('left', half, half, 90), port('right', half, -half, 270)], {}) // prettier-ignore
}

export const GENERATORS: Record<string, (p: P) => Module> = {
  straight,
  curve,
  s_curve: sCurve,
  chicane,
  ramp,
  jump,
  landing,
  hill: (p) => bump(p, p.height),
  dip,
  tunnel,
  bridge,
  finish_line: finishLine,
  splitter: (p) => splitter(p, false),
  merge: (p) => splitter(p, true),
  crossroad,
}
