// Road styles: City, Race and Dragon. Port of backend/studio/themes.py, which explains them.

import type { Params } from '../types'
import { OVERCUT, type Module, type Move, type P } from './generators'
import { fromMesh, K, flat as shapeFrom, outline, union, type Solid, type Vec2 } from './kernel'
import type { Path } from './sweep'

const GROOVE = 0.4
const SKIRT = 14
const STEP = 2.5
const NEAR = 2

type Point = [number, number, number]
type Run = [number, number]
type Body = [tone: string, solid: Solid]
/** Something at one place: its middle, half its length, and rings of (along, outward, up). */
type Thing = [s: number, reach: number, rings: Point[][]]
type Ornament = { tone: string; band: Vec2[]; runs: Run[] } | { tone: string; things: Thing[] }
type Mark = [tone: string, s: number, check: number[], outline: Vec2[]]

const range = (n: number) => Array.from({ length: n }, (_, i) => i)
function spread(a: number, b: number, pitch: number): number[] {
  const n = Math.max(0, Math.floor((b - a) / pitch + 0.5))
  return range(n).map((i) => a + ((b - a) * (i + 0.5)) / n)
}

/** One road of a piece, for placing things along it. */
class Road {
  readonly length: number
  readonly thick: number
  readonly wall: number
  readonly ridge?: number
  readonly halfAt: (s: number) => number
  private frames = new Map<number, { x: number; y: number; sin: number; cos: number; z: number; lean: number }>()
  constructor(
    module: Module,
    readonly path: Path,
    readonly move: Move,
  ) {
    const p = module.params
    this.length = path.length
    this.thick = p.wall_thickness
    this.wall = module.eave ?? p.wall_height
    this.ridge = module.ridge
    this.halfAt = module.halfAt ?? (() => p.width / 2)
  }
  frame(s: number) {
    let f = this.frames.get(s)
    if (!f) {
      const at = this.path.frame(s)
      const [x, y, turn] = this.move
      const a = (turn * Math.PI) / 180
      const [c, n] = [Math.cos(a), Math.sin(a)]
      f = { x: at.x * c - at.y * n + x, y: at.x * n + at.y * c + y, sin: Math.sin(at.heading + a), cos: Math.cos(at.heading + a), z: at.z, lean: Math.tan(at.bank) }
      this.frames.set(s, f)
    }
    return f
  }
  at(s: number, u: number, z: number): Point {
    const { x, y, sin, cos } = this.frame(s)
    return [x - u * sin, y + u * cos, z]
  }
  surface(s: number, u: number): number {
    const { z, lean } = this.frame(s)
    return z + (this.halfAt(s) - u) * lean
  }
  /** A point `v` outside the edge of the road and `h` over the wall. Side 0 is a tunnel's ridge. */
  beside(side: number, s: number, v: number, h: number): Point {
    if (!side) return this.at(s, v, this.surface(s, 0) + this.ridge! + h)
    const half = this.halfAt(s)
    return this.at(s, side * (half + v), this.surface(s, side * half) + this.wall + h)
  }
  bends(at: number): boolean {
    let s = at
    for (const [length, k] of this.path.segments) {
      if (s <= length) return Math.abs(k) > 1e-9
      s -= length
    }
    return false
  }
}

/** Closed bodies that don't touch each other, collected into one mesh. */
class Shape {
  private points: number[] = []
  private tris: number[] = []
  get empty() {
    return !this.points.length
  }
  /** Joins convex outlines with equally many points, and closes both ends. */
  loft(rings: Point[][]) {
    const n = rings[0].length
    const first = this.points.length / 3
    const tris: [number, number, number][] = []
    for (let r = 0; r < rings.length - 1; r++)
      for (let i = 0; i < n; i++) {
        const a = r * n + i
        const b = r * n + ((i + 1) % n)
        tris.push([a, b, a + n], [b, b + n, a + n])
      }
    const last = (rings.length - 1) * n
    for (let i = 1; i < n - 1; i++) tris.push([0, i + 1, i], [last, last + i, last + i + 1])
    const v = rings.flat()
    const o = v.map((p) => [p[0] - v[0][0], p[1] - v[0][1], p[2] - v[0][2]])
    let volume = 0
    for (const [i, j, k] of tris) {
      const [a, b, c] = [o[i], o[j], o[k]]
      volume += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])
    }
    // Mirrored on the other side of the road, so check which way is out.
    for (const [a, b, c] of tris) this.tris.push(a + first, (volume < 0 ? c : b) + first, (volume < 0 ? b : c) + first)
    for (const p of v) this.points.push(...p)
  }
  solid(ground = -Infinity): Solid {
    const whole = fromMesh(new Float64Array(this.points), this.tris)
    return this.points.some((v, i) => i % 3 === 2 && v < ground) ? whole.trimByPlane([0, 0, 1], ground) : whole
  }
}

