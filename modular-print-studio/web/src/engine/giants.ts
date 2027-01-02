// Buildings in the shape of one giant thing. Port of backend/studio/giants.py,
// which explains the rules.

import type { CrossSection } from 'manifold-3d'
import LETTER_FILE from '../../../backend/studio/letters.json'
import { ApiError } from '../errors'
import type { Params } from '../types'
import { islandOf } from '../variants'
import { BASE, type EnginePort, type Item, type Module, type P } from './generators'
import { box, cylinder, extrude, flat, hull, hullOf, outline, outlines, revolve, sphere, union, type Solid, type Vec2 } from './kernel'
import { alongX, alongY, block, curve, NOMINAL_GAP, round } from './roadhouse'

const LETTERS = LETTER_FILE as unknown as Record<string, { w: number; lines: Vec2[][] }>
const LONG = 60
const GROUND = BASE + 8
const FOOT = 5
const FLOOR = GROUND - FOOT
const CURB = 2
const FLAT_TOP = 6
const PEG = 4
const PEG_HIGH = 5
const HALF_SIGN = 4
const TONGUE = 9.7
const TONGUE_DEPTH = 8
const WHITE = '#ffffff'
const CREAM = '#fff1cf'
const DARK = '#1b2027'
const PINK = '#ff4fa0'
const CHROME = '#ccd3db'

type Body = [tone: string, solid: Solid]
type Turn = (m: Solid) => Solid
type Level = [halfX: number, halfY: number, radius: number, z: number]
interface Part {
  role: string
  bodies: Body[]
  lay: Turn
}
const part = (role: string, bodies: Body[], lay: Turn = (m) => m): Part => ({ role, bodies, lay })
const RAD = Math.PI / 180
const { cos, sin, max, min, hypot, abs, floor, ceil, sqrt, PI } = Math
const range = (n: number) => Array.from({ length: n }, (_, i) => i)
const sum = (all: number[]) => all.reduce((a, b) => a + b, 0)

// ------------------------------------------------------------------- shapes

const turned = (points: Vec2[], n = 64) => revolve(outline(points), n)
const up = (shape: CrossSection | Vec2[], height: number, z = 0) => extrude(Array.isArray(shape) ? outline(shape) : shape, height).translate([0, 0, z])

function stack(levels: Level[]): Solid {
  return hull(
    levels.flatMap(([hx, hy, r, z]) =>
      range(4).flatMap((k) => {
        const cx = (hx - r) * (k === 0 || k === 3 ? 1 : -1)
        const cy = (hy - r) * (k < 2 ? 1 : -1)
        return range(13).map((i): [number, number, number] => [cx + r * cos((90 * k + 7.5 * i) * RAD), cy + r * sin((90 * k + 7.5 * i) * RAD), z])
      }),
    ),
  )
}
function soft(shape: CrossSection, height: number, r: number, z = 0): Solid {
  const out: Solid[] = []
  for (const k of range(7)) {
    const a = 15 * k * RAD
    const level = k ? shape.offset(-r * (1 - cos(a)), 'Round', 2, 24) : shape
    if (!level.isEmpty()) out.push(extrude(level, height - r + r * sin(a)))
  }
  return union(out).translate([0, 0, z])
}
const circle = (r: number, n = 48, x = 0, y = 0) => range(n).map((k): Vec2 => [x + r * cos((2 * PI * k) / n), y + r * sin((2 * PI * k) / n)])
const peg = (x: number, y: number, z: number, high = PEG_HIGH) => turned([[0, -1], [PEG, -1], [PEG, high - 0.8], [PEG - 0.8, high], [0, high]], 32).translate([x, y, z]) // prettier-ignore
const hole = (x: number, y: number, z: number, gap: number, deep = PEG_HIGH + 0.5) => cylinder(deep + 1, PEG + gap, 32).translate([x, y, z - 1])
const spun = (m: Solid, n: number, start = 0) => union(range(n).map((k) => m.rotate([0, 0, start + (360 * k) / n])))
/** The smallest box around a flat shape. */
const around = (s: CrossSection) => {
  const b = s.bounds()
  return [b.min[0], b.min[1], b.max[0], b.max[1]]
}
const wrongLetter = () => new ApiError("Signs can use letters, numbers, spaces and & - . ! '", 'sign')

function letters(text: string, tall: number, room: number): { shape: CrossSection; loose: number[] } {
  for (const c of text) if (c !== ' ' && !(c in LETTERS)) throw wrongLetter()
  const wide = sum([...text].map((c) => (c === ' ' ? 0.36 : LETTERS[c].w)))
  const high = min(tall, room / (wide + 0.12))
  if (high < 9) throw new ApiError(`This name is too long for the sign. Use about ${max(1, floor(([...text].length * high) / 9))} letters.`, 'sign')
  let x = -wide / 2
  const lines: Vec2[][] = []
  const loose: number[] = []
  for (const c of text) {
    if (c === ' ') {
      x += 0.36
      continue
    }
    for (const line of LETTERS[c].lines) lines.push(line.map(([a, b]): Vec2 => [(x + a + 0.12 * (b - 0.5)) * high, b * high]))
    if (c === '-' || c === "'") loose.push((x + LETTERS[c].w / 2) * high)
    x += LETTERS[c].w
  }
  return { shape: outlines(lines), loose }
}

function sign(text: string, high: number, room: number, tone = 'main'): Body[] {
  const { shape: word, loose } = letters(text, high, room - 7)
  const shape = word.translate([0, 3.6])
  const [x0, y0, x1, y1] = around(shape)
  const half = max(TONGUE, (x1 - x0) / 2)
  const mid = (x0 + x1) / 2
  const bar = [round(mid - half, 0.4, mid + half, 7, 2), round(-TONGUE, -TONGUE_DEPTH, TONGUE, 6, 1), ...loose.map((x) => round(x - 2.5, 1, x + 2.5, (y0 + y1) / 2, 1))]
  const above = outline([[-200, 0.4], [200, 0.4], [200, 200], [-200, 200]]) // prettier-ignore
  const back = shape.offset(5.2, 'Round', 2, 24).offset(-2, 'Round', 2, 24).intersect(above).add(flat(bar)).simplify(0.02)
  return [[tone, extrude(back, HALF_SIGN)], [WHITE, soft(shape, 3.5, 1.2, HALF_SIGN - 0.5)]] // prettier-ignore
}

