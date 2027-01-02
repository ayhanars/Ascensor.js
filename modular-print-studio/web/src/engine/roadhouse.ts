// Buildings that stand over the road. Port of backend/studio/roadhouse.py,
// which explains the rules.

import type { CrossSection } from 'manifold-3d'
import ART_FILE from '../../../backend/studio/art.json'
import { ApiError } from '../errors'
import type { Params } from '../types'
import { BASE, g, type EnginePort, type Item, type Module, type P } from './generators'
import { box, cube, cylinder, extrude, flat, hull, outline, union, type Solid, type Vec2 } from './kernel'

export type Shape = (string | number | number[])[]
/** A face for gate.ts. */
export interface Gate {
  clear: number
  opening: Shape
  layers: { color: string; low: number; high: number; round?: number; inside?: number; add: Shape[]; cut?: Shape[] }[]
}
interface Art {
  font: Record<string, number[][][]>
  toppers: Record<string, { color: string; add: Shape[]; cut: Shape[] }[]>
  decor: Record<string, { pitch: number; shapes: Shape[] }>
  crests: Record<string, number[][]>
  gates: Record<string, Gate>
}
export const ART = ART_FILE as unknown as Art
export const NOMINAL_GAP = 0.2
const ISLAND = 8
const CORNER = 12
const INSET = 3
const WALL = 2.4
const GROOVE = 4
const STEP = 1.4
const STEP_DEPTH = 2
const SIGN_BAND = 19
const SIGN_HEIGHT = 7.5
const STOREY = 34
const DOOR_TOP = 7
const BEND = 18
const TIP = 6
const POST = 8
const PEG = 5
const PEG_HEIGHT = 4.5
const SOCKET = 5
const CANOPY = 16
const RELIEF = 0.8
const FLARE = 1.6
const UNIT_MIN = 0.8
const UNIT_MAX = 1.35
const SLANT = 0.18
const PLATE = 4
const TONGUE = 16
const TONGUE_DEPTH = 8

type Body = [tone: string, solid: Solid]
type Level = [halfX: number, halfY: number, radius: number, z: number]
const RAD = Math.PI / 180
const range = (n: number) => Array.from({ length: n }, (_, i) => i)

export const block = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => cube(x1 - x0, y1 - y0, z1 - z0).translate([x0, y0, z0])
/** An outline in x and z, extended from y0 to y1. */
export const alongY = (points: Vec2[], y0: number, y1: number) => extrude(outline(points), y1 - y0).rotate([90, 0, 0]).translate([0, y1, 0])
/** An outline in y and z, extended from x0 to x1. */
export const alongX = (points: Vec2[], x0: number, x1: number) => extrude(outline(points), x1 - x0).rotate([90, 0, 90]).translate([x0, 0, 0])

/** A rectangle with round corners. */
export function round(x0: number, y0: number, x1: number, y1: number, r: number): Vec2[] {
  if (r <= 0) return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] // prettier-ignore
  const corners = [[x1 - r, y0 + r, -90], [x1 - r, y1 - r, 0], [x0 + r, y1 - r, 90], [x0 + r, y0 + r, 180]] // prettier-ignore
  return corners.flatMap(([cx, cy, a]) => range(9).map((k): Vec2 => [cx + r * Math.cos((a + 11.25 * k) * RAD), cy + r * Math.sin((a + 11.25 * k) * RAD)]))
}
/** A block around the origin with round corners. */
export const slab = (hx: number, hy: number, r: number, z0: number, z1: number) => extrude(outline(round(-hx, -hy, hx, hy, r)), z1 - z0).translate([0, 0, z0])
/** The hull of round rectangles. */
const layers = (levels: Level[]) => hull(levels.flatMap(([hx, hy, r, z]) => round(-hx, -hy, hx, hy, r).map(([x, y]): [number, number, number] => [x, y, z])))