class Theme {
  private roads: Road[]
  private spots: Point[][]
  readonly zones: [number, number, number][]
  constructor(
    private module: Module,
    private style: string,
  ) {
    this.roads = (module.roads ?? [[module.path!, [0, 0, 0] as Move]]).map(([path, move]) => new Road(module, path, move))
    this.spots = this.roads.map((road) => range(Math.floor(road.length / 3) + 1).map((i) => road.at(3 * i, 0, 0)))
    this.zones = module.zones ?? [[0, module.length, 0]]
  }

  private clear(i: number, s: number, u: number, room: number): boolean {
    const [x, y] = this.roads[i].at(s, u, 0)
    return this.spots.every((spots, j) => j === i || spots.every(([a, b]) => Math.hypot(x - a, y - b) >= room))
  }

  /** Stretches of a side of a road that no other road comes near. */
  private runs(i: number, side: number, zone: [number, number, number]): Run[] {
    if (this.roads.length === 1) return [[zone[0], zone[1]]]
    const road = this.roads[i]
    const n = Math.ceil(road.length / 2)
    const out: Run[] = []
    let start: number | null = null
    for (let k = 0; k <= n; k++) {
      const s = (road.length * k) / n
      const v = road.halfAt(s) + road.thick + NEAR
      const free = this.clear(i, s, side * v, v - 0.15)
      if (free && start === null) start = s
      if (start !== null && (!free || k === n)) {
        const end = free ? s : (road.length * (k - 1)) / n
        if (end - start > 4) out.push([start, end])
        start = null
      }
    }
    return out
  }

  /** One solid per colour, for a stretch of the road or for one part of the piece. */
  ornaments(part: number | null = null, s0 = -1, s1 = Infinity): Body[] {
    const out = new Map<string, Solid[]>()
    const put = (tone: string, s: Solid) => void (out.get(tone)?.push(s) ?? out.set(tone, [s]))
    for (const zone of this.zones) {
      if (part !== null && zone[2] !== part) continue
      this.roads.forEach((road, i) => {
        for (const side of [1, -1])
          for (const run of this.runs(i, side, zone))
            for (const ornament of STYLES[this.style](road, side, run)) {
              const shape = new Shape()
              if ('band' in ornament) {
                for (const [from, to] of ornament.runs) {
                  const a = Math.max(from, s0)
                  const b = Math.min(to, s1)
                  if (b - a > 0.01) shape.loft(road.path.stations(a, b, road.halfAt(0)).map((s) => ornament.band.map(([v, h]) => road.beside(side, s, v, h))))
                }
              } else
                for (const [s, reach, rings] of ornament.things) {
                  const a = s - reach
                  const b = s + reach
                  if (a < run[0] || b > run[1] || b <= s0 || a >= s1) continue
                  const bent = rings.map((ring) => ring.map(([d, v, h]) => road.beside(side, s + d, v, h)))
                  if (a >= s0 && b <= s1) {
                    shape.loft(bent)
                    continue
                  }
                  const single = new Shape() // lies across a joint: cut it there
                  single.loft(bent)
                  let cut = single.solid(0)
                  for (const [at, way] of [[s0, 1], [s1, -1]]) // prettier-ignore
                    if (a < at && at < b) {
                      const { x, y, sin, cos } = road.frame(at)
                      cut = cut.trimByPlane([way * cos, way * sin, 0], way * (x * cos + y * sin))
                    }
                  put(ornament.tone, cut)
                }
              if (!shape.empty) put(ornament.tone, shape.solid(0))
            }
        if (road.ridge && this.style === 'dragon') {
          const shape = new Shape()
          for (const [s, reach, rings] of spikes([0, road.length], -1.6, 1.6))
            if (s - reach >= Math.max(s0, 0) && s + reach <= Math.min(s1, road.length)) shape.loft(rings.map((ring) => ring.map(([d, v, h]) => road.beside(0, s + d, v, h))))
          if (!shape.empty) put('spike', shape.solid())
        }
      })
    }
    const gap = this.module.void?.()
    return [...out].map(([tone, s]) => [tone, gap ? union(s).subtract(gap) : union(s)])
  }

