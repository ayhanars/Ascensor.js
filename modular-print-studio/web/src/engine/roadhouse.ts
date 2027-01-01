// Buildings that stand over the road. Port of backend/studio/roadhouse.py,
// which explains the rules.

import FONT_FILE from '../../../backend/studio/font.json'
import { ApiError } from '../errors'
import type { Params } from '../types'
import { BASE, g, type EnginePort, type Item, type Module, type P } from './generators'
import { cube, cylinder, extrude, hull, outline, union, type Solid, type Vec2 } from './kernel'

const FONT: Record<string, string[]> = FONT_FILE
const NOMINAL_GAP = 0.2
const ISLAND = 8
const INSET = 3
const WALL = 2
const GROOVE = 4
const STEP = 1
const STEP_DEPTH = 2
const SIGN_BAND = 14
const STOREY = 34
const DOOR_TOP = 10
const POST = 8
const PEG = 5
const PEG_HEIGHT = 4.5
const SOCKET = 5
const CANOPY = 13
const LETTER = 0.6
const PIXEL_MIN = 0.8
const PIXEL_MAX = 1.2

export const block = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => cube(x1 - x0, y1 - y0, z1 - z0).translate([x0, y0, z0])
/** An outline in x and z, extended from y0 to y1. */
const alongY = (points: Vec2[], y0: number, y1: number) => extrude(outline(points), y1 - y0).rotate([90, 0, 0]).translate([0, y1, 0])
/** An outline in y and z, extended from x0 to x1. */
const alongX = (points: Vec2[], x0: number, x1: number) => extrude(outline(points), x1 - x0).rotate([90, 0, 90]).translate([x0, 0, 0])

function door(u: number, width: number, top: number): Vec2[] {
  const h = width / 2
  const c = h - DOOR_TOP
  return [[u - h, 0], [u + h, 0], [u + h, top - c], [u + DOOR_TOP, top], [u - DOOR_TOP, top], [u - h, top - c]] // prettier-ignore
}
function pane(u: number, z: number, style: string): Vec2[] {
  if (style === 'round') return Array.from({ length: 16 }, (_, i) => [u + 6 * Math.cos((i * Math.PI) / 8), z + 6 * Math.sin((i * Math.PI) / 8)])
  if (style === 'tall') return [[u - 4, z - 9], [u + 4, z - 9], [u + 4, z + 6], [u + 1, z + 9], [u - 1, z + 9], [u - 4, z + 6]] // prettier-ignore
  return [[u - 5, z - 6], [u + 5, z - 6], [u + 5, z + 6], [u - 5, z + 6]] // prettier-ignore
}
function spread(start: number, end: number, pitch: number): number[] {
  const n = Math.max(0, Math.floor((end - start) / pitch + 1e-9))
  return Array.from({ length: n }, (_, i) => start + ((end - start) * (i + 0.5)) / n)
}

function letters(text: string, room: number): Solid {
  for (const c of text) if (!(c in FONT)) throw new ApiError("Signs can use A to Z, 0 to 9, spaces and & - . ! '", 'sign')
  const pixel = Math.min(PIXEL_MAX, room / (6 * text.length - 1))
  if (pixel < PIXEL_MIN) throw new ApiError(`This sign has room for ${Math.floor((room / PIXEL_MIN + 1) / 6)} letters. Use a shorter name or a longer building.`, 'sign')
  const e = 0.05
  const left = (-(6 * text.length - 1) * pixel) / 2
  const bars = [...text].flatMap((c, i) =>
    FONT[c].flatMap((bits, row) =>
      [...bits.matchAll(/#+/g)].map((run) => {
        const x = left + (6 * i + run.index) * pixel
        const z = (2.5 - row) * pixel
        return block(x - e, -LETTER, z - e, x + run[0].length * pixel + e, 0.3, z + pixel + e)
      }),
    ),
  )
  return union(bars)
}

function roofShape(style: string, w: number, d: number): Solid {
  const t = STEP_DEPTH
  if (style === 'gable') return alongX([[0, 0], [d, 0], [d, t], [d / 2, t + Math.min(24, 0.35 * d)], [0, t]], 0, w) // prettier-ignore
  if (style === 'barrel') {
    const rise = Math.min(24, 0.3 * d)
    const arc = Array.from({ length: 25 }, (_, k): Vec2 => [d / 2 + (d / 2) * Math.cos((Math.PI * k) / 24), t + rise * Math.sin((Math.PI * k) / 24)])
    return alongX([[0, 0], [d, 0], ...arc], 0, w)
  }
  if (style === 'sawtooth') {
    const n = Math.max(2, Math.floor(w / 28 + 0.5))
    const teeth: Vec2[] = []
    for (let i = n - 1; i >= 0; i--) teeth.push([((i + 1) * w) / n, t + 10], [(i * w) / n, t])
    return alongY([[0, 0], [w, 0], ...teeth], 0, d)
  }
  if (style === 'hip') {
    const half = Math.min(w, d) / 2
    const top = t + Math.min(20, 0.35 * Math.min(w, d))
    const points: [number, number, number][] = [[half, half, top]]
    if (w !== d) points.push([w - half, d - half, top])
    for (const x of [0, w]) for (const y of [0, d]) for (const z of [0, t]) points.push([x, y, z])
    return hull(points)
  }
  return block(0, 0, 0, w, d, t).add(block(w * 0.6, d * 0.4, t - 0.5, w * 0.6 + 12, d * 0.4 + 9, t + 6))
}

