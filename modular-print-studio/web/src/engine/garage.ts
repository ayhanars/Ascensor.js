// Storage grids: garages, wall organisers and display cases. Port of
// backend/studio/garage.py, which explains the design.

import { ApiError } from '../errors'
import type { Design } from '../types'
import type { Info, Module, P } from './generators'
import { g } from './generators'
import { cube, cylinder, extrude, K, outline, own, union, type Solid, type Vec2 } from './kernel'
import { MCS, pocket } from './mcs'

const LIP = 2
const LIP_BACK = 9
const LIP_FRONT = 5
const PAD = 3.5
const PLATE = 2
const BASE = MCS.baseThickness
const POCKET_REACH = MCS.keyHalfLength + 0.6
const SCREW = 4.5
const SCREW_HEAD = 9
const RAD = Math.PI / 180

export type Side = 'left' | 'right' | 'top' | 'bottom'
export type Edge = [side: Side, x: number, z: number]
type Rect = [number, number, number, number]
export interface Block {
  role: '' | 'cover' | 'roof'
  note: string
  flat: Solid
  solid: Solid
  turn: number
  rect?: Rect
  edges: Edge[]
}
/** What the design checks need from a garage or a tower. */
export interface Structure {
  readonly byDesign: boolean // always several parts, whatever the printer
  readonly extent: Vec2 // width and height, from the front
  readonly height: number // on the print bed
  readonly capacity: number
  outerEdges(): Edge[]
  split(bed: number[], clearance: number): Block[] | null
  tooSmallFor(v: Design['vehicle']): string | null
  tipsOver?(top: number): boolean
}

export function rectangleTurn(w: number, h: number, bed: number[]): number | null {
  for (let deg = 0; deg < 180; deg += 3) {
    const c = Math.abs(Math.cos(deg * RAD))
    const s = Math.abs(Math.sin(deg * RAD))
    if (w * c + h * s <= bed[0] + 1e-6 && w * s + h * c <= bed[1] + 1e-6) return deg
  }
  return null
}
const shares = (total: number, parts: number) => Array.from({ length: parts }, (_, i) => Math.floor(total / parts) + (i < total % parts ? 1 : 0))
const sum = (v: number[]) => v.reduce((a, b) => a + b, 0)

export class Grid implements Structure {
  readonly byDesign = false
  readonly extent: Vec2
  readonly capacity: number
  readonly pitch: Vec2
  readonly height: number
  constructor(
    readonly columns: number,
    readonly rows: number,
    readonly opening: Vec2,
    readonly depth: number,
    readonly wall: number,
    readonly cover: string,
    readonly screws: boolean,
    readonly sideOn = false,
  ) {
    this.pitch = [opening[0] + 2 * wall, opening[1] + 2 * wall]
    this.height = BASE + depth
    this.capacity = columns * rows
    this.extent = [columns * this.pitch[0], rows * this.pitch[1]]
  }

  outerEdges = () => this.edges(this.columns, this.rows)

  private cavity(c: number, r: number, columns: number, rows: number): Rect {
    const [pw, ph] = this.pitch
    const t = this.wall
    return [
      c * pw + (c ? t / 2 : t),
      r * ph + (r ? t / 2 : t),
      (c + 1) * pw - (c < columns - 1 ? t / 2 : t),
      (r + 1) * ph - (r < rows - 1 ? t / 2 : t),
    ]
  }

  edges(columns: number, rows: number): Edge[] {
    const [pw, ph] = this.pitch
    const out: Edge[] = []
    for (let r = 0; r < rows; r++) out.push(['left', 0, (r + 0.5) * ph], ['right', columns * pw, (r + 0.5) * ph])
    for (let c = 0; c < columns; c++) out.push(['bottom', (c + 0.5) * pw, 0], ['top', (c + 0.5) * pw, rows * ph])
    return out
  }