/** A smooth closed line through points. Those marked with a 1 stay sharp. */
export function curve(knots: number[][]): Vec2[] {
  const n = knots.length
  return knots.flatMap((a, i): Vec2[] => {
    const z = knots[(i + n - 1) % n]
    const b = knots[(i + 1) % n]
    const c = knots[(i + 2) % n]
    if (a.length > 2 && b.length > 2) return [[a[0], a[1]]]
    return range(6).map((k) => {
      const t = k / 6
      const at = (d: 0 | 1) => {
        const m0 = a.length > 2 ? b[d] - a[d] : (b[d] - z[d]) / 2
        const m1 = b.length > 2 ? b[d] - a[d] : (c[d] - a[d]) / 2
        return (2 * t ** 3 - 3 * t ** 2 + 1) * a[d] + (t ** 3 - 2 * t ** 2 + t) * m0 + (3 * t ** 2 - 2 * t ** 3) * b[d] + (t ** 3 - t ** 2) * m1
      }
      return [at(0), at(1)]
    })
  })
}
export function drawn([kind, ...rest]: Shape): Vec2[] {
  if (kind === 'curve') return curve(rest as number[][])
  const [x, y, r, inner, tips] = rest as number[]
  if (kind === 'box') return round(x, y, r, inner, tips)
  if (kind === 'circle') return range(32).map((k) => [x + r * Math.cos(11.25 * k * RAD), y + r * Math.sin(11.25 * k * RAD)])
  return range(2 * tips).map((k) => [x + (k % 2 ? inner : r) * Math.sin((Math.PI * k) / tips), y + (k % 2 ? inner : r) * Math.cos((Math.PI * k) / tips)])
}

/** Replaces a corner by an arc. */
function bend([x, y]: Vec2, before: Vec2, after: Vec2, r: number): Vec2[] {
  const [[ax, ay], [bx, by]] = [before, after].map(([px, py]) => {
    const n = Math.hypot(px - x, py - y)
    return [(px - x) / n, (py - y) / n]
  })
  const half = Math.acos(Math.max(-1, Math.min(1, ax * bx + ay * by))) / 2
  const reach = r / Math.tan(half)
  const n = Math.hypot(ax + bx, ay + by)
  const cx = x + (((ax + bx) / n) * r) / Math.sin(half)
  const cy = y + (((ay + by) / n) * r) / Math.sin(half)
  const a = Math.atan2(y + ay * reach - cy, x + ax * reach - cx)
  const b = Math.atan2(y + by * reach - cy, x + bx * reach - cx)
  const full = 2 * Math.PI
  const turn = ((((b - a + Math.PI) % full) + full) % full) - Math.PI
  return range(7).map((k) => [cx + r * Math.cos(a + (turn * k) / 6), cy + r * Math.sin(a + (turn * k) / 6)])
}

function door(u: number, width: number, top: number, grow = 0): Vec2[] {
  const h = width / 2
  const c = h - DOOR_TOP
  const corners: Vec2[] = [[-h, 0], [-h, top - c], [-DOOR_TOP, top], [DOOR_TOP, top]] // prettier-ignore
  const radius = Math.min(BEND, 0.95 * c * Math.sqrt(2) - 2.5)
  const left = [corners[0], ...bend(corners[1], corners[0], corners[2], radius), ...bend(corners[2], corners[1], corners[3], TIP)]
  const half = left.map(([x, y]): Vec2 => (grow ? [x - grow * (x < -DOOR_TOP ? 1 : -x / DOOR_TOP), y + grow * (y > top - c - 4 && y !== 0 ? (y - top + c + 4) / (c + 4) : 0)] : [x, y]))
  return [...half.map(([x, y]): Vec2 => [u + x, y]), ...half.reverse().map(([x, y]): Vec2 => [u - x, y])]
}
function pane(u: number, z: number, style: string, e = 0): Vec2[] {
  if (style === 'round') return drawn(['circle', u, z, 6 + e])
  if (style === 'tall') return [[u - 4 - e, z - 9 - e], [u + 4 + e, z - 9 - e], [u + 4 + e, z + 5], [u + 2.8 + e, z + 7.6 + e / 2], [u + 1, z + 9 + e], [u - 1, z + 9 + e], [u - 2.8 - e, z + 7.6 + e / 2], [u - 4 - e, z + 5]] // prettier-ignore
  if (style === 'slanted') return [[u - 6.5 - e, z - 5.5 - e], [u + 3 + e, z - 5.5 - e], [u + 6.5 + e, z + 5.5 + e], [u - 3 - e, z + 5.5 + e]] // prettier-ignore
  return round(u - 5 - e, z - 6 - e, u + 5 + e, z + 6 + e, 2 + e)
}
function spread(start: number, end: number, pitch: number): number[] {
  const n = Math.max(0, Math.floor((end - start) / pitch + 1e-9))
  return range(n).map((i) => start + ((end - start) * (i + 0.5)) / n)
}

