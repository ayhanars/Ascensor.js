// A parking tower that is part of the road. Port of backend/studio/road_tower.py,
// which explains how it is built up.

import { ApiError } from '../errors'
import { BASE, FLAT_END, smoothstep, trackBody, type Item, type Module, type P } from './generators'
import { hullOf, union, type Solid } from './kernel'
import { hook, slot } from './mcs'
import { block } from './roadhouse'
import { Path } from './sweep'

const RAD = Math.PI / 180
const NOMINAL_GAP = 0.2
const POST = 10
const PEG = 5
const PEG_HEIGHT = 4.5
const SOCKET = 5
const BOSS = 8
const FOOT = 18
const SINK = 3
const CORE = 24

/** A place seen from above: x, y and a turn in degrees. */
type Spot = [x: number, y: number, turn: number]

function peg(z: number): Solid {
  const a = PEG / 2
  const b = a - 1
  return hullOf([block(-a, -a, z - 1, a, a, z + 3.5), block(-b, -b, z, b, b, z + PEG_HEIGHT)])
}

export function roadTower(p: P): Module {
  const { turns, bays, storey: rise, bay_length: bay, wall_thickness: t } = p
  const half = p.width / 2
  const wall = BASE + p.wall_height
  const clear = 0.75 * rise - BASE - 3
  if (clear < 15) throw new ApiError('Storeys must be at least 30 mm apart.', 'storey')
  const radius = half + t + CORE
  const pitch = p.width + POST
  const span = bays * pitch + POST
  const back = half + bay + t
  const step = rise / 4
  const quarter = (radius * Math.PI) / 2
  const climb = (s: number) => 2 * step * smoothstep((s - FLAT_END) / (2 * quarter - 2 * FLAT_END))
  const lift = step - SINK
  const paths = [0, lift].map((low) => new Path([[2 * quarter, 1 / radius]], (s) => BASE + climb(s) - low, undefined, false))
  const gateX = (i: number) => i * pitch + POST + half

  /** Adds posts with pegs and sockets, and the road joints. */
  function finish(solid: Solid[], spots: Spot[], above: boolean, hooks: Solid[], slots: Spot[], gap: number, joints: boolean, cuts: Solid[] = []) {
    const post = [block(-POST / 2, -POST / 2, 0, POST / 2, POST / 2, above ? rise : Math.max(BOSS, wall))]
    if (above) post.push(peg(rise))
    const column = union(post)
    const s = PEG / 2 + gap
    const hole = block(-s, -s, -1, s, s, SOCKET)
    const at = (m: Solid, [x, y, turn]: Spot) => m.rotate([0, 0, turn]).translate([x, y, 0])
    return union([...solid, ...spots.map((q) => at(column, q)), ...(joints ? hooks : [])]).subtract(
      union([...spots.map((q) => at(hole, q)), ...cuts, ...(joints ? slots.map((q) => slot(...q, gap, wall + 20)) : [])]),
    )
  }

  const backPosts = Array.from({ length: bays + 1 }, (_, i): Spot => [POST / 2 + i * pitch, -back + POST / 2, 0])
  const deckSpots = [...backPosts, ...[15, span - 15].map((x): Spot => [x, half + t + POST / 2 - 0.5, 0])]
  function deck(first: boolean, last: boolean, above: boolean, gap: number, joints: boolean) {
    const solid = [
      block(0, -back, 0, span, half + t, BASE),
      block(0, half, 0, span, half + t, wall),
      block(0, -back, 0, span, -back + t, wall),
      ...backPosts.map((_, i) => block(i * pitch, -back, 0, i * pitch + POST, -half, wall)),
    ]
    const ends: Spot[] = [[0, 0, 180], [span, 0, 0]] // prettier-ignore
    // A raised road at the exit reaches down past the decks below it.
    const cuts = last ? [] : [slot(gateX(bays - 1), -back, 270, gap + 0.3, wall)]
    if (first || last) {
      const gate = gateX(first ? 0 : bays - 1)
      cuts.push(block(gate - half, -back - 1, BASE, gate + half, -back + t + 1, wall + 1))
      ends[first ? 0 : 1] = [gate, -back, 270]
      solid.push(first ? block(0, -half - 1, 0, t, half + 1, wall) : block(span - t, -half - 1, 0, span, half + 1, wall))
    }
    return finish(solid, deckSpots, above, ends.map((e) => hook(...e, 0, BASE)), ends, gap, joints, cuts)
  }

  const outside = radius + half + t + POST / 2 - 0.5
  const inside = radius - half - t - POST / 2 + 0.5
  const turnSpots = (second: boolean) =>
    ([[22, outside], [68, outside], [45, inside]] as const).map(([deg, r]): Spot => { // prettier-ignore
      const a = deg + (second ? 90 : 0)
      return [r * Math.sin(a * RAD), radius - r * Math.cos(a * RAD), a]
    })
  function turn(second: boolean, above: boolean, gap: number, joints: boolean) {
    const path = paths[Number(second)]
    const s0 = second ? quarter : 0
    const body = trackBody(path, p)
    const ends = ([[s0, 180], [s0 + quarter, 0]] as const).map(([s, turned]): Spot => { // prettier-ignore
      const f = path.frame(s)
      return [f.x, f.y, f.heading / RAD + turned]
    })
    const top = BASE + rise
    // Cut from the road as it continues, so the joint follows the slope.
    const hooks = [body(s0 - 12, s0 + 1).intersect(hook(...ends[0], 0, top)), body(s0 + quarter - 1, s0 + quarter + 12).intersect(hook(...ends[1], 0, top))]
    return finish([body(s0, s0 + quarter)], turnSpots(second), above, hooks, ends, gap, joints)
  }

  const leg = (height: number) => union([block(-FOOT / 2, -FOOT / 2, 0, FOOT / 2, FOOT / 2, 2), block(-POST / 2, -POST / 2, 0, POST / 2, POST / 2, height), peg(height)])
  const over = (m: Solid, z: number) => m.rotate([0, 0, 180]).translate([span, 2 * radius, z])

  function parts(gap: number, joints = true): Item[] {
    const out: Item[] = []
    const made = new Map<string, Solid>()
    const add = (key: string, note: string, role: string, make: () => Solid, put: (m: Solid) => Solid) => {
      const flat = made.get(key) ?? make()
      made.set(key, flat)
      out.push({ note, role, solid: put(flat), flat })
    }
    for (let k = 0; k < turns; k++) {
      const z = k * rise
      const above = k < turns - 1
      if (k) add('deck true', ' deck', 'deck', () => deck(false, false, true, gap, joints), (m) => m.translate([0, 0, z]))
      else add('entrance', ' entrance deck', 'entrance', () => deck(true, false, true, gap, joints), (m) => m)
      add(`deck ${above}`, above ? ' deck' : ' last deck', 'deck', () => deck(false, false, above, gap, joints), (m) => over(m, z + 2 * step))
      for (const second of [false, true]) {
        const note = ` ${above ? '' : 'last '}turn ${second ? 'B' : 'A'}`
        const make = () => turn(second, above, gap, joints)
        const up = second ? lift : 0
        add(`${note} ${above}`, note, 'turn', make, (m) => m.translate([span, 0, z + up]))
        add(`${note} ${above}`, note, 'turn', make, (m) => m.rotate([0, 0, 180]).translate([0, 2 * radius, z + 2 * step + up]))
      }
    }
    add('top', ' top deck', 'top', () => deck(false, true, false, gap, joints), (m) => m.translate([0, 0, turns * rise]))
    const far = ([x, y, a]: Spot): Spot => [-x, 2 * radius - y, a]
    const legs: [number, Spot[]][] = [
      [lift, turnSpots(true).map(([x, y, a]) => [x + span, y, a])],
      [2 * step, [...deckSpots.map(([x, y, a]): Spot => [span - x, 2 * radius - y, a]), ...turnSpots(false).map(far)]],
      [2 * step + lift, turnSpots(true).map(far)],
    ]
    for (const [height, spots] of legs)
      for (const [x, y, a] of spots) add(`leg ${height}`, ` leg, ${Number(height.toPrecision(6))} mm`, 'leg', () => leg(height), (m) => m.rotate([0, 0, a]).translate([x, y, 0]))
    return out
  }

  const preview = () => {
    const groups = new Map<string, Solid[]>()
    for (const { role, solid } of parts(NOMINAL_GAP)) {
      const tone = role === 'entrance' || role === 'top' ? 'deck' : role
      groups.set(tone, [...(groups.get(tone) ?? []), solid])
    }
    return [...groups].map(([tone, solids]): [string, Solid] => [tone, union(solids)])
  }

  const hooks: Module['info']['hooks'] = []
  const slope = climb(quarter) - climb(quarter - 10)
  const joints = [
    [span, 0, 0, 0, 0, 0], [span + radius, radius, 90, 0, lift, step - slope], [span, 2 * radius, 180, lift, 2 * step, 2 * step],
    [0, 2 * radius, 180, 2 * step, 2 * step, 2 * step], [-radius, radius, 270, 2 * step, 2 * step + lift, 3 * step - slope], [0, 0, 0, 2 * step + lift, 4 * step, 4 * step],
  ] // prettier-ignore
  for (let k = 0; k < turns; k++)
    for (const [x, y, a, before, after, road] of joints) {
      const z = k * rise
      hooks.push([x, y, a, z + before, z + road + BASE], [x, y, (a + 180) % 360, z + after, z + road + BASE])
    }
  const gate = (id: string, i: number, elevation: number) => ({ id, direction: 'both', x: gateX(i), y: -back, rotation: 270, elevation, type: 'track' })
  return {
    params: p,
    ports: [gate('a', 0, 0), gate('b', bays - 1, turns * rise)],
    length: 0,
    body: () => union(parts(NOMINAL_GAP, false).map((i) => i.solid)),
    split: 'nowhere',
    info: { radius, crest_radius: (2 * quarter - 2 * FLAT_END) ** 2 / (12 * step), storey_clear: clear, bay_length: bay, capacity: bays * (2 * turns + 1) - 2, hooks },
    parts,
    preview,
    joined: true,
  }
}