  body(columns: number, rows: number, clearance?: number): Solid {
    const [pw, ph] = this.pitch
    const top = this.height
    const w = columns * pw
    const h = rows * ph
    const contours: Vec2[][] = [[[0, 0], [w, 0], [w, h], [0, h]]] // prettier-ignore
    const lips: Solid[] = []
    const z0 = top - LIP_BACK
    const z1 = top - LIP_FRONT
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < columns; c++) {
        const [x0, y0, x1, y1] = this.cavity(c, r, columns, rows)
        contours.push([[x0, y0], [x0, y1], [x1, y1], [x1, y0]]) // prettier-ignore
      }
      const y = this.cavity(0, r, columns, rows)[1]
      const ridge = outline([[y - 0.4, z0], [y, z0], [y + LIP, z0 + LIP], [y, z1], [y - 0.4, z1]]) // prettier-ignore
      lips.push(extrude(ridge, w - 1.2).rotate([90, 0, 90]).translate([0.6, 0, 0]))
    }
    const walls = extrude(own(new K.CrossSection(contours)), top - 1).translate([0, 0, 1])
    const body = walls.add(cube(w, h, BASE)).add(union(lips))
    const holes: Solid[] = []
    if (this.screws)
      for (const c of new Set([0, columns - 1])) {
        const head = cylinder(2.25, SCREW / 2, 24, SCREW_HEAD / 2).translate([0, 0, BASE - 2.25])
        const hole = cylinder(BASE + 2, SCREW / 2, 24).translate([0, 0, -1]).add(head)
        holes.push(hole.translate([(c + 0.5) * pw, (rows - 0.5) * ph, 0]))
      }
    if (clearance !== undefined)
      for (const [side, x, y] of this.edges(columns, rows)) holes.push(pocket(x, y, side === 'left' || side === 'right' ? 0 : 90, clearance))
    return holes.length ? body.subtract(union(holes)) : body
  }

  lid(columns: number, rows: number, gap: number): Solid {
    const [pw, ph] = this.pitch
    const inset = 0.2
    const solid = [cube(columns * pw - 2 * inset, rows * ph - 2 * inset, PLATE).translate([inset, inset, 0])]
    const cuts: Solid[] = []
    const slab = ([x0, y0, x1, y1]: Rect, by: number, z0: number, z1: number) => cube(x1 - x0 - 2 * by, y1 - y0 - 2 * by, z1 - z0).translate([x0 + by, y0 + by, z0])
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < columns; c++) {
        const at = this.cavity(c, r, columns, rows)
        solid.push(slab(at, gap, PLATE - 0.5, PLATE + PAD))
        cuts.push(slab(at, gap + 1.6, PLATE, PLATE + PAD + 1))
        if (this.cover === 'window') cuts.push(slab(at, 5, -1, PLATE + 1))
        else if (c === Math.floor((columns - 1) / 2) && r === Math.floor((rows - 1) / 2))
          cuts.push(cylinder(PLATE + 2, 8, 48).translate([(at[0] + at[2]) / 2, (at[1] + at[3]) / 2, -1]))
      }
    return union(solid).subtract(union(cuts))
  }

  private stand = (flat: Solid) => flat.rotate([90, 0, 0])
  private close = (flat: Solid, columns: number) => flat.rotate([90, 0, 180]).translate([columns * this.pitch[0], -this.height - PLATE, 0])

  whole(): Solid {
    const solid = this.stand(this.body(this.columns, this.rows))
    return this.cover === 'open' ? solid : solid.add(this.close(this.lid(this.columns, this.rows, 0.3), this.columns))
  }

  split(bed: number[], clearance: number): Block[] | null {
    if (this.height > bed[2] + 1e-6) return null
    const [pw, ph] = this.pitch
    const plans: [number, number][] = []
    for (let a = 1; a <= this.columns; a++) for (let b = 1; b <= this.rows; b++) plans.push([a, b])
    plans.sort(([a, b], [c, d]) => a * b - c * d || Math.abs(a - b) - Math.abs(c - d) || a - c)
    const plan = plans.find(([a, b]) => rectangleTurn(shares(this.columns, a)[0] * pw, shares(this.rows, b)[0] * ph, bed) !== null)
    if (!plan) return null
    const widths = shares(this.columns, plan[0])
    const heights = shares(this.rows, plan[1])
    const made = new Map<string, { flat: Solid; lid: Solid | null; turn: number }>()
    const out: Block[] = []
    heights.forEach((rows, j) =>
      widths.forEach((columns, i) => {
        const id = `${columns}x${rows}`
        if (!made.has(id))
          made.set(id, {
            flat: this.body(columns, rows, clearance),
            lid: this.cover === 'open' ? null : this.lid(columns, rows, clearance + 0.1),
            turn: rectangleTurn(columns * pw, rows * ph, bed)!,
          })
        const { flat, lid, turn } = made.get(id)!
        const x = sum(widths.slice(0, i)) * pw
        const z = sum(heights.slice(0, j)) * ph
        const rect: Rect = [x, z, x + columns * pw, z + rows * ph]
        const edges = this.edges(columns, rows).map(([side, ex, ez]): Edge => [side, x + ex, z + ez])
        out.push({ role: '', note: `, ${columns} × ${rows}`, flat, solid: this.stand(flat).translate([x, 0, z]), turn, rect, edges })
        if (lid) out.push({ role: 'cover', note: ` cover, ${columns} × ${rows}`, flat: lid, solid: this.close(lid, columns).translate([x, 0, z]), turn, edges: [] })
      }),
    )
    return out
  }

  tooSmallFor(v: Design['vehicle']): string | null {
    const [across, along] = this.sideOn ? [v.length, v.width] : [v.width, v.length]
    const [w, h, d] = [across + 1, v.height + LIP + 1, along + LIP_BACK + 1]
    if (this.opening[0] >= w && this.opening[1] >= h && this.depth >= d) return null
    return `Openings need to be at least ${g(w)} × ${g(h)} mm and ${g(d)} mm deep.`
  }
}

export function storageGrid(p: P): Module {
  const { cover, mount, parking } = p as unknown as Record<'cover' | 'mount' | 'parking', string>
  const grid = new Grid(p.columns, p.rows, [p.opening_width, p.opening_height], p.depth, p.wall_thickness, cover, mount === 'wall', parking === 'side-on')
  const [pw, ph] = grid.pitch
  const room = 2 * POCKET_REACH + SCREW_HEAD + 0.2
  if (grid.screws && ph < room)
    throw new ApiError(`Openings must be at least ${Math.ceil(room - 2 * grid.wall)} mm high to leave room for the wall screws.`, 'opening_height')
  const port = (id: string, x: number, rotation: number, elevation: number) => ({ id, direction: 'both', x, y: 0, rotation, elevation, type: `grid_${id}` })
  const info: Info = {}
  return {
    params: p,
    // The last port is where a new garage goes by default: on the right.
    ports: [port('bottom', 0, 270, 0), port('left', 0, 180, 0), port('top', 0, 90, grid.rows * ph), port('right', grid.columns * pw, 0, 0)],
    length: 0,
    body: () => grid.whole(),
    split: 'nowhere',
    info,
    grid,
  }
}