function signs(p: P, high: number, room: number, y: number, z: number, tone = 'main'): Part[] {
  const text = nameOf(p)
  if (!text) return []
  const lying = sign(text, high, room, tone)
  return [0, 180].map((turn) => {
    const put: Turn = (m) => m.rotate([90, 0, 0]).rotate([0, 0, turn]).translate([0, y, z])
    return part('sign', lying.map(([c, s]): Body => [c, put(s)]), (m) => m.translate([0, -y, -z]).rotate([0, 0, -turn]).rotate([-90, 0, 0])) // prettier-ignore
  })
}
function signSlot(y: number, z: number, gap: number, room = 0): Solid {
  const t = HALF_SIGN + gap
  const slot = block(-TONGUE - gap, y - t, z - TONGUE_DEPTH - 0.4, TONGUE + gap, y + t, z + 60)
  return room ? slot.add(block(-room, y - t, z, room, y + t, z + 60)) : slot
}
const nameOf = (p: P) =>
  String((p as unknown as Params).sign ?? '')
    .toUpperCase()
    .split(/\s+/)
    .filter(Boolean)
    .join(' ')

// --------------------------------------------------------------------- base

class Plan {
  half: number
  pitch: number
  top: number
  centres: number[]
  islands: number[]
  constructor(
    public width: number,
    public lanes: number,
    public island: number,
    public clear: number,
    public sides: number[] = [],
    public corner = 14,
  ) {
    this.half = (lanes * width + (lanes + 1) * island) / 2
    this.pitch = width + island
    this.top = BASE + clear
    this.centres = range(lanes).map((i) => (i - (lanes - 1) / 2) * this.pitch)
    this.islands = range(lanes + 1).map((i) => (i - lanes / 2) * this.pitch)
  }

  door(grow = 0): Vec2[] {
    const h = this.width / 2 + CURB + grow
    const t = this.top + grow
    const low = t - (h - FLAT_TOP)
    const bend = min(8, (low - GROUND) / 2)
    const right: Vec2[] = [[h, 0], [h, low - bend], [h - 0.12 * bend, low - 0.35 * bend], [h - 0.5 * bend, low + 0.3 * bend], [h - bend, low + bend], [FLAT_TOP, t]] // prettier-ignore
    return [...right, ...right.map(([x, y]): Vec2 => [-x, y]).reverse()]
  }

  tunnels(): Solid {
    const out = this.centres.map((c) => alongX(this.door().map(([y, z]): Vec2 => [y + c, z]), -99, 99)) // prettier-ignore
    for (const side of this.sides) out.push(alongY(this.door(), 0, 299).rotate([0, 0, side > 0 ? 0 : 180]).translate([0, side * this.centres.at(-1)!, 0])) // prettier-ignore
    return union(out)
  }

  base(slots: Solid[]): Solid {
    const { half, corner: r } = this
    const solid = [block(-LONG, -half, 0, LONG, half, BASE), ...this.islands.map((y) => block(-LONG, y - this.island / 2, 0, LONG, y + this.island / 2, GROUND))]
    const cuts = [...slots]
    for (const side of this.sides) {
      const inner = side * this.centres.at(-1)!
      const outer = side * (half + 1)
      cuts.push(block(-this.width / 2, min(inner, outer), BASE, this.width / 2, max(inner, outer), 50))
    }
    for (const x of [-45, -15, 15, 45]) if (!this.sides.length || abs(x) > 30) for (const y of this.centres) cuts.push(block(x - 8, y - 1.5, BASE - 0.6, x + 8, y + 1.5, BASE + 1))
    const edge = stack([[LONG, half, r, 0], [LONG, half, r, GROUND - 2.4], [LONG - 0.7, half - 0.7, r - 0.7, GROUND - 0.7], [LONG - 2.4, half - 2.4, r - 2.4, GROUND]]) // prettier-ignore
    return union(solid).intersect(edge).subtract(union(cuts))
  }
}

const feet = (m: Solid, gap: number) => up(m.slice(GROUND - 0.5).offset(gap, 'Miter', 2, 24), FOOT + 1, FLOOR)

// ---------------------------------------------------------------- buildings

type Maker = (p: P, at: Plan, gap: number) => Part[]