const SIDES: Record<string, number[]> = { none: [], left: [1], right: [-1], both: [1, -1] }

export function roadhouse(p: P): Module {
  const look = p as unknown as Params
  const { length, width, lanes, island, clear_height: clear, upstairs } = p
  const text = String(look.sign).trim().toUpperCase()
  const hall = look.building === 'hall'
  const half = (lanes * width + (lanes + 1) * island) / 2
  const sides = SIDES[String(look.side_roads)]
  if (sides.length && length < width + 56) throw new ApiError(`With side roads this building must be at least ${Math.ceil(width + 56)} mm long.`, 'length')
  const doorSide = clear - (width / 2 - DOOR_TOP)
  if (hall && doorSide < ISLAND + 2)
    throw new ApiError(`Doors ${g(width)} mm wide must be at least ${Math.ceil(width / 2 - DOOR_TOP + ISLAND + 2)} mm high to print without supports.`, 'clear_height')
  // Checks the name right away; made again for each use, as solids don't outlive a build.
  const name = () => letters(text, length - 2 * INSET - 10)
  if (text) name()

  const mid = length / 2
  const pitch = width + island
  const centres = Array.from({ length: lanes }, (_, i) => (i - (lanes - 1) / 2) * pitch)
  const ceiling = BASE + clear
  const top = ceiling + SIGN_BAND + upstairs * STOREY
  const port = (id: string, x: number, y: number, rotation: number): EnginePort => ({ id, direction: 'both', x, y, rotation, elevation: 0, type: 'track' })
  const ports = centres.flatMap((y, i) => [port(`a${i ? i + 1 : ''}`, 0, y, 180), port(`b${i ? i + 1 : ''}`, length, y, 0)])
  for (const side of sides) ports.push(port(side > 0 ? 'left' : 'right', mid, side * half, side > 0 ? 90 : 270))
  const rows = Array.from({ length: lanes + 1 }, (_, i) => i)
  const posts = hall ? [] : [9, length - 9].flatMap((x) => rows.map((i): Vec2 => [x, -half + island / 2 + i * pitch]))
  const x0 = INSET
  const x1 = length - INSET
  const y1 = half - INSET

  /** Places along an island that leave its side road open. */
  const free = (start: number, end: number, every: number, side: number) => {
    if (!sides.includes(side)) return spread(start, end, every)
    const gap = width / 2 + 5
    return [...spread(start, mid - gap, every), ...spread(mid + gap, end, every)]
  }
  const equipment = () => {
    const out: Solid[] = []
    const z = BASE + ISLAND - 1
    const places: Vec2[] = lanes === 2 ? [[0, 0]] : [1, -1].map((s) => [s, s * (half - island + (island - INSET - WALL) / 2)])
    for (const [side, y] of places) {
      if (look.equipment === 'pumps')
        for (const x of free(18, length - 18, 22, side)) out.push(block(x - 4, y - 3, z, x + 4, y + 3, z + 5), block(x - 3.5, y - 2.5, z, x + 3.5, y + 2.5, z + 17))
      else if (look.equipment === 'brushes') for (const x of free(18, length - 18, 20, side)) out.push(cylinder(24, 4, 24).translate([x, y, z]))
      else if (look.equipment === 'booths')
        for (const x of free(18, length - 18, 40, side)) out.push(block(x - 7, y - 3.5, z, x + 7, y + 3.5, z + 18), block(x - 8, y - 4, z + 18, x + 8, y + 4, z + 20))
    }
    return out
  }

  const base = (gap: number): [string, Solid][] => {
    const solid = union([block(0, -half, 0, length, half, BASE), ...rows.map((i) => block(0, -half + i * pitch, 0, length, -half + i * pitch + island, BASE + ISLAND))])
    const cuts = sides.map((side) => {
      const inner = side * centres[centres.length - 1]
      const outer = side * (half + 1)
      return block(mid - width / 2, Math.min(inner, outer), BASE, mid + width / 2, Math.max(inner, outer), 50)
    })
    if (hall)
      cuts.push(
        block(x0 - gap, -y1 - gap, BASE + ISLAND - GROOVE, x1 + gap, y1 + gap, 50).subtract(block(x0 + WALL + gap, -y1 + WALL + gap, 0, x1 - WALL - gap, y1 - WALL - gap, 60)),
      )
    const out: [string, Solid][] = [['plot', cuts.length ? solid.subtract(union(cuts)) : solid]]
    if (posts.length) {
      const low = BASE + ISLAND - 1
      const square = ([x, y]: Vec2, s: number, z: number) => block(x - s / 2, y - s / 2, low, x + s / 2, y + s / 2, z)
      out.push(['posts', union(posts.flatMap((q) => [square(q, POST, ceiling), square(q, PEG, ceiling + PEG_HEIGHT)]))])
    }
    const things = equipment()
    if (things.length) out.push(['pumps', union(things)])
    return out
  }

  const building = () => {
    const shell = block(x0, -y1, BASE + ISLAND - GROOVE, x1, y1, top).subtract(block(x0 + WALL, -y1 + WALL, 0, x1 - WALL, y1 - WALL, top + 1))
    const cuts = [block(x0 + STEP, -y1 + STEP, top - STEP_DEPTH, x1 - STEP, y1 - STEP, top + 1), ...centres.map((y) => alongX(door(y, width, ceiling), -1, length + 1))]
    const style = String(look.windows)
    const floors = Array.from({ length: upstairs }, (_, i) => ceiling + SIGN_BAND + (i + 0.5) * STOREY - 2)
    for (const side of [1, -1]) {
      const inner = side * (y1 - WALL - 1)
      const outer = side * (y1 + 1)
      const through = (points: Vec2[]) => cuts.push(alongY(points, Math.min(inner, outer), Math.max(inner, outer)))
      if (sides.includes(side)) through(door(mid, width, ceiling))
      for (const x of free(x0 + 5, x1 - 5, 20, side)) through(pane(x, BASE + ISLAND + 2 + (clear - ISLAND) / 2, style))
      for (const z of floors) for (const x of spread(x0 + 5, x1 - 5, 20)) through(pane(x, z, style))
    }
    for (const z of floors) for (const y of spread(5 - y1, y1 - 5, 20)) cuts.push(alongX(pane(y, z, style), -1, length + 1))
    return shell.subtract(union(cuts))
  }

  /** The roof or canopy: as assembled, and as printed. */
  const lid = (gap: number): [Solid, Solid] => {
    if (hall) {
      const e = STEP + gap
      const flat = roofShape(String(look.roof), x1 - x0 - 2 * e, 2 * y1 - 2 * e)
      return [flat.translate([x0 + e, -y1 + e, top - STEP_DEPTH]), flat]
    }
    const y = half - 1
    const s = PEG / 2 + gap
    const plate = block(1, -y, 0, length - 1, y, CANOPY).subtract(block(2.8, 1.8 - y, 2.4, length - 2.8, y - 1.8, CANOPY + 1))
    const bosses = posts.map(([a, b]) => block(a - POST / 2, b - POST / 2, 1, a + POST / 2, b + POST / 2, CANOPY))
    const flat = union([plate, ...bosses]).subtract(union(posts.map(([a, b]) => block(a - s, b - s, CANOPY - SOCKET, a + s, b + s, CANOPY + 1))))
    return [flat.rotate([180, 0, 0]).translate([0, 0, ceiling + CANOPY]), flat]
  }

  const [signZ, signY] = hall ? [ceiling + SIGN_BAND / 2, y1] : [ceiling + CANOPY / 2, half - 1]
  /** The name on both long sides. */
  const named = () => (text ? [name().translate([mid, -signY, signZ]), name().rotate([0, 0, 180]).translate([mid, signY, signZ])] : [])

  const parts = (gap: number): Item[] => {
    const out: Item[] = [{ note: ' base', role: '', solid: union(base(gap).map(([, s]) => s)) }]
    const [solid, flat] = lid(gap)
    if (hall) out.push({ note: ' building', role: 'building', solid: union([building(), ...named()]) }, { note: ' roof', role: 'roof', solid, flat })
    else {
      const back = named().map((s) => s.translate([0, 0, -ceiling - CANOPY]).rotate([180, 0, 0]))
      out.push({ note: ' canopy', role: 'canopy', solid: union([solid, ...named()]), flat: union([flat, ...back]) })
    }
    return out
  }
  const preview = (): [string, Solid][] => [
    ...base(NOMINAL_GAP),
    ...(hall ? [['building', building()] as [string, Solid]] : []),
    [hall ? 'roof' : 'canopy', lid(NOMINAL_GAP)[0]],
    ...named().map((s): [string, Solid] => ['letters', s]),
  ]
  return {
    params: p,
    ports,
    length,
    body: () => union(parts(NOMINAL_GAP).map((i) => i.solid)),
    split: 'nowhere',
    info: hall ? { tunnel_side: doorSide, tunnel_height: clear } : { canopy_height: clear },
    parts,
    preview,
  }
}
