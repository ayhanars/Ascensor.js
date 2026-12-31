// Parking towers: open levels that stack on pegs. Port of
// backend/studio/tower.py, which explains the design.

import type { Design } from '../types'
import { rectangleTurn, type Block, type Structure } from './garage'
import { g, type Module, type P } from './generators'
import { cube, extrude, K, outline, own, union, type Solid, type Vec2 } from './kernel'
import { MCS } from './mcs'

const BASE = MCS.baseThickness
const POST = 10
const PEG = 5
const PEG_HEIGHT = 4.5
const SOCKET_DEPTH = 5
const RAIL = 2.4
const RAIL_HEIGHT = 8
const LIP = 2
const LIP_LENGTH = 4
const ROOF = 3
const BOSS = ROOF + 3.5
const NOMINAL_GAP = 0.2

export class Tower implements Structure {
  readonly byDesign = true
  readonly extent: Vec2
  readonly rise: number
  readonly deep: number
  readonly height: number
  readonly capacity: number
  constructor(
    readonly bays: number,
    readonly levels: number,
    readonly bay: Vec2,
    readonly clear: number,
    readonly roof: boolean,
  ) {
    this.rise = BASE + clear
    this.deep = bay[1] + RAIL + LIP_LENGTH
    this.height = this.rise + PEG_HEIGHT
    this.capacity = bays * levels
    this.extent = [bays * (bay[0] + POST) + POST, levels * this.rise + (roof ? BOSS : 0)]
  }

  outerEdges = () => []

  private posts(solid: Solid): Solid {
    const all: Solid[] = []
    for (let i = 0; i <= this.bays; i++) for (const y of [-POST / 2, POST / 2 - this.deep]) all.push(solid.translate([POST / 2 + i * (this.bay[0] + POST), y, 0]))
    return union(all)
  }

  private socket(gap: number): Solid {
    const size = PEG + 2 * gap
    return cube(size, size, SOCKET_DEPTH + 1).translate([-size / 2, -size / 2, -1])
  }

  level(gap: number): Solid {
    const w = this.extent[0]
    const d = this.deep
    const ridge = outline([[-d, BASE - 1], [-d + LIP_LENGTH, BASE - 1], [-d + LIP_LENGTH, BASE], [-d + LIP, BASE + LIP], [-d, BASE]]) // prettier-ignore
    const a = PEG / 2
    const b = a - 1
    // Straight to 3.5 mm, then narrowing towards a point 1 mm above the peg.
    const c = b + 1 - (PEG_HEIGHT - 3.5) / (PEG_HEIGHT + 1 - 3.5)
    const square = (r: number, z: number) => [[-r, -r, z], [r, -r, z], [r, r, z], [-r, r, z]] as [number, number, number][] // prettier-ignore
    const peg = own(K.Manifold.hull([...square(a, 0), ...square(a, 3.5), ...square(c, PEG_HEIGHT)])).translate([0, 0, this.rise])
    return union([
      cube(w, d, BASE).translate([0, -d, 0]),
      cube(w, RAIL, BASE + RAIL_HEIGHT).translate([0, -RAIL, 0]),
      cube(RAIL, d, BASE + RAIL_HEIGHT).translate([0, -d, 0]),
      cube(RAIL, d, BASE + RAIL_HEIGHT).translate([w - RAIL, -d, 0]),
      extrude(ridge, w).rotate([90, 0, 90]),
      this.posts(cube(POST, POST, this.rise).translate([-POST / 2, -POST / 2, 0])),
      this.posts(peg),
    ]).subtract(this.posts(this.socket(gap)))
  }

  top(gap: number): Solid {
    const plate = cube(this.extent[0], this.deep, ROOF).translate([0, -this.deep, 0])
    const boss = cube(POST, POST, BOSS).translate([-POST / 2, -POST / 2, 0])
    return plate.add(this.posts(boss)).subtract(this.posts(this.socket(gap).rotate([180, 0, 0]).translate([0, 0, BOSS])))
  }

  private cap = (flat: Solid) => flat.rotate([180, 0, 0]).translate([0, -this.deep, this.levels * this.rise + BOSS])

  whole(): Solid {
    const one = this.level(NOMINAL_GAP)
    const solids = Array.from({ length: this.levels }, (_, i) => one.translate([0, 0, i * this.rise]))
    if (this.roof) solids.push(this.cap(this.top(NOMINAL_GAP)))
    return union(solids)
  }

  split(bed: number[], clearance: number): Block[] | null {
    const [w, h] = this.extent
    const turn = rectangleTurn(w, this.deep, bed)
    if (this.height > bed[2] + 1e-6 || turn === null) return null
    const flat = this.level(clearance)
    const out: Block[] = Array.from({ length: this.levels }, (_, i) => {
      const z = i * this.rise
      return { role: '', note: ' level', flat, solid: flat.translate([0, 0, z]), turn, rect: [0, z, w, z + this.rise], edges: [] }
    })
    if (this.roof) {
      const lid = this.top(clearance)
      out.push({ role: 'roof', note: ' roof', flat: lid, solid: this.cap(lid), turn, rect: [0, this.levels * this.rise, w, h], edges: [] })
    }
    return out
  }

  tooSmallFor(v: Design['vehicle']): string | null {
    const [w, d, h] = [v.width + 1, v.length + 1, v.height + LIP + 1]
    if (this.bay[0] >= w && this.bay[1] >= d && this.clear >= h) return null
    return `Bays need to be at least ${g(w)} mm wide, ${g(d)} mm long and ${g(h)} mm high.`
  }

  tipsOver = (top: number) => top > 5 * Math.min(this.extent[0], this.deep)
}

export function parkingTower(p: P): Module {
  const covered = (p as unknown as { roof: string }).roof === 'covered'
  const tower = new Tower(p.bays, p.levels, [p.bay_width, p.bay_length], p.clear_height, covered)
  const port = (id: string, rotation: number, elevation: number) => ({ id, direction: 'both', x: 0, y: 0, rotation, elevation, type: `tower_${id}` })
  return {
    params: p,
    ports: [port('bottom', 270, 0), ...(covered ? [] : [port('top', 90, tower.levels * tower.rise)])],
    length: 0,
    body: () => tower.whole(),
    split: 'nowhere',
    info: {},
    grid: tower,
  }
}