const burger: Maker = (p, at, gap) => {
  const hx = LONG - 4
  const hy = at.half + 4
  const r = 42
  const bun = '#f2a541'
  const foot = stack([[hx - 9, hy - 7, r - 7, FLOOR], [hx - 9, hy - 7, r - 7, GROUND]]) // prettier-ignore
  let z = at.top + 4
  const spots: Vec2[] = [[-30, 0], [30, 0]] // prettier-ignore
  const others: Vec2[] = [[0, -26], [0, 26]] // prettier-ignore
  const thin = 4.2
  const thick = 13
  const slice = 3
  const low = stack([[hx - 9, hy - 7, r - 7, GROUND], [hx - 3, hy - 2, r - 2, GROUND + 6], [hx, hy, r, GROUND + 13], [hx, hy, r, z - 7], [hx - 1, hy - 1, r - 1, z - 3], [hx - 3, hy - 3, r - 3, z]]) // prettier-ignore
    .add(foot)
    .subtract(at.tunnels())
    .add(union(spots.map(([x, y]) => peg(x, y, z, thin + PEG_HIGH))))
  const leaf = (rx: number, ry: number, wave: number) =>
    range(288).map((k): Vec2 => {
      const a = (2 * PI * k) / 288
      const e = (abs(cos(a)) ** 2.8 + abs(sin(a)) ** 2.8) ** (-1 / 2.8) * (1 + wave * sin(13 * a))
      return [rx * e * cos(a), ry * e * sin(a)]
    })
  const lettuce = union(range(7).map((k) => up(leaf(hx - 3.5 + 0.9 * k, hy - 3.5 + 0.9 * k, 0.012 + 0.004 * k), thin - 0.6 * k, 0.6 * k)))
    .translate([0, 0, z])
    .subtract(union(spots.map(([x, y]) => hole(x, y, z, gap, 9))))
  z += thin
  const patty = stack([[hx - 4, hy - 4, r - 4, z], [hx - 0.5, hy - 0.5, r, z + 3.5], [hx - 0.5, hy - 0.5, r, z + thick - 3.5], [hx - 4, hy - 4, r - 4, z + thick]]) // prettier-ignore
    .subtract(union(spots.map(([x, y]) => hole(x, y, z, gap))))
    .add(union(others.map(([x, y]) => peg(x, y, z + thick, slice + PEG_HIGH))))
  z += thick
  const melted = [stack([[hx + 1.6, hy + 1.6, 10, z], [hx + 1.6, hy + 1.6, 10, z + slice]])] // prettier-ignore
  for (const [turn, reach, out] of [[0, hx, hy], [180, hx, hy], [90, hy, hx], [270, hy, hx]]) // prettier-ignore
    for (const [u, w, d] of [[-0.45, 9, 8], [0.05, 11, 11], [0.5, 8, 7]]) { // prettier-ignore
      const drip = curve([[-w, 0.5, 1], [w, 0.5, 1], [0.62 * w, -0.35 * d], [0.3 * w, -0.85 * d], [0, -d], [-0.3 * w, -0.85 * d], [-0.62 * w, -0.35 * d]]).reverse() // prettier-ignore
      melted.push(alongY(drip.map(([a, b]): Vec2 => [u * reach + a, z + 0.5 + b]), -out - 1.6, -out + 0.3).rotate([0, 0, turn])) // prettier-ignore
    }
  const cheese = union(melted).subtract(union(others.map(([x, y]) => hole(x, y, z, gap, 9))))
  z += slice
  const levels: Level[] = [[hx - 4, hy - 4, r - 4, z], [hx, hy, r, z + 4]] // prettier-ignore
  for (const k of range(10)) {
    const a = 9 * (k + 1) * RAD
    const inset = 38 * (1 - cos(a))
    levels.push([hx - inset, hy - inset, max(5, r - inset), z + 4 + 27 * sin(a)])
  }
  const dome = stack(levels)
  const crown = z + 31
  const named = Boolean(nameOf(p))
  const holes = others.map(([x, y]) => hole(x, y, z, gap))
  if (named) holes.push(signSlot(0, crown - 3, gap, 99))
  const seeds: Solid[] = []
  for (const i of range(30)) {
    const a = 2.39996 * i
    const q = 0.8 * sqrt((i + 0.5) / 30)
    const x = hx * q * cos(a)
    const y = hy * q * sin(a)
    if (abs(y) < 9 && named) continue
    const seed = [[-9, 1], [0, 1], [0.9, 0.8], [1.5, 0.35]].flatMap(([h, f]) => // prettier-ignore
      range(16).map((k): [number, number, number] => {
        const c = 4 * f * cos((PI * k) / 8)
        const s = 2.3 * f * sin((PI * k) / 8)
        return [c * cos(1.7 * a) - s * sin(1.7 * a), c * sin(1.7 * a) + s * cos(1.7 * a), h]
      }),
    )
    const level = box(dome.intersect(block(x - 0.5, y - 0.5, 0, x + 0.5, y + 0.5, 300)))[5]
    seeds.push(hull(seed).translate([x, y, level]))
  }
  const over: Turn = (m) => m.rotate([180, 0, 0])
  return [
    part('bottom_bun', [[bun, low]]),
    part('lettuce', [['#58c43a', lettuce]], over),
    part('patty', [['#6b3414', patty]]),
    part('cheese', [['#ffcf24', cheese]], over),
    part('top_bun', [[bun, dome.subtract(union(holes))], [CREAM, union(seeds).intersect(block(-999, -999, z + 1, 999, 999, 999))]]), // prettier-ignore
    ...signs(p, 25, 104, 0, crown - 3),
  ]
}

/** Inside of a tire: clears the road, and the height asked for unless two tires side by side would touch. */
const boreOf = (at: Plan) => {
  const wanted = max(hypot(at.width / 2 + 1, 14), hypot(at.width / 3, at.clear - 14)) + 3.2
  return at.lanes === 1 ? wanted : min(wanted, at.pitch / 2 - 0.5)
}

