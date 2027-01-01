// Shops beside the track, put together from independent choices.
// Port of backend/studio/roadside.py, which explains the rules.

import FONT_FILE from '../../../backend/studio/font.json'
import { ApiError } from '../errors'
import type { Params } from '../types'
import { BASE, g, level, trackBody, twoEnded, type Item, type Module, type P } from './generators'
import { cube, cylinder, extrude, hull, outline, union, type Solid, type Vec2 } from './kernel'
import { Path } from './sweep'

const FONT: Record<string, string[]> = FONT_FILE
const NOMINAL_GAP = 0.2
const INSET = 2
const KERB = 2
const KERB_HEIGHT = 3
const WALL = 2
const GROOVE = 1.5
const STEP = 1
const STEP_DEPTH = 2
const SIGN_BAND = 15
const BAY = 42
const POST = 8
const PEG = 5
const PEG_HEIGHT = 4.5
const SOCKET = 5
const CANOPY = 6.5
const BOARD = 1.2
const RECESS = 0.8
const LETTER = 0.8
const PIXEL_MIN = 0.8
const PIXEL_MAX = 1.2

const block = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => cube(x1 - x0, y1 - y0, z1 - z0).translate([x0, y0, z0])
/** An outline in x and z, extended from y0 to y1. */
const alongY = (points: Vec2[], y0: number, y1: number) => extrude(outline(points), y1 - y0).rotate([90, 0, 0]).translate([0, y1, 0])
/** An outline in y and z, extended from x0 to x1. */
const alongX = (points: Vec2[], x0: number, x1: number) => extrude(outline(points), x1 - x0).rotate([90, 0, 90]).translate([x0, 0, 0])

function opening(u: number, w: number, z0: number, z1: number, cut = 0): Vec2[] {
  const a = u - w / 2
  const b = u + w / 2
  if (!cut) return [[a, z0], [b, z0], [b, z1], [a, z1]] // prettier-ignore
  return [[a, z0], [b, z0], [b, z1 - cut], [b - cut, z1], [a + cut, z1], [a, z1 - cut]] // prettier-ignore
}
function pane(u: number, z: number, style: string): Vec2[] {
  if (style === 'round') return Array.from({ length: 16 }, (_, i) => [u + 6 * Math.cos((i * Math.PI) / 8), z + 6 * Math.sin((i * Math.PI) / 8)])
  return style === 'tall' ? opening(u, 8, z - 9, z + 9, 3) : opening(u, 10, z - 6, z + 6)
}
function spread(start: number, end: number, pitch: number): number[] {
  const n = Math.max(1, Math.floor((end - start) / pitch + 1e-9))
  return Array.from({ length: n }, (_, i) => start + ((end - start) * (i + 0.5)) / n)
}