function letters(text: string, room: number): { shape: () => CrossSection; wide: number } {
  for (const c of text) if (!(c in ART.font)) throw new ApiError("Signs can use A to Z, 0 to 9, spaces and & - . ! '", 'sign')
  const unit = Math.min(UNIT_MAX, room / (6 * text.length))
  if (unit < UNIT_MIN) throw new ApiError(`This sign has room for ${Math.floor(room / UNIT_MIN / 6)} letters. Use a shorter name or a longer building.`, 'sign')
  // Made again for each use, as shapes don't outlive a build.
  return { shape: () => flat(strokesOf(text, unit)), wide: 6 * text.length * unit }
}
/** Every stroke of some words around the origin. Capitals are 6 units high. */
export function strokesOf(text: string, unit: number): Vec2[][] {
  const r = 0.65 * unit
  return [...text].flatMap((c, i) =>
    ART.font[c].flatMap((line) => {
      const spots = line.map(([x, y]): Vec2 => [(6 * i - 3 * text.length + 1 + x + SLANT * (y - 3)) * unit, (y - 3) * unit])
      return spots.slice(1).map(([bx, by], k): Vec2[] => {
        const [ax, ay] = spots[k]
        const a = Math.atan2(by - ay, bx - ax)
        const cap = (x: number, y: number, turn: number) => range(7).map((j): Vec2 => [x + r * Math.cos(a + turn + (Math.PI * j) / 6), y + r * Math.sin(a + turn + (Math.PI * j) / 6)])
        return [...cap(bx, by, -Math.PI / 2), ...cap(ax, ay, Math.PI / 2)]
      })
    }),
  )
}

/** A figure lying on its back, one body per colour. Its tongue points to -y. */
function figure(name: string, size: number): Body[] {
  const at = (s: Shape) => drawn(s).map(([x, y]): Vec2 => [x * size, y * size])
  return ART.toppers[name].map((layer, i) => {
    const tongue = i ? [] : [round(-TONGUE / 2, -0.3 - TONGUE_DEPTH, TONGUE / 2, 6, 1)]
    let shape = flat([...layer.add.map(at), ...tongue])
    if (layer.cut.length) shape = shape.subtract(flat(layer.cut.map(at)))
    const low = i ? PLATE - 0.3 : 0
    return [layer.color, extrude(shape, PLATE + i - low).translate([0, 0, low])]
  })
}