const engine: Maker = (p, at, gap) => {
  const thick = 18
  const back = LONG - 20.5
  const c = BASE + 14
  const bore = boreOf(at)
  const r = bore + 17
  const each = (m: Solid) => union(at.centres.map((y) => m.translate([y, c, 0])))
  const solid = turned([[bore, 0], [r - 5, 0], [r - 1.5, 1.5], [r, 5], [r, thick - 5], [r - 1.5, thick - 1.5], [r - 5, thick], [bore, thick]], 96) // prettier-ignore
  const n = Math.round(r * 0.68)
  const lug = block(r - 3.2, -1.3, -1, r + 9, 1.3, thick / 2 - 1.6)
  const cuts = [
    spun(lug, n),
    spun(lug.translate([0, 0, thick / 2 + 2.6]), n, 180 / n),
    turned([[r - 2.4, thick / 2 - 1], [r + 9, thick / 2 - 1], [r + 9, thick / 2 + 1], [r - 2.4, thick / 2 + 1]], 96), // prettier-ignore
    turned([[bore + 2, thick - 1.4], [r - 4.4, thick - 1.4], [r - 4.4, 99], [bore + 2, 99]], 96), // prettier-ignore
  ]
  const gone = union(at.centres.map((y) => cylinder(99, bore, 96).translate([y, c, -1])))
  const tire = each(solid).subtract(union([gone, each(union(cuts))]))
  const words: CrossSection[] = []
  const text = nameOf(p)
  const middle = (bore + r - 2.4) / 2
  if (text) {
    const wide = sum([...text].map((ch) => LETTERS[ch]?.w ?? 0.5))
    const size = min(9, (2.5 * middle) / wide)
    if (size < 6.5) throw new ApiError(`This name is too long for the tires. Use about ${floor(([...text].length * size) / 6.5)} letters.`, 'sign')
    let a = PI / 2 + (wide * size) / middle / 2
    for (const ch of text) {
      if (ch === ' ') {
        a -= (0.5 * size) / middle
        continue
      }
      if (!(ch in LETTERS)) throw wrongLetter()
      const { w, lines } = LETTERS[ch]
      a -= (w * size) / middle / 2
      const glyph = outlines(lines.map((line) => line.map(([x, y]): Vec2 => [(x - w / 2) * size, (y - 0.5) * size])))
      words.push(glyph.rotate(a / RAD - 90).translate([middle * cos(a), middle * sin(a)]))
      a -= (w * size) / middle / 2
    }
  }
  const rim = turned([[bore - 3, 0], [bore - gap, 0], [bore - gap, thick - 0.6], [bore - 1, thick + 0.4], [bore - 2.2, thick + 0.4], [bore - 3, thick - 0.4]], 96) // prettier-ignore
  const level = (m: Solid) => m.trimByPlane([0, 1, 0], FLOOR)
  const parts: Part[] = []
  for (const s of [1, -1]) {
    const face = s > 0 ? 0 : 180
    const stand: Turn = (m) => m.rotate([90, 0, 90]).translate([back, 0, 0]).rotate([0, 0, face])
    const down: Turn = (m) => m.rotate([0, 0, -face]).translate([-back, 0, 0]).rotate([0, 0, -90]).rotate([-90, 0, 0])
    const rubber: Body[] = [[DARK, stand(level(tire))]]
    if (words.length) rubber.push([WHITE, stand(each(union(words.map((w) => extrude(w, 3.2).translate([0, 0, thick - 1.7])))).subtract(gone))])
    parts.push(part('tire', rubber, down))
    for (const y of at.centres) parts.push(part('rim', [['accent', stand(level(rim.translate([y, c, 0])))]], down))
  }

  const hx = back - 0.7
  const hy = at.half - 6
  const z0 = at.top - 8
  const top = at.top + 13
  const deck = hy - (top - z0)
  const rib: Vec2[] = [[-hy - 1.2, GROUND + 1.2], [-hy, GROUND], [hy, GROUND], [hy + 1.2, GROUND + 1.2], [hy + 1.2, z0], [deck + 1.2, top], [-deck - 1.2, top], [-hy - 1.2, z0]] // prettier-ignore
  const lean: Vec2 = [(hy + deck) / 2, (z0 + top) / 2]
  const tilt = (m: Solid, s: number) => m.rotate([-45, 0, 0]).translate([0, ...lean]).rotate([0, 0, s > 0 ? 0 : 180]) // prettier-ignore
  const pegs: Vec2[] = [[-11, 0], [11, 0]] // prettier-ignore
  const scoopAt: Vec2[] = [[-15, 0], [15, 0]] // prettier-ignore
  const engineBlock = union([
    union([alongX([[-hy, FLOOR], [hy, FLOOR], [hy, z0], [deck, top], [-deck, top], [-hy, z0]], -hx, hx), ...[-hx + 1.6, hx - 1.6].map((x) => alongX(rib, x - 1.6, x + 1.6))]).subtract(at.tunnels()), // prettier-ignore
    ...pegs.flatMap(([x, y]) => [1, -1].map((s) => tilt(peg(x, y, 0), s))),
    ...scoopAt.map(([x, y]) => peg(x, y, top)),
  ])
  parts.push(part('engine', [['main', engineBlock]]))
  const fins: Vec2[] = [[0, 3], [7, 3], ...range(6).flatMap((k): Vec2[] => [[7, 4.4 + 3 * k], [8.4, 5.8 + 3 * k], [8.4, 6.5 + 3 * k], [7, 6.8 + 3 * k]]), [7, 23], [0, 23]] // prettier-ignore
  const cap: Vec2[] = [[0, 22.5], [5.5, 22.5], [5.5, 26.5], [4.3, 28], [0, 28]] // prettier-ignore
  const rows = [-22, 0, 22]
  const bank = union([up(round(-33, -9, 33, 9, 4), 4), ...rows.map((x) => turned(fins, 40).translate([x, 0, 0]))]).subtract(union(pegs.map(([x, y]) => hole(x, y, 0, gap))))
  const caps = union(rows.map((x) => turned(cap, 40).translate([x, 0, 0])))
  for (const s of [1, -1]) {
    const down: Turn = (m) => m.rotate([0, 0, s > 0 ? 0 : -180]).translate([0, -lean[0], -lean[1]]).rotate([45, 0, 0]) // prettier-ignore
    parts.push(part('cylinders', [[CHROME, tilt(bank, s)], ['accent', tilt(caps, s)]], down)) // prettier-ignore
  }
  const blower = stack([[28, 9, 4, 0], [28, 9, 4, 13], [25, 7, 3, 16]]) // prettier-ignore
    .subtract(union(scoopAt.map(([x, y]) => hole(x, y, 0, gap))))
    .add(union([-9, 1].map((x) => peg(x, 0, 16))))
  const intake = stack([[13, 11, 5, 0], [16, 14, 6, 3], [16, 14, 6, 13], [11, 9, 5, 18]]).subtract(union([block(7, -9, 4.5, 40, 9, 13), ...[-9, 1].map((x) => hole(x, 0, 0, gap))])) // prettier-ignore
  parts.push(part('blower', [[DARK, blower.translate([0, 0, top])]]))
  parts.push(part('intake', [['accent', intake.translate([0, 0, top + 16])]]))
  const near = hy + gap + 1.4
  const ball = (x: number, z: number, size: number) => sphere(size, 24).translate([x, 1, z])
  const pipes = [
    block(-30, 0, FLOOR, 30, 3, GROUND + 9),
    ...[-19, -6, 7, 20].map((x) => hullOf([ball(x - 8, GROUND + 10, 3.8), ball(x + 3, z0 - 5, 3.8)])),
    hullOf([ball(-29, GROUND + 10, 5.2), ball(29, GROUND + 10, 5.2)]),
  ]
  const exhaust = union(pipes).subtract(block(-99, -99, 0, 99, 0, 999)).subtract(block(-99, 4, 0, 99, 99, GROUND + 0.3))
  for (const s of [1, -1]) {
    const face = s > 0 ? 0 : 180
    parts.push(part('exhaust', [[CHROME, exhaust.translate([0, near, 0]).rotate([0, 0, face])]], (m) => m.rotate([0, 0, -face]).translate([0, -near, 0]).rotate([90, 0, 0]))) // prettier-ignore
  }
  return parts
}