  /** The marks as bodies between two heights over the road. */
  marks(low: number, high: number, s0 = 0, s1 = Infinity): Body[] {
    const out = new Map<string, Solid[]>()
    this.roads.forEach((road, i) => {
      const a = Math.max(0, s0)
      const b = Math.min(road.length, s1)
      const [from, to] = this.module.busy ?? [0, 0]
      const keep = (s: number, us: number[]) =>
        !(from < s && s < to) && (this.roads.length === 1 || us.every((u) => [-6, 6].every((d) => this.clear(i, s + d, u, road.halfAt(s) + 1))))
      const tones = new Map<string, Vec2[][]>()
      for (const [tone, s, us, shape] of MARKS[this.style](road, this.module)) if (keep(s, us)) void (tones.get(tone)?.push(shape) ?? tones.set(tone, [shape]))
      for (const [tone, shapes] of tones) {
        const flat = shapeFrom(shapes).intersect(outline([[a, -500], [b, -500], [b, 500], [a, 500]])) // prettier-ignore
        if (flat.isEmpty()) continue
        const plate = bent(road, flat.toPolygons() as Vec2[][], low, high)
        void (out.get(tone)?.push(plate) ?? out.set(tone, [plate]))
      }
    })
    return [...out].map(([tone, s]) => [tone, union(s)])
  }

  dress(plain: Solid, part: number | null = null, s0 = -1, s1 = Infinity): Solid {
    const solid = union([plain, ...this.ornaments(part, s0, s1).map(([, s]) => s)])
    const cuts = this.marks(-GROOVE, 1, s0, s1).map(([, s]) => s)
    return cuts.length ? solid.subtract(union(cuts)) : solid
  }

  /** The road, the walls, the marks as if filled with colour, and the ornaments. */
  preview(plain: Solid): Body[] {
    const middle = union(
      this.roads.map((road) => {
        const shape = new Shape()
        shape.loft(
          road.path.stations(-OVERCUT, road.length + OVERCUT, road.halfAt(0)).map((s) => {
            const h = road.halfAt(Math.min(Math.max(s, 0), road.length))
            return [road.at(s, -h, -1), road.at(s, h, -1), road.at(s, h, road.surface(s, h) + 1), road.at(s, -h, road.surface(s, -h) + 1)]
          }),
        )
        return shape.solid()
      }),
    )
    const cuts = this.marks(-GROOVE, 1).map(([, s]) => s)
    const ground = plain.intersect(middle)
    return [['road', cuts.length ? ground.subtract(union(cuts)) : ground], ['wall', plain.subtract(middle)], ...this.marks(-GROOVE - 0.1, -0.1), ...this.ornaments()]
  }
}

/** A flat drawing as a thin plate that follows the road. */
function bent(road: Road, drawing: Vec2[][], low: number, high: number): Solid {
  const outlines = drawing.map((shape) =>
    shape.flatMap(([ax, ay], i) => {
      const [bx, by] = shape[(i + 1) % shape.length]
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / STEP - 1e-6))
      return range(n).map((k): Vec2 => [ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n])
    }),
  )
  const points = outlines.flat()
  const n = points.length
  const verts = new Float64Array([low, high].flatMap((h) => points.flatMap(([s, u]) => road.at(s, u, road.surface(s, u) + h))))
  const tris: number[] = []
  for (const [a, b, c] of K.triangulate(outlines)) tris.push(c, b, a, a + n, b + n, c + n)
  let first = 0
  for (const o of outlines) {
    for (let k = 0; k < o.length; k++) {
      const a = first + k
      const b = first + ((k + 1) % o.length)
      tris.push(a, b, a + n, b, b + n, a + n)
    }
    first += o.length
  }
  return fromMesh(verts, tris)
}

// ------------------------------------------------------------ what each style has

/** Something round on the wall, `v` from the road: (radius, height) from the bottom up. Flat where it would reach over the road. */
function post(s: number, turns: Vec2[], v: number, sides = 12): Thing {
  const ring = (r: number, h: number) => range(sides).map((k): Point => [r * Math.cos((2 * Math.PI * k) / sides), Math.max(0.1, v + r * Math.sin((2 * Math.PI * k) / sides)), h])
  return [s, Math.max(...turns.map(([r]) => r)), turns.map(([r, h]) => ring(r, h))]
}