function roofShape(style: string, w: number, d: number, r: number): Solid {
  const t = STEP_DEPTH
  const hx = w / 2
  const hy = d / 2
  let body: Solid
  if (style === 'rounded') {
    const inset = 0.3 * Math.min(w, d)
    const rise = Math.min(22, 0.28 * Math.min(w, d))
    const dome = range(8).map((k): Level => {
      const a = (90 * k * RAD) / 7
      const e = inset * (1 - Math.cos(a))
      return [hx - e, hy - e, r + 0.3 * e, t + rise * Math.sin(a)]
    })
    return layers([[hx, hy, r, 0], ...dome])
  }
  if (style === 'stepped') return union(range(4).map((k) => slab(hx - 7 * k, hy - 7 * k, r + k, 0, t + 5 * k)))
  if (style === 'gable') {
    const top = t + Math.min(24, 0.35 * d)
    body = alongX([[-hy, 0], [hy, 0], [hy, t], [3, top], [-3, top], [-hy, t]], -hx, hx) // prettier-ignore
  } else if (style === 'barrel') {
    const rise = Math.min(24, 0.3 * d)
    const arc = range(25).map((k): Vec2 => [hy * Math.cos((Math.PI * k) / 24), t + rise * Math.sin((Math.PI * k) / 24)])
    body = alongX([[-hy, 0], [hy, 0], ...arc], -hx, hx)
  } else if (style === 'sawtooth') {
    const n = Math.max(2, Math.floor(w / 28 + 0.5))
    const teeth = range(n).reverse().flatMap((i): Vec2[] => [[((i + 1) * w) / n - hx, t + 9], [((i + 0.93) * w) / n - hx, t + 10], [(i * w) / n - hx, t]]) // prettier-ignore
    body = alongY([[-hx, 0], [hx, 0], ...teeth], -hy, hy)
  } else if (style === 'hip') {
    const half = Math.min(w, d) / 2
    return layers([[hx, hy, r, 0], [hx, hy, r, t], [hx - half + 4, hy - half + 4, 3, t + Math.min(20, 0.35 * Math.min(w, d))]])
  } else {
    const vent = (x: number, y: number) => layers([[6, 4.5, 2, 0], [6, 4.5, 2, t + 5], [5, 3.5, 1.5, t + 6]]).translate([x, y, 0])
    return union([slab(hx, hy, r, 0, t), ...[-0.33, 0.33].flatMap((x) => [-0.25, 0.25].map((y) => vent(x * w, y * d)))])
  }
  return body.intersect(slab(hx, hy, r, -1, 99))
}

/** Cutter for the slot that holds a topper, open at z = 0. */
function slotFor(gap: number): Solid {
  const x = TONGUE / 2 + gap
  const y = PLATE / 2 + gap
  return block(-x, -y, -TONGUE_DEPTH - 0.5, x, y, 1)
}

const SIDES: Record<string, number[]> = { none: [], left: [1], right: [-1], both: [1, -1] }