const hydrant: Maker = (_, at, gap) => {
  const r = 52
  const across = (at.half + 2) / r
  const neck = max(45, (at.half - at.island + CURB + 7) / across) // leaves a wall beside wide roads
  const oval = (m: Solid) => m.scale([1, across, 1])
  const z = at.top + 13
  const pot = oval(turned([[0, FLOOR], [r, FLOOR], [r, GROUND + 5], [r - 2, GROUND + 7.5], [neck, GROUND + 9], [neck, z - 11], [r - 1.5, z - 4], [r, z - 2], [r, z], [0, z]], 96)) // prettier-ignore
  const front = 41
  const deep = 7
  const notch = union(
    at.centres.flatMap((c) => {
      const o = at.door(6.3).map(([y, h]): Vec2 => [y + c, h])
      return [alongX(o, front - 0.4, 99), alongX(o, -99, 0.4 - front)]
    }),
  )
  const capR = 13
  const high = GROUND + 23
  const flatY = neck * across - 3.2
  const bay: Vec2[] = [...range(28).map((i): Vec2 => [(capR + 0.6) * cos((135 + 10 * i) * RAD), high + (capR + 0.6) * sin((135 + 10 * i) * RAD)]), [0, high + (capR + 0.6) * sqrt(2)]]
  const bays = union([alongY(bay, flatY, 999), alongY(bay, -999, -flatY)])
  const diamond: Vec2[] = [[8, high], [0, high + 8], [-8, high], [0, high - 8]] // prettier-ignore
  const plugs = alongY(diamond, -flatY - 7, 1 - flatY).add(alongY(diamond, flatY - 1, flatY + 7))
  const pegs: Vec2[] = [[-24, 0], [24, 0]] // prettier-ignore
  const body = union([pot.subtract(union([at.tunnels(), notch, bays])), plugs, ...pegs.map(([x, y]) => peg(x, y, z))])
  const parts: Part[] = []
  for (const s of [1, -1]) {
    const face = s > 0 ? 0 : 180
    for (const c of at.centres) {
      const hoop = outline(at.door(6)).subtract(outline(at.door())).intersect(outline([[-500, FLOOR], [500, FLOOR], [500, 500], [-500, 500]])) // prettier-ignore
      const arch = soft(hoop.translate([c, 0]), deep, 1.5)
      parts.push(part('arch', [['accent', arch.rotate([90, 0, 90]).translate([front, 0, 0]).rotate([0, 0, face])]], (m) => m.rotate([0, 0, -face]).translate([-front, 0, 0]).rotate([0, 0, -90]).rotate([-90, 0, 0]))) // prettier-ignore
    }
  }
  parts.push(part('hydrant', [['main', body]]))
  const cap = turned([[0, 0], [capR, 0], [capR, 3], [capR - 1, 4], [10, 4], [10, 11], [8.6, 12.4], [0, 12.4]], 48) // prettier-ignore
    .add(spun(stack([[1.7, 1.7, 0.8, 0], [1.7, 1.7, 0.8, 10.5], [1.1, 1.1, 0.6, 11.5]]).translate([10.6, 0, 0]), 8)) // prettier-ignore
    .subtract(up([[8 + gap, 0], [0, 8 + gap], [-8 - gap, 0], [0, -8 - gap]], 8.5, -1)) // prettier-ignore
  const bolt = cylinder(5.5, 5.6, 5, 5).translate([0, 0, 12])
  for (const s of [1, -1]) {
    const face = s < 0 ? 0 : 180
    const put: Turn = (m) => m.rotate([90, 0, 0]).translate([0, -flatY - 0.1, high]).rotate([0, 0, face]) // prettier-ignore
    parts.push(part('cap', [['accent', put(cap)], ['main', put(bolt)]], (m) => m.rotate([0, 0, -face]).translate([0, flatY + 0.1, -high]).rotate([-90, 0, 0]))) // prettier-ignore
  }
  const inner = 43
  const flange = oval(turned([[inner + 0.6, z], [r, z], [r, z + 3], [r - 1, z + 4], [inner + 0.6, z + 4]], 96)) // prettier-ignore
  const bolts = range(16).map((k) => {
    const a = (22.5 * k + 11.25) * RAD
    return stack([[2.6, 2.6, 1.2, z + 3], [2.6, 2.6, 1.2, z + 7.5], [1.8, 1.8, 1, z + 8.3]]).translate([47.9 * cos(a), across * 47.9 * sin(a), 0]) // prettier-ignore
  })
  parts.push(part('flange', [['accent', union([flange, ...bolts])]]))
  const arc = range(15).map((k): Vec2 => [cos(6 * k * RAD) ** 0.9, sin(6 * k * RAD)])
  const dome = turned([[0, z], [inner, z], [inner, z + 6], ...arc.map(([a, b]): Vec2 => [(inner - 2) * a, z + 7 + 32 * b]), [0, z + 39]], 96) // prettier-ignore
  const fin: Vec2[] = [[6, z + 2], [inner, z + 2], [inner, z + 7], ...arc.slice(1, -1).map(([a, b]): Vec2 => [(inner - 0.5) * a, z + 8 + 33 * b]), [6, z + 41]] // prettier-ignore
  const solid = union([
    oval(dome.add(spun(alongY(fin, -1.9, 1.9), 8))).subtract(union(pegs.map(([x, y]) => hole(x, y, z, gap)))),
    stack([[11, 11, 10.9, z + 36], [11, 11, 10.9, z + 41]]), // prettier-ignore
    peg(0, 0, z + 41),
  ])
  parts.push(part('dome', [['main', solid]]))
  const nut = turned([[0, 0], [11, 0], [12.5, 1.5], [12.5, 5], [11.5, 6], [0, 6]], 48).add(cylinder(14, 8, 5, 7).translate([0, 0, 5])).subtract(hole(0, 0, 0, gap)) // prettier-ignore
  parts.push(part('nut', [['accent', nut.translate([0, 0, z + 41])]]))
  return parts
}