function city({ thick: t }: Road, _side: number, run: Run): Ornament[] {
  const rail: Vec2[] = [[0.3, -0.5], [t - 0.2, -3.9], [t + 0.9, -2.8], [t + 0.9, 0.9], [0.3, 0.9]] // prettier-ignore
  const rib = (s: number): Thing => [s, 1.7, [-1.7, 1.7].map((d) => [[d, t - 0.2, -SKIRT], [d, t + 0.9, -SKIRT + 1.1], [d, t + 0.9, -1], [d, t - 0.2, -1]])] // prettier-ignore
  const lamps = spread(run[0], run[1], 55)
  const pole: Vec2[] = [[0.3, -SKIRT], [1.9, -SKIRT + 1.6], [1.9, 1], [1.3, 1.6], [1.3, 4], [2.2, 4.9], [2.2, 5.5]] // prettier-ignore
  const lamp: Vec2[] = [[1.9, 5.3], [2.1, 7.3], [1.3, 8.5], [0.4, 9]] // prettier-ignore
  return [
    { tone: 'rail', runs: [run], band: rail },
    { tone: 'rib', things: spread(run[0], run[1], 11).map(rib) },
    { tone: 'post', things: lamps.map((s) => post(s, pole, t - 0.1)) },
    { tone: 'lamp', things: lamps.map((s) => post(s, lamp, t - 0.1)) },
  ]
}

function race({ thick: t }: Road, _side: number, run: Run): Ornament[] {
  const [a, b] = run
  const band = (v: number, out: number, up: number): Vec2[] => [[v, -SKIRT], [t - 0.2, -SKIRT], [t + out, -SKIRT + 0.2 + out], [t + out, up], [v, up]] // prettier-ignore
  const n = 2 * Math.max(1, Math.floor((b - a) / 20 + 0.5))
  const red = range(n / 2).map((i): Run => [a + ((b - a) * 2 * i) / n, a + ((b - a) * (2 * i + 1)) / n])
  const tyres: Vec2[] = [[0.3, -SKIRT], [1.7, -SKIRT + 1.4]] // prettier-ignore
  for (const k of range(6)) {
    const h = -SKIRT + 1.5 + 2.9 * k
    tyres.push([1.6, h], [2.15, h + 0.7], [2.15, h + 2.1], [1.6, h + 2.8])
  }
  const stacks = spread(a, b, 60).flatMap((s) => [-4.6, 0, 4.6].map((d) => s + d))
  return [
    { tone: 'white', runs: [run], band: band(0.3, 0.5, 0.4) },
    { tone: 'stripe', runs: red, band: band(0.2, 1.1, 1) },
    { tone: 'tyre', things: stacks.map((s) => post(s, tyres, t - 0.1)) },
  ]
}

function spikes(run: Run, v0: number, v1: number): Thing[] {
  const mid = (v0 + v1) / 2
  return spread(run[0], run[1], 12).map((s, k) => {
    const tall = k % 2 ? 6 : 9
    const ring = (a: number, b: number, w: number, h: number): Point[] => [[a, mid + (v0 - mid) * w, h], [b, mid + (v0 - mid) * w, h], [b, mid + (v1 - mid) * w, h], [a, mid + (v1 - mid) * w, h]] // prettier-ignore
    return [s, 5.2, [ring(-5, 5, 1, -0.5), ring(-4.8, 2, 0.8, 0.45 * tall), ring(-5.2, -4.6, 0.3, tall)]]
  })
}

function dragon(road: Road, side: number, run: Run): Ornament[] {
  const { thick: t } = road
  const [a, b] = run
  const n = Math.max(1, Math.floor((b - a) / 7.5 + 0.5))
  const wide = (b - a) / n
  const scales: Thing[] = []
  for (const row of range(3)) {
    const h = -4.1 - 3.8 * row
    for (const k of range(n - (row % 2))) {
      const s = a + wide * (k + (row % 2 ? 1 : 0.5))
      if (road.surface(s, side * road.halfAt(s)) + road.wall + h < 3.8) continue
      const x = wide / 2 - 0.06
      const kite = (f: number, v: number, up = 0): Point[] => [[-x * f, v, h + up], [0, v, h - 3.7 * f + up], [x * f, v, h + up], [0, v, h + 3.7 * f + up]] // prettier-ignore
      scales.push([s, x, [kite(1, t - 0.3), kite(1, t + 0.25), kite(0.12, t + 1.5, 0.5)]])
    }
  }
  return [{ tone: 'scale', things: scales }, { tone: 'spike', things: spikes(run, 0.15, t - 0.05) }] // prettier-ignore
}

const STYLES: Record<string, (road: Road, side: number, run: Run) => Ornament[]> = { city, race, dragon }

const rect = (s0: number, s1: number, u0: number, u1: number): Vec2[] => [[s0, u0], [s1, u0], [s1, u1], [s0, u1]] // prettier-ignore