function signPixel(text: string, width: number): number {
  for (const c of text) if (!(c in FONT)) throw new ApiError("Signs can use A to Z, 0 to 9, spaces and & - . ! '", 'sign')
  const pixel = Math.min(PIXEL_MAX, (width - 10) / (6 * text.length - 1))
  if (pixel < PIXEL_MIN) {
    const fits = Math.floor(((width - 10) / PIXEL_MIN + 1) / 6)
    throw new ApiError(`This sign has room for ${fits} letters. Use a shorter name or a wider building.`, 'sign')
  }
  return pixel
}
function letters(text: string, pixel: number): Solid {
  const bars: Solid[] = []
  const e = 0.05
  ;[...text].forEach((c, i) =>
    FONT[c].forEach((bits, row) => {
      for (const run of bits.matchAll(/#+/g)) {
        const x = (6 * i + run.index) * pixel + 2
        const y = (6 - row) * pixel + 1.5
        bars.push(block(x - e, y - e, BOARD, x + run[0].length * pixel + e, y + pixel + e, BOARD + LETTER))
      }
    }),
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

export function roadside(p: P): Module {
  const look = p as unknown as Params
  const { length, forecourt: front, floors, building_width: bw, building_depth: bd, floor_height: tall } = p
  const text = String(look.sign).trim().toUpperCase()
  const half = p.width / 2 + p.wall_thickness
  if (bw > length - 16) throw new ApiError(`A ${g(bw)} mm wide building needs a piece at least ${g(bw + 16)} mm long.`, 'building_width')
  const covered = look.canopy === 'yes'
  if ((covered || look.outside === 'pumps') && front < 40) throw new ApiError('Pumps and canopies need at least 40 mm in front of the building.', 'forecourt')
  const pixel = text ? signPixel(text, bw) : 0

  const mid = length / 2
  const x0 = mid - bw / 2
  const x1 = mid + bw / 2
  const y0 = half + front
  const y1 = y0 + bd
  const edge = y1 + 2 + KERB
  const ceiling = BASE + tall
  const openTop = ceiling - SIGN_BAND
  const upper = 0.75 * tall
  const top = ceiling + (floors - 1) * upper + 3
  const yard = half + front / 2
  const reach = bw / 2 - POST
  const posts = !covered ? [] : bw <= 130 ? [mid - reach, mid + reach] : [mid - reach, mid, mid + reach]
  const shoulder = ceiling - 13 - CANOPY
  const path = new Path([[length, 0]], level(BASE))

  const ground = (gap: number) => {
    const road = trackBody(path, p)(0, length).subtract(block(10, p.width / 2, BASE, length - 10, half + 1, 200))
    const a = INSET
    const b = length - INSET
    const solid = union([
      road,
      block(a, half - 1, 0, b, edge, BASE),
      block(a, half - 0.5, 0, a + KERB, edge, BASE + KERB_HEIGHT),
      block(b - KERB, half - 0.5, 0, b, edge, BASE + KERB_HEIGHT),
      block(a, edge - KERB, 0, b, edge, BASE + KERB_HEIGHT),
    ])
    const inside = block(x0 + WALL + gap, y0 + WALL + gap, 0, x1 - WALL - gap, y1 - WALL - gap, 20)
    const cuts = [block(x0 - gap, y0 - gap, BASE - GROOVE, x1 + gap, y1 + gap, 10).subtract(inside)]
    if (look.outside === 'parking') {
      const n = Math.floor((length - 12) / BAY)
      for (let i = 0; i <= n; i++) {
        const x = mid + (i - n / 2) * BAY
        cuts.push(block(x - 0.5, half + 2, BASE - 0.4, x + 0.5, y0 - 3, 10))
      }
    }
    return solid.subtract(union(cuts))
  }

  const extras = (): [string, Solid][] => {
    const out: [string, Solid][] = []
    const low = BASE - 1
    const post = (x: number, size: number, z: number) => block(x - size / 2, yard - size / 2, low, x + size / 2, yard + size / 2, z)
    if (posts.length) out.push(['posts', union(posts.flatMap((x) => [post(x, PEG, shoulder + PEG_HEIGHT), post(x, POST, shoulder)]))])
    if (look.outside === 'pumps') {
      const a = mid - reach + POST
      const b = mid + reach - POST
      const pumps = [block(a, yard - 5, low, b, yard + 5, BASE + 1.5)]
      for (const x of spread(a, b, 20)) pumps.push(block(x - 3.5, yard - 2.5, low, x + 3.5, yard + 2.5, BASE + 17), block(x - 4.5, yard - 3.5, low, x + 4.5, yard + 3.5, BASE + 4))
      out.push(['pumps', union(pumps)])
    }
    if (look.outside === 'trees') {
      const n = Math.max(1, Math.floor((front - 16) / 13 + 1e-9) + 1)
      const rows = Array.from({ length: n }, (_, i) => half + 9 + i * 13).filter((y) => y <= y0 - 5)
      out.push(['trees', union([10, length - 10].flatMap((x) => rows.map((y) => cylinder(19, 5, 24, 0.8).translate([x, y, low]))))])
    }
    return out
  }

  const signSize: Vec2 = [(6 * text.length - 1) * pixel + 4, 7 * pixel + 3]
  const signZ = ceiling - 6.5 - signSize[1] / 2

  const building = (gap: number) => {
    const shell = block(x0, y0, BASE - GROOVE, x1, y1, top).subtract(block(x0 + WALL, y0 + WALL, 0, x1 - WALL, y1 - WALL, top + 1))
    const cuts = [block(x0 + STEP, y0 + STEP, top - STEP_DEPTH, x1 - STEP, y1 - STEP, top + 1)]
    const through = (points: Vec2[]) => cuts.push(alongY(points, y0 - 1, y0 + WALL + 1))
    const style = String(look.windows)
    const z = BASE + (tall - SIGN_BAND) / 2 + 1
    const door = Math.min(openTop, BASE + 32)
    if (look.front === 'drive-in') for (const x of spread(x0 + 3, x1 - 3, BAY + 6)) through(opening(x, BAY, BASE, openTop, 10))
    else if (look.front === 'showroom') {
      const panes = spread(x0 + 3, x1 - 3, 30)
      panes.forEach((x, i) => through(opening(x, (bw - 6) / panes.length - 4, i === Math.floor(panes.length / 2) ? BASE : BASE + 3, openTop, 6)))
    } else if (look.front === 'shop') {
      through(opening(mid, 16, BASE, door))
      const wide = Math.min(28, bw / 2 - 8 - 4 - 5)
      for (const side of [-1, 1]) through(opening(mid + (side * (bw / 2 + 7)) / 2, wide, BASE + 7, openTop, 4))
    } else {
      through(opening(x0 + 14, 14, BASE, door))
      for (const x of spread(x0 + 24, x1 - 3, 18)) through(pane(x, z, style))
    }
    const levels = Array.from({ length: floors - 1 }, (_, i) => ceiling + (i + 0.5) * upper)
    for (const h of levels) for (const x of spread(x0 + 4, x1 - 4, 18)) through(pane(x, h, style))
    for (const h of [z, ...levels])
      for (const y of spread(y0 + 4, y1 - 4, 18)) cuts.push(alongX(pane(y, h, style), x0 - 1, x0 + WALL + 1), alongX(pane(y, h, style), x1 - WALL - 1, x1 + 1))
    if (text) cuts.push(block(mid - signSize[0] / 2 - gap, y0 - 1, signZ - gap, mid + signSize[0] / 2 + gap, y0 + RECESS, signZ + signSize[1] + gap))
    return shell.subtract(union(cuts))
  }

  const canopy = (gap: number) => {
    const w = bw / 2
    const d = front / 2 - 3
    const s = PEG / 2 + gap
    const plate = block(-w, -d, 0, w, d, CANOPY).subtract(block(1.2 - w, 1.2 - d, CANOPY - 3.5, w - 1.2, d - 1.2, CANOPY + 1))
    const bosses = posts.map((x) => block(x - mid - POST / 2, -POST / 2, 1, x - mid + POST / 2, POST / 2, CANOPY))
    return union([plate, ...bosses]).subtract(union(posts.map((x) => block(x - mid - s, -s, CANOPY - SOCKET, x - mid + s, s, CANOPY + 1))))
  }

  const stand = (flat: Solid) => flat.rotate([90, 0, 0]).translate([mid - signSize[0] / 2, y0 + RECESS, signZ])
  /** Each part but the plot and the sign: as assembled, and as printed if that differs. */
  const pieces = (gap: number): Item[] => {
    const lid = roofShape(String(look.roof), bw - 2 * (STEP + gap), bd - 2 * (STEP + gap))
    const out: Item[] = [
      { note: ' building', role: 'building', solid: building(gap) },
      { note: ' roof', role: 'roof', solid: lid.translate([x0 + STEP + gap, y0 + STEP + gap, top - STEP_DEPTH]), flat: lid },
    ]
    if (posts.length) {
      const flat = canopy(gap)
      out.push({ note: ' canopy', role: 'canopy', solid: flat.rotate([180, 0, 0]).translate([mid, yard, shoulder + CANOPY]), flat })
    }
    return out
  }
  const board = () => block(0, 0, 0, ...signSize, BOARD)
  const parts = (gap: number): Item[] => {
    const out = [{ note: ' plot', role: '', solid: union([ground(gap), ...extras().map(([, s]) => s)]) }, ...pieces(gap)]
    if (text) {
      // Sunk in a little, to become one part with the board.
      const flat = board().add(letters(text, pixel).translate([0, 0, -0.05]))
      out.push({ note: ' sign', role: 'sign', solid: stand(flat), flat })
    }
    return out
  }
  const preview = () => {
    const out: [string, Solid][] = [['plot', ground(NOMINAL_GAP)], ...extras(), ...pieces(NOMINAL_GAP).map((i): [string, Solid] => [i.role, i.solid])]
    if (text) out.push(['sign', stand(board())], ['letters', stand(letters(text, pixel))])
    return out
  }

  return twoEnded(path, p, {
    body: () => union(parts(NOMINAL_GAP).map((i) => i.solid)),
    split: 'nowhere',
    parts,
    preview,
    info: {
      ...(look.front === 'drive-in' && { bay: [BAY, openTop - BASE, bd - 2 * WALL] }),
      ...(posts.length && { canopy_height: shoulder - BASE }),
    },
  })
}