const wave: Maker = (p, at, gap) => {
  const dy = at.half - 48
  const dz = at.clear - 45
  const end = 50
  const moved = (points: number[][]) => points.map(([y, z, ...k]) => [y + dy * max(-1, min(1, y / 15)), z + dz * max(0, min(1, (z - 26) / 8)), ...k])
  const crest = moved([[40, 93], [57, 73]]) // prettier-ignore
  const back = moved([[-45.6, 22], [-44, 46]]) // prettier-ignore
  const rail = ([a, b]: number[][]): { line: Vec2[]; at: [number, number, number] } => {
    const n = hypot(b[0] - a[0], b[1] - a[1])
    const t = [(b[0] - a[0]) / n, (b[1] - a[1]) / n]
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
    const line = [[-3, -1], [-3, 0], [-5.4, 2.4], [5.4, 2.4], [3, 0], [3, -1]].map(([u, v]): Vec2 => [mid[0] + u * t[0] - v * t[1], mid[1] + u * t[1] + v * t[0]]) // prettier-ignore
    return { line, at: [mid[0], mid[1], Math.atan2(t[1], t[0]) / RAD] }
  }
  const profile = curve([
    [-46 - dy, FLOOR, 1], [-46 - dy, GROUND, 1], [...back[0], 1], [...back[1], 1], ...moved([[-38, 68], [-22, 89], [4, 102], [24, 101]]), [...crest[0], 1], [...crest[1], 1],
    ...moved([[61, 55, 1], [54, 61], [49, 56], [47, 46], [46.4, 30]]), [46.4 + dy, GROUND, 1], [46.4 + dy, FLOOR, 1], [42.8 + dy, FLOOR, 1], [42.8 + dy, GROUND, 1],
    ...moved([[42.4, 29], [37, 43], [24, 53], [6, 57], [-12, 55], [-25, 47], [-31.5, 34]]), [-33 - dy, GROUND, 1], [-33 - dy, FLOOR, 1],
  ]).reverse() // prettier-ignore
  const rails = [rail(crest), rail(back)]
  const low = GROUND + 4
  const tall = 24 + max(0, dz)
  const window: Vec2[] = [[34, low + tall / 2], [34 - tall / 2, low + tall], [tall / 2 - 34, low + tall], [-34, low + tall / 2], [tall / 2 - 34, low], [34 - tall / 2, low]] // prettier-ignore
  const lines = [
    [[[-40.5, 20], [-39, 44], [-32, 64], [-18, 80], [3, 91], [22, 90], [38, 81], [50, 67]], [[-37.5, 20], [-35, 42], [-28, 61], [-15, 76], [4, 86.5], [20, 86], [35, 78], [50, 67]]],
    [[[-30, 52], [-22, 64], [-8, 74], [8, 78], [22, 76], [36, 66], [44, 56]], [[-30, 52], [-20, 61], [-6, 69.5], [8, 73], [20, 71.5], [34, 63], [44, 56]]],
  ].map((pair) => { // prettier-ignore
    const [a, b] = pair.map(moved)
    const same = b[0][0] === a[0][0] && b[0][1] === a[0][1]
    return curve([[...a[0], 1], ...a.slice(1, -1), [...a.at(-1)!, 1], ...b.slice(1, -1).reverse(), ...(same ? [] : [[...b[0], 1]])]).reverse()
  }).map((o) => outline(o).offset(-0.4, 'Round', 2, 24).offset(0.4, 'Round', 2, 24)) // without tips too thin to print
  const crown = max(...profile.filter(([y]) => abs(y - 8) < 6).map(([, z]) => z)) - 2
  const cuts = lines.flatMap((o) => [end - 2, -end - 7].map((x) => up(o.offset(gap / 2, 'Round', 2, 24), 9).rotate([90, 0, 90]).translate([x, 0, 0]))) // prettier-ignore
  if (nameOf(p)) cuts.push(signSlot(8, crown, gap, 99))
  const body = union([alongX(profile, -end, end), ...rails.map(({ line }) => alongX([...line].reverse(), -end, end))])
    .subtract(alongY(window, 38 + dy, 60 + dy))
    .subtract(union(cuts))
  const parts: Part[] = []
  const star = range(22).map((k): Vec2 => [(k % 2 ? 6.3 : 4.2) * cos((PI * k) / 11), (k % 2 ? 6.3 : 4.2) * sin((PI * k) / 11)])
  const brush = extrude(outline(star), 22, 20, 60).subtract(cylinder(7, 2.5 + gap + 0.15, 24).translate([0, 0, -1]))
  for (const x of BRUSHES) parts.push(part('brush', [[PINK, brush.translate([x, at.half - 12, GROUND + 0.1])]]))
  parts.push(part('wave', [['main', body]], (m) => m.rotate([0, -90, 0])))
  lines.forEach((o, i) => {
    for (const x of [end - 2, -end - 0.8])
      parts.push(part(i ? 'short_stripe' : 'long_stripe', [['#6fd3ff', up(o, 2.8).rotate([90, 0, 90]).translate([x, 0, 0])]], (m) => m.translate([-x, 0, 0]).rotate([0, 0, -90]).rotate([-90, 0, 0]))) // prettier-ignore
  })
  rails.forEach(({ at: [my, mz, turn] }, i) => {
    const bubbles = [up(round(-46, -8, 46, 8, 4), 5)]
    for (const k of range(11)) {
      const x = -45 + 9 * k
      const size = 7.5 + 2.2 * sin(2.4 * k + i)
      bubbles.push(sphere(size, 28).translate([x * 0.93, 3.4 * sin(1.9 * k + 1), 2.5]))
      if (k % 2) bubbles.push(sphere(0.62 * size, 24).translate([x * 0.93 + 4, -9 * cos(3.1 * k), 2]))
    }
    const channel: Vec2[] = [[3 + gap, -1], [3 + gap, 0], [5.4 + gap + 0.1, 2.5], [5.4 + gap, 2.5 + gap], [-5.4 - gap, 2.5 + gap], [-5.4 - gap - 0.1, 2.5], [-3 - gap, 0], [-3 - gap, -1]] // prettier-ignore
    const foam = union(bubbles).intersect(block(-49, -99, 0, 49, 99, 99)).subtract(alongX(channel, -99, 99))
    parts.push(part(['crest_foam', 'back_foam'][i], [[WHITE, foam.rotate([turn, 0, 0]).translate([0, my, mz])]], (m) => m.translate([0, -my, -mz]).rotate([-turn, 0, 0]))) // prettier-ignore
  })
  return [...parts, ...signs(p, 20, 112, 8, crown, PINK)]
}
const BRUSHES = [-14.5, 0, 14.5]