function cityMarks(road: Road, module: Module): Mark[] {
  const L = road.length
  const out: Mark[] = []
  const crossing = L >= 100 && !module.busy && !module.roads && !module.zones
  const spots = spread(0, L, 10)
  const w = L / spots.length / 2
  for (const side of [1, -1])
    for (const s of spots) {
      // Follows the edge where the width changes; neighbours overlap a little.
      const edge = (at: number) => side * (road.halfAt(Math.min(Math.max(at, 0), L)) - 3)
      const a = edge(s - w)
      const b = edge(s + w)
      out.push(['edge', s, [edge(s)], [[s - w - 0.01, a - 0.6], [s + w + 0.01, b - 0.6], [s + w + 0.01, b + 0.6], [s - w - 0.01, a + 0.6]]]) // prettier-ignore
    }
  for (const s of spread(0, L, 20)) if (!crossing || Math.abs(s - L / 2) > 20) out.push(['line', s, [0], rect(s - 6, s + 6, -1, 1)])
  if (crossing) {
    const h = road.halfAt(L / 2) - 6
    for (const u of spread(-h, h, 8)) out.push(['edge', L / 2, [u], rect(L / 2 - 7, L / 2 + 7, u - 2, u + 2)])
    for (const d of [-11, 11]) out.push(['edge', L / 2, [0], rect(L / 2 + d - 0.8, L / 2 + d + 0.8, -h, h)])
  }
  if (L >= 70) {
    const s = 0.2 * L
    const u = -road.halfAt(s) / 2
    const arc = (r: number, a0: number, a1: number) =>
      range(7).map((k): Vec2 => {
        const a = ((a0 + ((a1 - a0) * k) / 6) * Math.PI) / 180
        return [s + r * Math.cos(a), u + r * Math.sin(a)]
      })
    for (const q of range(4)) out.push(['cover', s, [u], [...arc(5.4, 90 * q + 4, 90 * q + 86), ...arc(4.2, 90 * q + 86, 90 * q + 4)]])
    for (const d of [-2, 0, 2]) out.push(['cover', s, [u], rect(s + d - 0.5, s + d + 0.5, u - 2.6, u + 2.6)])
  }
  return out
}

function raceMarks(road: Road, module: Module): Mark[] {
  return spread(0, road.length, 27).flatMap((s, k): Mark[] => {
    const h = road.halfAt(s)
    if (road.bends(s) || module.roads)
      return [-5, 1.5].map((d) => ['line', s, [-8, 8], [[s + d, -8], [s + d + 3, -8], [s + d + 7, 0], [s + d + 3, 8], [s + d, 8], [s + d + 4, 0]]]) // prettier-ignore
    // A box on the starting grid, left and right in turn.
    const u = (k % 2 ? 1 : -1) * h * 0.48
    const w = h * 0.34
    return [['line', s, [u], [[s - 3, u - w], [s + 6, u - w], [s + 6, u + w], [s - 3, u + w], [s - 3, u + w - 1.5], [s + 4.2, u + w - 1.5], [s + 4.2, u - w + 1.5], [s - 3, u - w + 1.5]]]] // prettier-ignore
  })
}

function dragonMarks(road: Road): Mark[] {
  return spread(0, road.length, 11).map((s) => {
    const h = road.halfAt(s) - 4
    const line = (d: number) => range(13).map((i): Vec2 => [s - 2.5 + d + 5 * (1 - ((i - 6) / 6) ** 2), (h * (i - 6)) / 6])
    return ['belly', s, [-h, 0, h], [...line(0), ...line(1.3).reverse()]]
  })
}

const MARKS: Record<string, (road: Road, module: Module) => Mark[]> = { city: cityMarks, race: raceMarks, dragon: dragonMarks }

// ------------------------------------------------------------------------- use

/** Adds the road styles to a generator of track pieces. */
export const themed =
  (make: (p: P) => Module) =>
  (p: P): Module => {
    const plain = make(p)
    const style = String((p as unknown as Params).theme ?? 'plain')
    if (style === 'plain') return plain
    const theme = new Theme(plain, style)
    const whole = () => plain.body(0, plain.length)
    const zoned = new Set(theme.zones.map((z) => z[2]))
    return {
      ...plain,
      body: plain.split === 'nowhere' ? () => theme.dress(whole()) : (a, b) => theme.dress(plain.body(a, b), null, a, b),
      parts: plain.parts && ((gap) => plain.parts!(gap).map((i, n) => (zoned.has(n) ? { ...i, solid: theme.dress(i.solid, n) } : i))),
      preview: () => {
        const [first, ...extra] = plain.preview?.() ?? [['', whole()] as Body]
        return [...theme.preview(first[1]), ...extra]
      },
    }
  }