export function roadhouse(p: P): Module {
  const look = p as unknown as Params
  const { length, width, lanes, island, clear_height: clear, upstairs } = p
  const text = String(look.sign).trim().toUpperCase()
  const decor = String(look.decor)
  const topperName = String(look.topper)
  const hall = look.building === 'hall'
  const half = (lanes * width + (lanes + 1) * island) / 2
  const sides = SIDES[String(look.side_roads)]
  if (sides.length && length < width + 56) throw new ApiError(`With side roads this building must be at least ${Math.ceil(width + 56)} mm long.`, 'length')
  const doorSide = clear - (width / 2 - DOOR_TOP)
  if (hall && doorSide < ISLAND + 2)
    throw new ApiError(`Doors ${g(width)} mm wide must be at least ${Math.ceil(width / 2 - DOOR_TOP + ISLAND + 2)} mm high to print without supports.`, 'clear_height')
  const corner = Math.min(CORNER, island - 3)
  const name = text ? letters(text, length - 2 * INSET - 2 * corner + 2) : null

  // Everything is built around the middle and moved into place at the end.
  const long = length / 2
  const pitch = width + island
  const centres = range(lanes).map((i) => (i - (lanes - 1) / 2) * pitch)
  const ground = BASE + ISLAND
  const ceiling = BASE + clear
  const top = ceiling + SIGN_BAND + upstairs * STOREY
  const port = (id: string, x: number, y: number, rotation: number): EnginePort => ({ id, direction: 'both', x, y, rotation, elevation: 0, type: 'track' })
  const ports = centres.flatMap((y, i) => [port(`a${i ? i + 1 : ''}`, 0, y, 180), port(`b${i ? i + 1 : ''}`, length, y, 0)])
  for (const side of sides) ports.push(port(side > 0 ? 'left' : 'right', long, side * half, side > 0 ? 90 : 270))
  const posts = hall ? [] : [11 - long, long - 11].flatMap((x) => range(lanes + 1).map((i): Vec2 => [x, -half + island / 2 + i * pitch]))
  const wx = long - INSET
  const wy = half - INSET
  const wr = corner - INSET
  const cx = long - 1
  const cy = half - 1
  const size = Math.min(1.5, Math.max(1, length / 100)) // of the topper
  const place = (m: Solid) => m.translate([long, 0, 0])

  /** Places along an island that leave its side road open. */
  const free = (start: number, end: number, every: number, side: number) => {
    if (!sides.includes(side)) return spread(start, end, every)
    const gap = width / 2 + 5
    return [...spread(start, -gap, every), ...spread(gap, end, every)]
  }
  /** A shape on a wall: turn 0 is the front, 90 the far end, 180 the back. */
  const raised = (shape: CrossSection, turn: number, wall: number, out = RELIEF) =>
    extrude(shape, out + 0.3).rotate([90, 0, 0]).translate([0, 0.3 - wall, 0]).rotate([0, 0, turn]) // prettier-ignore

  const equipment = () => {
    const out: Solid[] = []
    const z = BASE + ISLAND - 1
    const end = long - 19
    const places: Vec2[] = lanes === 2 ? [[0, 0]] : [1, -1].map((s) => [s, s * (half - island + (island - INSET - WALL) / 2)])
    for (const [side, y] of places) {
      const add = (m: Solid, x: number, up = 0) => out.push(m.translate([x, y, z + up]))
      if (look.equipment === 'pumps')
        for (const x of free(-end, end, 22, side)) {
          add(slab(4.5, 3.5, 2, 0, 3), x)
          add(layers([[3.6, 2.8, 1.8, 0], [3.6, 2.8, 1.8, 13], [2, 1.6, 1.5, 15]]), x) // prettier-ignore
          const ball = [-45, -20, 0, 20, 40, 60, 80].map((a): Level => {
            const r = 3.2 * Math.cos(a * RAD)
            return [r, r, r, 18.5 + 3.2 * Math.sin(a * RAD)]
          })
          add(layers([[0.9, 0.9, 0.9, 14.5], ...ball]), x)
        }
      else if (look.equipment === 'brushes')
        for (const x of free(-end, end, 18, side)) {
          add(extrude(outline(drawn(['star', 0, 0, 4, 2.6, 9])), 24, 12, 80), x)
          add(cylinder(27, 1.5, 16), x)
        }
      else if (look.equipment === 'booths')
        for (const x of free(-end, end, 40, side)) {
          add(slab(7, 3.5, 3, 0, 15), x)
          add(layers([[7, 3.5, 3, 14.5], [8, 4.5, 4, 15.5], [8, 4.5, 4, 17], [6.5, 3.5, 3, 19.5], [4, 2, 1.5, 21]]), x) // prettier-ignore
        }
      else if (look.equipment === 'tires')
        free(-end, end, 20, side).forEach((x, i) => {
          for (const k of range(4 + (i % 2))) add(layers([[3, 3, 3, 0], [4, 4, 4, 1], [4, 4, 4, 2.6], [3, 3, 3, 3.6]]), x, 3.4 * k) // prettier-ignore
        })
    }
    return out
  }

  const base = (gap: number): Body[] => {
    const solid = union([block(-long, -half, 0, long, half, BASE), ...range(lanes + 1).map((i) => block(-long, -half + i * pitch, 0, long, -half + i * pitch + island, ground))])
    const cuts = sides.map((side) => {
      const inner = side * centres[centres.length - 1]
      const outer = side * (half + 1)
      return block(-width / 2, Math.min(inner, outer), BASE, width / 2, Math.max(inner, outer), 50)
    })
    if (hall) cuts.push(slab(wx + gap, wy + gap, wr + gap, ground - GROOVE, 50).subtract(slab(wx - WALL - gap, wy - WALL - gap, wr - WALL - gap, 0, 60)))
    // Arrows in the road, between the wheels.
    const arrow: Vec2[] = [[-6, -7], [-1, -7], [5, 0], [-1, 7], [-6, 7], [0, 0]] // prettier-ignore
    for (const x of spread(18 - long, long - 18, 30)) if (!sides.length || Math.abs(x) > width / 2) for (const y of centres) cuts.push(extrude(outline(arrow), 3).translate([x, y, BASE - 0.6]))
    const outside = layers([[long, half, corner, 0], [long, half, corner, ground - 1.2], [long - 1.2, half - 1.2, corner - 1.2, ground]]) // prettier-ignore
    const out: Body[] = [['plot', solid.intersect(outside).subtract(union(cuts))]]
    if (posts.length) {
      const low = ground - 1
      const foot = Math.min(6, island / 2 - 1)
      const shapes = posts.flatMap(([x, y]) => [
        cylinder(ceiling - low, POST / 2, 32).translate([x, y, low]),
        cylinder(foot, foot, 32, POST / 2).translate([x, y, low]),
        block(x - PEG / 2, y - PEG / 2, low, x + PEG / 2, y + PEG / 2, ceiling + PEG_HEIGHT),
      ])
      out.push(['posts', union(shapes)])
    }
    const things = equipment()
    if (things.length) out.push(['pumps', union(things)])
    return out
  }

  /** The name on both long sides, each on a rounded panel. */
  const named = (z: number, wall: number): Body[] => {
    if (!name) return []
    const panel = outline(round(-name.wide / 2 - 3, -6.3, name.wide / 2 + 3, 6.3, 6.2))
    const both = (shape: CrossSection, out: number) => union([0, 180].map((t) => raised(shape, t, wall, out))).translate([0, 0, z])
    return [['panel', both(panel, RELIEF)], ['letters', both(name.shape(), 2 * RELIEF)]] // prettier-ignore
  }

  /** The chosen decoration, repeated along a wall. */
  const pattern = (span: number, z: number, tall: number): CrossSection | null => {
    const art = ART.decor[decor]
    if (!art || tall < 5) return null
    const n = Math.max(1, Math.floor(span / art.pitch + 0.5))
    const sx = span / n / art.pitch
    const sy = Math.min(1, tall / 13)
    return flat(range(n).flatMap((i) => art.shapes.map((s) => drawn(s).map(([x, y]): Vec2 => [-span / 2 + (i * art.pitch + x) * sx, z + y * sy]))))
  }

  const building = (): Body[] => {
    const style = String(look.windows)
    const shell = slab(wx, wy, wr, ground - GROOVE, top).subtract(slab(wx - WALL, wy - WALL, wr - WALL, 0, top + 1))
    const cornice = layers([[wx - 0.1, wy - 0.1, wr, top - 5], [wx + FLARE, wy + FLARE, wr + FLARE, top - 3.3], [wx + FLARE, wy + FLARE, wr + FLARE, top]]) // prettier-ignore
    const trim = [cornice.subtract(slab(wx - 0.3, wy - 0.3, wr - 0.3, 0, top + 1))]
    const crest = ART.crests[String(look.crest)]
    if (crest) {
      const span = wx - wr
      const edge = curve(crest.map(([u, h, ...sharp]) => [-span + 2 * span * u, top + h, ...sharp])).reverse()
      trim.push(alongY(edge, wy - STEP, wy + FLARE), alongY(edge, -wy - FLARE, STEP - wy))
    }
    const holes: Solid[] = []
    const frames: Solid[] = []
    const floors = range(upstairs).map((i) => ceiling + SIGN_BAND + (i + 0.5) * STOREY - 4)
    const sill = Math.min(ground + 7 + (clear - ISLAND) / 2, ceiling - 10)
    for (const [turn, wall, reach, side] of [[0, wy, wx, -1], [180, wy, wx, 1], [90, wx, wy, 0], [270, wx, wy, 0]]) { // prettier-ignore
      const doors = side ? (sides.includes(side) ? [0] : []) : centres
      const panes = floors.flatMap((z) => spread(5 - reach, reach - 5, 20).map((u): Vec2 => [u, z]))
      if (side) panes.push(...free(5 - reach, reach - 5, 20, side).map((u): Vec2 => [u, sill]))
      if (!doors.length && !panes.length) continue
      const all = (d: number, w: number) => flat([...doors.map((u) => door(u, width, ceiling, d)), ...panes.map(([u, z]) => pane(u, z, style, w))])
      frames.push(raised(all(2.5, 1.4), turn, wall))
      holes.push(extrude(all(0, 0), WALL + 3).rotate([90, 0, 0]).translate([0, WALL + 1 - wall, 0]).rotate([0, 0, turn])) // prettier-ignore
    }
    let bands: Solid[] = []
    if (decor === 'stripes') {
      const core = slab(wx - 0.3, wy - 0.3, wr - 0.3, 0, top)
      bands = [[ground + 1.5, 4], [ground + 7, 1.6]].map(([z, tall]) => slab(wx + RELIEF, wy + RELIEF, wr + RELIEF, z, z + tall).subtract(core)) // prettier-ignore
    } else {
      const shape = pattern(2 * (wx - wr), ground + 0.5, sill - ground - 11.5)
      if (shape) bands = [0, 180].map((turn) => raised(shape, turn, wy))
    }
    const below = block(-2 * long, -2 * half, 0, 2 * long, 2 * half, ground + 0.3) // where the walls stand in the groove
    const open = union(holes)
    const step = slab(wx - STEP, wy - STEP, wr - STEP, top - STEP_DEPTH, top + 99)
    const out: Body[] = [['building', shell.subtract(union([step, open]))], ['trim', union([...trim, ...frames]).subtract(union([step, open, below]))]] // prettier-ignore
    if (bands.length) out.push(['decor', union(bands).subtract(union([open, below]))])
    return out
  }

  /** Standing in its slot, whose rim is at z. */
  const topper = (z: number): Body[] => (topperName === 'none' ? [] : figure(topperName, size).map(([color, m]) => [color, m.rotate([90, 0, 0]).translate([0, PLATE / 2, z])]))

  /** The roof or canopy as printed, one body per colour, and where its topper stands. */
  const lid = (gap: number): [Body[], number] => {
    const stands = topperName !== 'none'
    if (hall) {
      const e = STEP + gap
      const style = String(look.roof)
      let roof = roofShape(style, 2 * (wx - e), 2 * (wy - e), wr - e)
      const seat = Math.max(11, box(roof)[5] + 3)
      const cut = slotFor(gap).translate([0, 0, seat])
      const out: Body[] = []
      if (style !== 'sawtooth' && style !== 'flat') {
        const stripes = roof.translate([0, 0, 0.8]).intersect(union([-4.5, 4.5].map((y) => block(-99, y - 2.5, STEP_DEPTH, 99, y + 2.5, 99))))
        out.push(['trim', stands ? stripes.subtract(cut) : stripes])
      }
      if (stands) roof = roof.add(layers([[17, 9, 4, 0], [17, 9, 4, 1], [12, 5.5, 3, seat]])).subtract(cut) // prettier-ignore
      return [[['roof', roof], ...out], seat]
    }
    const s = PEG / 2 + gap
    const shell = layers([[cx - 3, cy - 3, corner - 3, 0], [cx, cy, corner, 3], [cx, cy, corner, CANOPY]]).subtract( // prettier-ignore
      layers([[cx - 4, cy - 4, corner - 4, 2.4], [cx - 1.8, cy - 1.8, corner - 1.8, 4.6], [cx - 1.8, cy - 1.8, corner - 1.8, CANOPY + 1]]), // prettier-ignore
    )
    const solid = [shell, ...posts.map(([a, b]) => cylinder(CANOPY - 1, POST / 2 + 0.6, 32).translate([a, b, 1]))]
    const cuts = posts.map(([a, b]) => block(a - s, b - s, CANOPY - SOCKET, a + s, b + s, CANOPY + 1))
    if (stands) {
      solid.push(slab(TONGUE / 2 + 3, PLATE / 2 + 3, 3, 0.5, TONGUE_DEPTH + 2.5))
      cuts.push(slotFor(gap).rotate([180, 0, 0]))
    }
    // Two racing stripes, sunk into the top. They are narrow enough to print over thin air.
    const runs: Vec2[] = stands ? [[corner - cx, -TONGUE / 2 - 6], [TONGUE / 2 + 6, cx - corner]] : [[corner - cx, cx - corner]] // prettier-ignore
    for (const y of [-4.5, 4.5]) for (const [a, b] of runs) if (b - a > 8) cuts.push(extrude(outline(round(a, y - 2.5, b, y + 2.5, 2.4)), 1.6).translate([0, 0, -1]))
    const core = slab(cx - 0.3, cy - 0.3, corner - 0.3, 0, CANOPY + 1)
    const band = (z0: number, z1: number) => slab(cx + RELIEF, cy + RELIEF, corner + RELIEF, z0, z1).subtract(core)
    const bands = [band(3, 4.6), band(CANOPY - 1.6, CANOPY)]
    if (decor === 'stripes') bands.push(band(7, 11))
    else {
      const shape = pattern(2 * (cy - corner), 2.2 - CANOPY, CANOPY - 6.5)
      if (shape) bands.push(...[90, 270].map((turn) => raised(shape, turn, cx).rotate([180, 0, 0])))
    }
    return [[['canopy', union(solid).subtract(union(cuts))], ['trim', union(bands)]], 0] // prettier-ignore
  }

  const lift = hall ? top - STEP_DEPTH : ceiling + CANOPY
  /** From the print bed to its place. A canopy is turned over, back to front, which the posts don't mind. */
  const stood = (m: Solid) => place((hall ? m : m.rotate([180, 0, 0])).translate([0, 0, lift]))
  const sign = () => (hall ? named(ceiling + SIGN_HEIGHT, wy) : named(ceiling + 7.2, cy))
  const solids = (bodies: Body[]) => bodies.map(([, s]) => s)

  const parts = (gap: number): Item[] => {
    const out: Item[] = [{ note: ' base', role: '', solid: place(union(solids(base(gap)))) }]
    const [bodies, seat] = lid(gap)
    let lying = union(solids(bodies))
    const names = solids(sign())
    if (hall) {
      out.push({ note: ' building', role: 'building', solid: place(union([...solids(building()), ...names])) })
      out.push({ note: ' roof', role: 'roof', solid: stood(lying), flat: lying })
    } else {
      if (names.length) lying = union([lying, ...names.map((s) => s.translate([0, 0, -lift]).rotate([180, 0, 0]))])
      out.push({ note: ' canopy', role: 'canopy', solid: stood(lying), flat: lying })
    }
    const stands = topper(lift + seat)
    if (stands.length) out.push({ note: ' topper', role: 'topper', solid: place(union(solids(stands))), flat: union(solids(figure(topperName, size))) })
    return out
  }
  const preview = (): Body[] => {
    const [bodies, seat] = lid(NOMINAL_GAP)
    const rest = [...base(NOMINAL_GAP), ...(hall ? building() : []), ...sign(), ...topper(lift + seat)]
    return [...rest.map(([tone, s]): Body => [tone, place(s)]), ...bodies.map(([tone, s]): Body => [tone, stood(s)])]
  }
  return {
    params: p,
    ports,
    length,
    body: () => union(parts(NOMINAL_GAP).map((i) => i.solid)),
    split: 'nowhere',
    // A round shoulder takes a little of the door's corner.
    info: hall ? { tunnel_side: doorSide - 2, tunnel_height: clear } : { canopy_height: clear },
    parts,
    preview,
    oneBase: true,
  }
}