const pumps: Maker = (p, at, gap) => {
  const under = at.top + 3
  const thick = 10
  const hx = 13.5
  const hy = 7
  const spots = [-34, 34].flatMap((x) => at.islands.map((y) => ({ x, y, turn: y <= 0 ? 0 : 180 })))
  const sill = GROUND + 4
  const wide = 10.6
  const lip = 2.2
  const channel = up([[-wide - gap, -hy + lip + gap], [-wide + lip - gap, -hy], [-wide + lip - gap, -hy - 1], [wide - lip + gap, -hy - 1], [wide - lip + gap, -hy], [wide + gap, -hy + lip + gap]], 99, sill) // prettier-ignore
  const pump = stack([[hx, hy, 3.5, FLOOR], [hx, hy, 3.5, under]]).subtract(channel).add(peg(0, 0, under, thick + PEG_HIGH)) // prettier-ignore
  const tall = under - sill - 0.4
  const plate = alongY([[-wide, 0], [wide, 0], [wide - lip, lip], [lip - wide, lip]], 0, tall) // prettier-ignore
  const digits = union([-4.9, 0, 4.9].map((x) => block(x - 1.7, tall - 12.2, 0, x + 1.7, tall - 5.8, 9)))
  const screen = soft(flat([round(-7.6, tall - 14.5, 7.6, tall - 3.5, 2)]), 1.6, 0.6, lip - 0.3).subtract(digits.translate([0, 0, lip + 0.5]))
  const buttons = soft(flat([[-7.6, -3.4], [-2.1, 2.1], [3.4, 7.6]].map(([a, b]) => round(a, tall - 20, b, tall - 17, 1))), 1.6, 0.6, lip - 0.3) // prettier-ignore
  const hose = curve([[6.9, 15, 1], [5.2, 9], [1, 6.2], [-3.4, 8.4], [-4.6, 12, 1], [-6.9, 11.4, 1], [-5, 5.4], [0.9, 2.8], [7.2, 6.4], [8.2, 14.6, 1]]) // prettier-ignore
  const nozzle = curve([[-7.6, 11, 1], [-7.6, 14.6, 1], [-4, 16.4], [1.2, 16.2, 1], [1.2, 13.4, 1], [-2.6, 13.2], [-3.6, 11, 1]]) // prettier-ignore
  const grip = [soft(flat([hose]), 3, 1, lip - 0.3), soft(flat([nozzle]), 3.4, 1, lip - 0.3), soft(flat([round(4.9, 13.5, 8.2, 16.8, 1)]), 3, 1, lip - 0.3)]
  const front = union([screen, buttons, ...grip])
  const parts = spots.map(({ x, y, turn }) => part('pump', [['main', pump.rotate([0, 0, turn]).translate([x, y, 0])]], (m) => m.rotate([0, 0, -turn])))
  for (const { x, y, turn } of spots) {
    const put: Turn = (m) => m.rotate([90, 0, 0]).translate([0, lip - hy, sill]).rotate([0, 0, turn]).translate([x, y, 0]) // prettier-ignore
    parts.push(part('front', [[WHITE, put(plate)], [DARK, put(front)]], (m) => m.translate([-x, -y, 0]).rotate([0, 0, -turn]).translate([0, hy - lip, -sill]).rotate([-90, 0, 0]))) // prettier-ignore
  }
  const wing = flat([curve([[-64, under + 5, 1], [-58, under, 1], [57, under, 1], [66, under + 7], [72, under + 22, 1], [62, under + 14], [47, under + thick, 1], [-47, under + thick, 1], [-58, under + thick]])]) // prettier-ignore
  const reach = at.half + 3
  const pins: Vec2[] = [[-50, under + 5], [50, under + 5]] // prettier-ignore
  const pin = ([x, z]: Vec2, e: number, y0: number, y1: number) => alongY(circle(3 + e, 24, x, z), y0, y1)
  const cuts = [...spots.map(({ x, y }) => hole(x, y, under, gap, thick + 9)), ...pins.flatMap((q) => [pin(q, gap, reach - 6.5, 999), pin(q, gap, -999, 6.5 - reach)])]
  if (nameOf(p)) cuts.push(signSlot(at.centres[0], under + thick, gap))
  const canopy = up(wing, 2 * reach).rotate([90, 0, 0]).translate([0, reach, 0]).subtract(union(cuts)) // prettier-ignore
  parts.push(part('canopy', [[WHITE, canopy]], (m) => m.rotate([-90, 0, 0])))
  const edge = soft(wing.offset(2.4, 'Round', 2, 24), 5, 1.5)
  for (const s of [1, -1]) {
    const strip = (s < 0 ? edge : edge.mirror([0, 0, 1])).rotate([90, 0, 0]).translate([0, s * (reach + 0.1), 0])
    const held = strip.add(union(pins.map((q) => (s > 0 ? pin(q, 0, reach - 6, reach + 1) : pin(q, 0, -reach - 1, 6 - reach)))))
    parts.push(part(s > 0 ? 'left_edge' : 'right_edge', [['main', held]], (m) => m.rotate([-90 * s, 0, 0])))
  }
  const ball: Vec2[] = [[0, 5], [8.13, 5], ...range(15).map((i): Vec2 => [11.5 * cos((9 * i - 45) * RAD), 13.13 + 11.5 * sin((9 * i - 45) * RAD)]), [0, 24.63]] // prettier-ignore
  const socket = hole(0, 0, 0, gap)
  const collar = turned([[0, 0], [10.5, 0], [10.5, 2.4], [8.13, 5], [0, 5]], 48).subtract(socket) // prettier-ignore
  const globe = turned(ball, 48).subtract(socket)
  for (const { x, y } of spots) parts.push(part('globe', [['accent', collar.translate([x, y, under + thick])], [CREAM, globe.translate([x, y, under + thick])]])) // prettier-ignore
  return [...parts, ...signs(p, 34, 96, at.centres[0], under + thick)]
}

const lights: Maker = (p, at, gap) => {
  const lift = max(0, at.clear - 45)
  const top = GROUND + 88 + lift
  const core = 6
  const half = 10.8
  const lamps = [[GROUND + 19 + lift, 'green_light', '#25d366'], [GROUND + 43 + lift, 'yellow_light', '#ffae00'], [GROUND + 67 + lift, 'red_light', '#ff2d2d']] as const // prettier-ignore
  const thick = 6
  const near = core + 0.3
  const low = at.top + 12
  const high = low + 27
  const grip = 5
  const t = HALF_SIGN + gap
  const parts: Part[] = []
  at.islands.forEach((y, i) => {
    let post = stack([[core, half, 1.5, FLOOR], [core, half, 1.5, top]]) // prettier-ignore
    for (const s of [1, -1]) {
      if (i + s < 0 || i + s >= at.islands.length) continue
      const a = s * (half - grip - 0.4)
      post = post.subtract(block(-t, min(a, s * 99), low, t, max(a, s * 99), 999))
    }
    parts.push(part('post', [['accent', post.translate([0, y, 0])]]))
  })
  const text = nameOf(p)
  for (const y of at.centres) {
    const reach = at.width / 2 + at.island / 2 - half + grip
    for (const s of [1, -1]) {
      const face = s > 0 ? 0 : 180
      const bodies: Body[] = [['main', up(round(-reach, 0, reach, high - low, 2), HALF_SIGN)]]
      if (text) {
        const { shape } = letters(text, 18, 2 * (reach - grip) - 7)
        const [x0, y0, x1, y1] = around(shape)
        bodies.push([WHITE, soft(shape.translate([-(x0 + x1) / 2, (high - low) / 2 - (y0 + y1) / 2]), 3.3, 1, HALF_SIGN - 0.3)])
      }
      const put: Turn = (m) => m.rotate([90, 0, 90]).rotate([0, 0, face]).translate([0, y, low])
      parts.push(part('sign', bodies.map(([c, b]): Body => [c, put(b)]), (m) => m.translate([0, -y, -low]).rotate([0, 0, -face]).rotate([0, 0, -90]).rotate([-90, 0, 0]))) // prettier-ignore
    }
  }
  const lens = turned([[0, 0], [10.2, 0], [8.2, 2], [8.2, thick], ...range(8).map((i): Vec2 => [8.2 * cos((10 + 10 * i) * RAD), thick + 5 * sin((10 + 10 * i) * RAD)]), [0, thick + 5]], 48) // prettier-ignore
  const socket = turned([[0, -1], [10.3 + gap + 1, -1], [10.3 + gap, 0], [8.3 + gap, 2], [8.3 + gap, 99], [0, 99]], 48) // prettier-ignore
  const hood = extrude(outline(circle(10.6)).subtract(outline(circle(8.9))), 18).intersect(alongX([[-3, 0], [12, 0], [12, 18], [9, 18], [-3, thick + 1]], -99, 99)) // prettier-ignore
  const cover = union([soft(outline(round(-half, FLOOR, half, top, 1.5)), thick, 1), ...lamps.map(([z]) => hood.translate([0, z, 0]))])
    .intersect(block(-half, -999, 0, half, 999, 99))
    .subtract(union(lamps.map(([z]) => socket.translate([0, z, 0]))))
  for (const y of at.islands)
    for (const s of [1, -1]) {
      const face = s > 0 ? 0 : 180
      const stand: Turn = (m) => m.rotate([90, 0, 90]).translate([near, 0, 0]).rotate([0, 0, face]).translate([0, y, 0])
      const down: Turn = (m) => m.translate([0, -y, 0]).rotate([0, 0, -face]).translate([-near, 0, 0]).rotate([0, 0, -90]).rotate([-90, 0, 0])
      parts.push(part('face', [[DARK, stand(cover)]], down))
      for (const [z, role, color] of lamps) parts.push(part(role, [[color, stand(lens.translate([0, z, 0.1]))]], down))
    }
  const outer = near + thick
  const e = gap + 0.1
  const hat = stack([[outer + 2.2, half + 2.2, 3, top - 5], [outer + 5, half + 5, 4, top - 2], [outer + 5, half + 5, 4, top + 2], [outer - 1, half - 1, 4, top + 11], [7, 6, 3, top + 14]]) // prettier-ignore
    .subtract(stack([[outer + e, half + e, 0.5, top - 6], [outer + e, half + e, 0.5, top + e], [3, 1.4, 0.5, top + 10]])) // prettier-ignore
  for (const y of at.islands) parts.push(part('hat', [['accent', hat.translate([0, y, 0])]]))
  return parts
}

const SHAPES: Record<string, Maker> = { burger, engine, hydrant, wave, pumps, lights }

function slots(shape: string, at: Plan, parts: Part[], gap: number): { cuts: Solid[]; extra: Solid[] } {
  const cuts: Solid[] = []
  if (shape === 'engine')
    at.islands.forEach((y, i) => {
      const a = y - at.island / 2 + (i > 0 ? CURB - 0.5 : -99)
      const b = y + at.island / 2 - (i < at.islands.length - 1 ? CURB - 0.5 : -99)
      for (const [x0, x1] of [[LONG - 20.5 - gap, LONG - 2.1 + gap], [-LONG + 2.1 - gap, 20.5 - LONG + gap]]) cuts.push(block(x0, a, FLOOR, x1, b, 99)) // prettier-ignore
    })
  for (const { role, bodies } of parts) {
    if (role === 'tire' || role === 'rim') continue
    const whole = union(bodies.map(([, s]) => s))
    if (box(whole)[2] < GROUND - 1) cuts.push(feet(whole, gap))
  }
  if (shape === 'engine')
    for (const s of [1, -1]) {
      const ends = [s * (at.half - 9), s * (at.half - 1.6 + 2 * gap)]
      cuts.push(block(-30 - gap, min(...ends), FLOOR, 30 + gap, max(...ends), 99))
    }
  const pin: Vec2[] = [[0, GROUND - 1], [2.5, GROUND - 1], [2.5, GROUND + 5], [1.9, GROUND + 5.6], [0, GROUND + 5.6]] // prettier-ignore
  return { cuts, extra: shape === 'wave' ? BRUSHES.map((x) => turned(pin, 24).translate([x, at.half - 12, 0])) : [] }
}

const SIDES: Record<string, number[]> = { none: [], left: [1], right: [-1], both: [1, -1] }

function pieces(p: P, at: Plan, gap: number): Part[] {
  const shape = String((p as unknown as Params).shape)
  const parts = SHAPES[shape](p, at, gap)
  const { cuts, extra } = slots(shape, at, parts, gap)
  return [part('', [['plot', union([at.base(cuts), ...extra])]]), ...parts]
}

export function giant(p: P): Module {
  const { shape, side_roads } = p as unknown as Params
  // Only the burger can have side roads. Tires need square corners to stand behind.
  const sides = shape === 'burger' ? SIDES[String(side_roads)] : []
  const at = new Plan(p.width, p.lanes, islandOf(p), p.clear_height, sides, shape === 'engine' ? 4 : 14)
  if (at.clear < at.width / 2 + 8) throw new ApiError(`Openings for a track ${at.width} mm wide must be at least ${ceil(at.width / 2 + 8)} mm high to print without supports.`, 'clear_height')
  const made = () => pieces(p, at, NOMINAL_GAP)
  const info = { tunnel_side: at.clear - (at.width / 2 + CURB - FLAT_TOP), tunnel_height: at.clear }
  if (shape === 'engine') {
    const r = boreOf(at) - 3
    info.tunnel_side = min(info.tunnel_side, 14 + sqrt(r * r - at.width ** 2 / 4))
    info.tunnel_height = min(at.clear, 14 + r)
  }
  const place = (m: Solid) => m.translate([LONG, 0, 0])
  const ports: EnginePort[] = at.centres.flatMap((y, i): EnginePort[] => {
    const n = i ? String(i + 1) : ''
    return [{ id: `a${n}`, x: 0, y, rotation: 180, elevation: 0, type: 'track', direction: 'both' }, { id: `b${n}`, x: 2 * LONG, y, rotation: 0, elevation: 0, type: 'track', direction: 'both' }] // prettier-ignore
  })
  for (const side of sides) ports.push({ id: side > 0 ? 'left' : 'right', x: LONG, y: side * at.half, rotation: side > 0 ? 90 : 270, elevation: 0, type: 'track', direction: 'both' })
  const parts = (gap: number): Item[] =>
    pieces(p, at, gap).map(({ role, bodies, lay }) => {
      const whole = union(bodies.map(([, s]) => s))
      const item = { note: ` ${role.replaceAll('_', ' ') || 'base'}`, role, solid: place(whole) }
      if (!role) return item
      const lying = lay(whole)
      const [x, y, z] = box(lying)
      return { ...item, flat: lying.translate([-x, -y, -z]) }
    })
  return {
    params: p,
    ports,
    length: 2 * LONG,
    body: () => union(made().flatMap(({ bodies }) => bodies.map(([, s]) => place(s)))),
    split: 'nowhere',
    info,
    parts,
    preview: () => made().flatMap(({ bodies }) => bodies.map(([tone, s]): Body => [tone, place(s)])),
    oneBase: true,
  }
}
