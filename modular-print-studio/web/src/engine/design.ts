// Turns a design into checked, printable parts. Port of backend/studio/design.py.

import printerFile from '../../../backend/studio/printers.json'
import { ApiError } from '../errors'
import type { Design, Issue, Params, Piece, Pose, Printer, Summary, Template } from '../types'
import { MATES } from '../layout'
import { storageGrid, type Edge, type Side } from './garage'
import { BASE, g, GENERATORS as TRACK, MIN_PIECE, pocketsFitCurve, type Module, type P } from './generators'
import { box, keep, scoped, union, type Box, type Solid } from './kernel'
import { builtIn, clearanceFor, hook, key, keyOffset, pockets, slot } from './mcs'
import { gate } from './gate'
import { roadTower } from './road-tower'
import { giant } from './giants'
import { roadhouse } from './roadhouse'
import { themed } from './themes'
import { parkingTower } from './tower'

const RAD = Math.PI / 180
const files = import.meta.glob<Template>('../../../backend/studio/templates/[A-Z]*.json', { eager: true, import: 'default' })
// There is one version of each template so far.
export const TEMPLATES = Object.values(files).sort((a, b) => (a.model_id < b.model_id ? -1 : 1))
// Every product family adds its geometry rules here.
const GENERATORS: typeof TRACK = {
  ...Object.fromEntries(Object.entries({ ...TRACK, gate }).map(([k, make]) => [k, themed(make)])),
  storage_grid: storageGrid, parking_tower: parkingTower, roadhouse, giant, road_tower: roadTower }
export const PRINTERS: Printer[] = printerFile.printers

const findTemplate = (id: string, version: string) => TEMPLATES.find((t) => t.model_id === id && t.version === version)

export const categoryOf = (p: { template_id: string } | undefined) => TEMPLATES.find((t) => t.model_id === p?.template_id)?.category

export const generatorOf = (p: { template_id: string }) => TEMPLATES.find((t) => t.model_id === p.template_id)?.generator

export function resolve(t: Template, given: Params): Params {
  for (const name of Object.keys(given)) if (!(name in t.parameters)) throw new ApiError(`${t.name} has no setting called '${name}'.`, name)
  const out: Params = {}
  for (const [name, spec] of Object.entries(t.parameters)) {
    const value = given[name] ?? spec.default
    if (spec.type === 'choice') {
      if (!spec.options.includes(String(value))) throw new ApiError(`${spec.label} must be one of: ${spec.options.join(', ')}.`, name)
    } else if (spec.type === 'text') {
      if (typeof value !== 'string' || [...value].length > spec.max_length) throw new ApiError(`${spec.label} can have up to ${spec.max_length} letters.`, name)
    } else {
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new ApiError(`${spec.label} must be a number.`, name)
      if (value < spec.min || value > spec.max) throw new ApiError(`${spec.label} must be between ${g(spec.min)} and ${g(spec.max)}${{ deg: '°', mm: ' mm', count: '' }[spec.unit]}.`, name)
      if (spec.unit === 'count' && !Number.isInteger(value)) throw new ApiError(`${spec.label} must be a whole number.`, name)
    }
    out[name] = value
  }
  return out
}

// ------------------------------------------------------------------ building

type Source = Pick<Piece, 'template_id' | 'template_version' | 'params'>
interface Built {
  module: Module
  whole: Solid
  params: Params
}
type Rect = [number, number, number, number]
/** One printable part of a module; see `Piece` in design.py. */
interface Cut {
  solid: Solid
  turn: number
  flat: Solid
  local: Solid
  note: string
  role: string
  joints?: [x: number, y: number, heading: number, top: number][]
  rect?: Rect
  edges?: Edge[]
}
const built = new Map<string, Built>()
const cuts = new Map<string, Cut[] | null>()
const sourceKey = (s: Source) => `${s.template_id}@${s.template_version}:${JSON.stringify(Object.entries(s.params).sort(([a], [b]) => (a < b ? -1 : 1)))}`

let triangles = 0 // in the caches
/** Kernel memory is limited, so start over once a lot has been tried. */
export function trimCaches() {
  if (built.size + cuts.size < 600 && triangles < 4e6) return
  triangles = 0
  for (const b of built.values()) b.whole.delete()
  for (const list of cuts.values()) for (const s of new Set((list ?? []).flatMap((c) => [c.solid, c.flat, c.local]))) s.delete()
  built.clear()
  cuts.clear()
}

export function build(s: Source): Built {
  const id = sourceKey(s)
  const hit = built.get(id)
  if (hit) return hit
  const t = findTemplate(s.template_id, s.template_version)
  if (!t) throw new ApiError(`Unknown piece ${s.template_id} version ${s.template_version}.`, 'template')
  const params = resolve(t, s.params)
  const module = GENERATORS[t.generator](params as unknown as P)
  const made = { module, whole: scoped(() => keep(module.body(0, module.length))), params }
  built.set(id, made)
  triangles += made.whole.numTri()
  return made
}

function bedRotation(solid: Solid, bed: number[]): number | null {
  const b = box(solid)
  if (b[5] - b[2] > bed[2] + 1e-6) return null
  const pts = solid.hull().project().toPolygons().flat()
  for (let deg = 0; deg < 180; deg += 3) {
    const c = Math.cos(deg * RAD)
    const s = Math.sin(deg * RAD)
    const span = (f: (p: readonly number[]) => number) => {
      const v = pts.map(f)
      return Math.max(...v) - Math.min(...v)
    }
    if (span((p) => p[0] * c - p[1] * s) <= bed[0] + 1e-6 && span((p) => p[0] * s + p[1] * c) <= bed[1] + 1e-6) return deg
  }
  return null
}

function* cutPlans(m: Module): Generator<number[]> {
  yield []
  if (m.split === 'nowhere') return
  if (m.split === 'anywhere') {
    const { radius } = m.info
    for (let n = 2; n <= 40; n++) {
      const step = m.length / n
      if (step < MIN_PIECE || (radius && !pocketsFitCurve(radius, step / radius, m.params.width))) return
      yield Array.from({ length: n - 1 }, (_, i) => step * (i + 1))
    }
    return
  }
  const spots = m.split
  const even = (v: number) => (v % 1 === 0.5 ? 2 * Math.round(v / 2) : Math.round(v))
  for (let n = 1; n <= spots.length; n++) yield Array.from({ length: n }, (_, i) => spots[even(((i + 1) * (spots.length + 1)) / (n + 1)) - 1])
}

/** Gives every end of every part its hook and slot. */
function hookUp(module: Module, whole: Solid, solids: Solid[], cuts: number[], clearance: number): Solid[] {
  const hooks: Solid[][] = solids.map(() => [])
  const slots: Solid[][] = solids.map(() => [])
  for (const p of module.ports) {
    // Buildings have all their ends on the first part.
    const i = p.id === 'a' || module.oneBase ? 0 : solids.length - 1
    const top = BASE + p.elevation
    hooks[i].push(hook(p.x, p.y, p.rotation, 0, top))
    slots[i].push(slot(p.x, p.y, p.rotation, clearance, top + 12))
  }
  cuts.forEach((c, i) => {
    const f = module.path!.frame(c)
    const heading = f.heading / RAD
    const top = f.z + (module.params.width / 2 + 18) * Math.tan(f.bank) + 12
    for (const [k, turn] of [[i, heading], [i + 1, heading + 180]]) { // prettier-ignore
      // Cut from the whole piece, so that the road surface runs on over it.
      hooks[k].push(whole.intersect(hook(f.x, f.y, turn, 0, top)))
      slots[k].push(slot(f.x, f.y, turn, clearance, top))
    }
  })
  return solids.map((s, i) => (hooks[i].length ? union([s, ...hooks[i]]).subtract(union(slots[i])) : s))
}

/** Coloured bodies to draw, with their built-in joints. Runs inside `scoped`. */
export function shown({ module, whole }: Built, standard?: Design['mcs_version']): [string, Solid][] {
  const bodies = module.preview?.() ?? [['', whole] as [string, Solid]]
  if (!builtIn(standard) || module.grid || module.joined) return bodies
  const [[name, first], ...rest] = bodies
  return [[name, hookUp(module, whole, [first], [], 0.2)[0]], ...rest]
}

export function split(s: Source, bed: number[], clearance: number, standard?: Design['mcs_version']): Cut[] | null {
  const id = `${sourceKey(s)}|${bed}|${clearance}|${standard}`
  const hit = cuts.get(id)
  if (hit !== undefined) return hit
  const { module, whole } = build(s)
  const made = scoped((): Cut[] | null => {
    if (module.grid) {
      const blocks = module.grid.split(bed, clearance)
      return (
        blocks &&
        blocks.map((b) => ({
          solid: keep(b.solid),
          turn: b.turn,
          flat: keep(b.flat),
          local: b.flat,
          note: b.note,
          role: b.role,
          rect: b.rect,
          edges: b.edges,
        }))
      )
    }
    const items = module.parts?.(clearance)
    for (const plan of cutPlans(module)) {
      const edges = [0, ...plan, module.length]
      let solids: Solid[] = []
      let turns: (number | null)[] = []
      const count = plan.length ? edges.length - 1 : (items?.length ?? 1)
      while (solids.length < count && !turns.includes(null)) {
        // Stops at the first part that doesn't fit.
        const i = solids.length
        const solid = plan.length ? module.body(edges[i], edges[i + 1]) : (items?.[i].solid ?? whole)
        solids.push(solid)
        turns.push(bedRotation(items?.[i].flat ?? solid, bed))
      }
      if (turns.includes(null)) continue
      if (builtIn(standard) && !module.joined) {
        solids = hookUp(module, whole, solids, plan, clearance)
        turns = solids.map((x, i) => bedRotation(items?.[i].flat ?? x, bed))
        if (turns.includes(null)) continue
      }
      const { width } = module.params
      const faces = module.ports.map((p) => [p.x, p.y, p.rotation + 180, p.width ?? width])
      for (const c of plan) {
        const f = module.path!.frame(c)
        faces.push([f.x, f.y, f.heading / RAD, module.info.narrowest ?? width])
      }
      const cutter = builtIn(standard) ? null : union(faces.map(([x, y, h, w]) => pockets(x, y, h, w, clearance, standard)))
      return solids.map((x, i) => {
        const solid = keep(cutter ? x.subtract(cutter) : x.translate([0, 0, 0]))
        if (items) {
          const flat = items[i].flat ? keep(items[i].flat!.translate([0, 0, 0])) : solid
          return { solid, turn: turns[i]!, flat, local: flat, note: items[i].note, role: items[i].role }
        }
        const note = solids.length > 1 ? ` (part ${i + 1} of ${solids.length})` : ''
        const cut: Cut = { solid, turn: turns[i]!, flat: solid, local: solid, note, role: '' }
        if (module.path) {
          const f = module.path.frame(edges[i])
          if (i) cut.joints = [[f.x, f.y, f.heading / RAD, Math.min(...[-10, 10].map((d) => module.path!.frame(edges[i] + d).z))]]
          cut.local = keep(solid.translate([-f.x, -f.y, 0]).rotate([0, 0, -f.heading / RAD]))
        }
        return cut
      })
    }
    return slice(module, whole, bed, clearance, standard)
  })
  cuts.set(id, made)
  for (const c of made ?? []) triangles += 3 * c.solid.numTri()
  return made
}

const signature = (m: Solid) => [...box(m), m.volume() / 1000, m.surfaceArea() / 1000]

const UNDER = 0.4 // room above a hook that has a part standing on it

/** Cuts a junction along planes. Each road that crosses one gets a joint. Runs inside `scoped`. */
function slice(module: Module, whole: Solid, bed: number[], clearance: number, standard?: Design['mcs_version']): Cut[] | null {
  const { slices = [], hub = [0, 0] } = module
  const top = BASE + (module.params.elevation ?? 0)
  for (let n = 1; n <= slices.length; n++) {
    const planes = slices.slice(0, n).map(([plane]) => plane)
    const joints = slices.slice(0, n).flatMap(([, spots]) => spots)
    const sides = planes.reduce<number[][]>((all) => all.flatMap((s) => [[...s, 1], [...s, -1]]), [[]]) // prettier-ignore
    // Every face that gets a hook and a slot, the part it is on, and what it is: an end of the
    // whole piece, a cut, or a cut with a part "above" that is lowered onto the one "below".
    const faces = [
      ...module.ports.map((e) => ({ x: e.x, y: e.y, heading: e.rotation, kind: 'end' })),
      ...joints.flatMap(([x, y, h, on]) => [0, 180].map((k) => ({ x, y, heading: h + k, kind: !on ? 'cut' : k ? 'above' : 'below' }))),
    ].map((f) => {
      const inside = [f.x - Math.cos(f.heading * RAD), f.y - Math.sin(f.heading * RAD)]
      return { ...f, side: planes.map(([nx, ny, d]) => (inside[0] * nx + inside[1] * ny > d ? 1 : -1)).join() }
    })
    const out: Omit<Cut, 'note' | 'role'>[] = []
    let count = 0
    for (const side of sides) {
      const mine = faces.filter((f) => f.side === side.join())
      let solid = planes.reduce((m, [nx, ny, d], i) => m.trimByPlane([side[i] * nx, side[i] * ny, 0], side[i] * d + 1e-3), whole) // a micron off: see design.py
      if (solid.isEmpty()) continue
      count++
      if (builtIn(standard)) {
        const reach: Record<string, number> = { end: top, cut: top + 12, below: top, above: bed[2] }
        const room: Record<string, number> = { above: top + UNDER, below: bed[2] }
        const hooks = mine.map(({ x, y, heading, kind }) => (kind === 'end' ? hook(x, y, heading, 0, top) : whole.intersect(hook(x, y, heading, 0, reach[kind]))))
        solid = union([solid, ...hooks]).subtract(union(mine.map(({ x, y, heading, kind }) => slot(x, y, heading, clearance, room[kind] ?? top + 12))))
      } else solid = solid.subtract(union(mine.map(({ x, y, heading }) => pockets(x, y, heading, module.params.width, clearance, standard))))
      const turn = bedRotation(solid, bed)
      if (turn === null) break
      const b = box(solid)
      const at = Math.atan2((b[1] + b[4]) / 2 - hub[1], (b[0] + b[3]) / 2 - hub[0]) / RAD
      const local = solid.translate([-hub[0], -hub[1], 0]).rotate([0, 0, -90 * Math.floor((at + 20) / 90)])
      // Parts that differ only by rounding print as copies of one.
      const sig = signature(local)
      const twin = out.find((c) => signature(c.local).every((v, k) => Math.abs(v - sig[k]) <= 0.05))
      out.push(twin ? { ...twin, solid } : { solid, turn, flat: solid, local })
    }
    if (out.length < count) continue
    return out.map((c, i) => ({
      solid: keep(c.solid),
      turn: c.turn,
      flat: keep(c.flat),
      local: keep(c.local),
      note: ` (part ${i + 1} of ${out.length})`,
      role: '',
      joints: i ? [] : joints.map((j): [number, number, number, number] => [j[0], j[1], j[2], top]),
    }))
  }
  return null
}

const place = (m: Solid, pose: Pose) => m.rotate([0, 0, pose.rotation]).translate([pose.x, pose.y, pose.z ?? 0])
const spot = (pose: Pose, x: number, y: number): [number, number] => {
  const c = Math.cos(pose.rotation * RAD)
  const s = Math.sin(pose.rotation * RAD)
  return [pose.x + x * c - y * s, pose.y + x * s + y * c]
}

/** A point on a garage's back, seen from the front: which wall, along it, up. */
export type Spot = [wall: string, x: number, z: number]
export type Front = [wall: string, x0: number, z0: number, x1: number, z1: number]
export interface Part {
  name: string
  label: string
  solid: Solid
  count: number
  size: [number, number, number]
}
export interface Compiled {
  issues: Issue[]
  parts: Part[]
  /** part is -1 for pieces that were printed before. */
  placed: { part: number; solid: Solid; front?: Front }[]
  joints: [number, number][]
  gridJoints: Spot[]
  keys: KeySpot[]
  hooks: Summary['hooks']
  capacity: number
  connections: { compatible: boolean; at: [number, number]; type: string; rotation: number; width: number; elevation: number; lows: number[]; modules: string[] }[]
  openEnds: number
  size: [number, number, number]
  ok: boolean
}
function makePart(name: string, label: string, solid: Solid, count: number): Part {
  const b = box(solid)
  return { name, label, count, solid: solid.translate([-b[0], -b[1], -b[2]]), size: [b[3] - b[0], b[4] - b[1], b[5] - b[2]] }
}

// -------------------------------------------------------------------- checks

/** Settings that must be equal on both sides of a joint. */
const MUST_MATCH: Record<string, string[]> = {
  grid_left: ['opening_height', 'wall_thickness'],
  grid_right: ['opening_height', 'wall_thickness'],
  grid_top: ['opening_width', 'wall_thickness'],
  grid_bottom: ['opening_width', 'wall_thickness'],
  tower_top: ['bays', 'bay_width', 'bay_length'],
  tower_bottom: ['bays', 'bay_width', 'bay_length'],
}

function connect(items: { piece: Piece; module: Module }[], names: Map<string, string>, standard: Design['mcs_version']) {
  const ports = items.flatMap(({ piece, module }) =>
    module.ports.map((p) => {
      const [x, y] = spot(piece.pose, p.x, p.y)
      return { id: piece.id, x, y, rotation: p.rotation + piece.pose.rotation, elevation: p.elevation + (piece.pose.z ?? 0), params: module.params, type: p.type, width: p.width ?? module.params.width, low: module.joined ? p.elevation : 0 }
    }),
  )
  const used = new Set<number>()
  const near: [number, number, number][] = []
  const issues: Issue[] = []
  const connections: Compiled['connections'] = []
  for (let i = 0; i < ports.length; i++) {
    for (let j = i + 1; j < ports.length; j++) {
      const a = ports[i]
      const b = ports[j]
      if (a.id === b.id || used.has(i) || used.has(j) || MATES[a.type] !== b.type) continue
      const track = a.type === 'track'
      const gap = Math.hypot(a.x - b.x, a.y - b.y, track ? 0 : a.elevation - b.elevation)
      const turn = Math.abs(((((a.rotation - b.rotation) % 360) + 360) % 360) - 180)
      if (gap > 0.5 || turn > 1) {
        if (gap < 15 && turn < 30) near.push([i, j, gap])
        continue
      }
      used.add(i).add(j)
      const who = `${names.get(a.id)} and ${names.get(b.id)}`
      const modules = [a.id, b.id]
      const at: [number, number] = [a.x, a.y]
      if (!track) {
        const compatible = MUST_MATCH[a.type].every((k) => a.params[k] === b.params[k])
        if (!compatible) issues.push({ severity: 'error', code: 'incompatible_connection', message: `${who} don't connect: their sizes are different.`, modules })
        connections.push({ compatible, at, type: a.type, rotation: a.rotation, width: a.width, elevation: a.elevation, lows: [a.low, b.low], modules })
        continue
      }
      const problems: string[] = []
      const step = Math.abs(a.elevation - b.elevation)
      if (step > 0.05) problems.push(`one end is ${step.toFixed(1)} mm higher than the other`)
      if (a.width !== b.width && standard === 'MCS-1') problems.push('the track widths are different')
      if (problems.length) issues.push({ severity: 'error', code: 'incompatible_connection', message: `${who} don't connect: ${problems.join(' and ')}.`, modules })
      else if (a.width !== b.width)
        issues.push({ severity: 'warning', code: 'width_step', message: `${who} have different widths, so cars can catch on the wall edge. Put a Width Change between them.`, modules })
      else if (a.params.wall_height !== b.params.wall_height || a.params.wall_thickness !== b.params.wall_thickness)
        issues.push({ severity: 'warning', code: 'wall_mismatch', message: `${who} have different side walls, so there will be a small step in the wall.`, modules })
      connections.push({ compatible: !problems.length, at, type: a.type, rotation: a.rotation, width: a.width, elevation: a.elevation, lows: [a.low, b.low], modules })
    }
  }
  for (const [i, j, gap] of near)
    if (!used.has(i) && !used.has(j)) {
      const modules = [ports[i].id, ports[j].id]
      issues.push({ severity: 'warning', code: 'near_miss', message: `${names.get(modules[0])} and ${names.get(modules[1])} almost meet, but there is a ${gap.toFixed(1)} mm gap.`, modules })
    }
  return { connections, openEnds: ports.filter((p, i) => p.type === 'track' && !used.has(i)).length, issues }
}

const GROUND_CLEARANCE = 2
function vehicleIssues(m: Module, v: Design['vehicle'], name: string, id: string): Issue[] {
  const out: Issue[] = []
  const warn = (code: string, message: string) => out.push({ severity: 'warning', code, message, modules: [id] })
  const { params: p, info } = m
  if (m.grid) {
    const need = m.grid.tooSmallFor(v)
    if (need) warn('vehicle_fit', `Your cars won't fit in ${name}. ${need}`)
    return out
  }
  const lane = v.width + 2 * v.side_clearance
  const width = info.narrowest ?? p.width
  if (width < v.width) warn('vehicle_width', `${name} is narrower than your car (${g(v.width)} mm).`)
  else if (width < lane) warn('vehicle_width', `${name} leaves less side room than you asked for. Use a track at least ${g(lane)} mm wide.`)
  else if (info.radius) {
    const reach = Math.hypot(info.radius - p.width / 2 + v.side_clearance + v.width, v.length / 2)
    if (reach > info.radius + p.width / 2 - v.side_clearance)
      warn('vehicle_curve', `${name} may be too tight for a ${g(v.length)} mm long car. Use a larger curve radius or wider track.`)
  }
  const crest = info.crest_radius
  if (crest && (0.6 * v.length) ** 2 / (8 * crest) > GROUND_CLEARANCE) warn('vehicle_crest', `Cars may scrape their underside on ${name}. Make it longer or lower.`)
  const bend = info.dip_radius || crest
  if (bend && v.length ** 2 / (8 * bend) > GROUND_CLEARANCE + 6) warn('vehicle_nose', `${name} bends up sharply, so car noses may touch the track.`)
  if ((info.storey_clear ?? Infinity) < v.height + 3) warn('vehicle_fit', `${name} is too low for a ${g(v.height)} mm high car. Put its storeys further apart.`)
  if ((info.bay_length ?? Infinity) < v.length + 2) warn('vehicle_fit', `Your cars are longer than the bays of ${name}. Make the bays at least ${g(v.length + 2)} mm long.`)
  if ((info.canopy_height ?? Infinity) < v.height + 2) warn('vehicle_fit', `Your cars won't fit under the canopy of ${name}. Raise its inside height.`)
  if (info.tunnel_height !== undefined) {
    const edge = Math.min(info.tunnel_height, info.tunnel_side! + p.width / 2 - v.width / 2)
    if (edge < v.height + 3) warn('vehicle_tunnel', `${name} is too low for a ${g(v.height)} mm high car. Raise its inside height.`)
  }
  return out
}

function front(pose: Pose, x: number, z: number): Spot {
  const c = Math.cos(pose.rotation * RAD)
  const s = Math.sin(pose.rotation * RAD)
  const whole = (v: number) => Math.floor(v + 0.377)
  const wall = `${whole(((pose.rotation % 360) + 360) % 360)}|${whole(pose.y * c - pose.x * s)}`
  return [wall, pose.x * c + pose.y * s + x, z + (pose.z ?? 0)]
}

/** A key in the scene; see `_key_at` in design.py. */
type KeySpot = Summary['keys'][number]
const keyAt = (pose: Pose, x: number, y: number, z: number, heading: number, lies = 0): KeySpot => [...spot(pose, x, y), (pose.z ?? 0) + z, (((heading + pose.rotation) % 360) + 360) % 360, lies]
const HERE: Pose = { x: 0, y: 0, z: 0, rotation: 0 }
function trackKeys(x: number, y: number, heading: number, width: number, standard: Design['mcs_version']): KeySpot[] {
  const offset = keyOffset(width, standard)
  return [-offset, offset].map((o) => keyAt(HERE, x - o * Math.sin(heading * RAD), y + o * Math.cos(heading * RAD), 0, heading))
}

/** Places where two compartment edges meet and at least one of them is new. */
interface PlacedEdge { side: Side; spot: Spot; printed: boolean; key: KeySpot }
function meetings(edges: PlacedEdge[]): PlacedEdge[] {
  const spots = new Map<string, Partial<Record<Side, PlacedEdge>>>()
  for (const edge of edges) {
    const { side, spot } = edge
    const id = `${spot[0]}|${Math.floor(spot[1] + 0.377)}|${Math.floor(spot[2] + 0.377)}`
    spots.set(id, { ...spots.get(id), [side]: edge })
  }
  const pairs: [Side, Side][] = [['right', 'left'], ['top', 'bottom']] // prettier-ignore
  return [...spots.values()].flatMap((s) =>
    pairs.flatMap(([one, other]) => {
      const a = s[one]
      const b = s[other]
      return a && b && !(a.printed && b.printed) ? [a] : []
    }),
  )
}

const touch = (a: Box, b: Box) => [0, 1, 2].every((i) => a[i] < b[i + 3] - 0.05 && b[i] < a[i + 3] - 0.05)

function bedOf({ printer }: Design): number[] {
  const p = printer.profile_id === 'custom' ? printer.custom : PRINTERS.find((x) => x.id === printer.profile_id)
  if (!p) throw new ApiError(printer.profile_id === 'custom' ? "Enter your printer's build size." : 'This printer is not in our list. Choose another or enter its size.', 'printer')
  return [p.x - 2 * printer.bed_clearance, p.y - 2 * printer.bed_clearance, p.z]
}

/** Must run inside `scoped`; the solids it returns last as long as the scope. */
export function compile(design: Design): Compiled {
  const bed = bedOf(design)
  const clearance = clearanceFor(design.fit)
  const issues: Issue[] = []
  const parts: Part[] = []
  const signatures: { role: string; sig: number[] }[] = []
  const placed: Compiled['placed'] = []
  const joints: [number, number][] = []
  const edges: PlacedEdge[] = []
  const keys: KeySpot[] = []
  const hooks: Summary['hooks'] = []
  const standard = design.mcs_version
  const join = (x: number, y: number, heading: number, width: number, top: number, lows = [0, 0]) => {
    joints.push([x, y])
    if (builtIn(standard)) lows.forEach((low, i) => hooks.push([x, y, (((heading + 180 * i) % 360) + 360) % 360, low, top]))
    else keys.push(...trackKeys(x, y, heading, width, standard))
  }
  const placeEdges = (piece: Piece, given: Edge[]) => {
    for (const [side, x, z] of given)
      edges.push({ side, spot: front(piece.pose, x, z), printed: piece.printed, key: keyAt(piece.pose, x, 0, z, 0, side === 'left' || side === 'right' ? 1 : 2) })
  }
  let capacity = 0
  const items: { piece: Piece; module: Module; solid: Solid }[] = []
  const names = new Map(design.modules.map((m, i) => [m.id, `#${i + 1} ${findTemplate(m.template_id, m.template_version)?.name ?? m.template_id}`]))

  for (const piece of design.modules) {
    const name = names.get(piece.id)!
    const error = (code: string, message: string) => issues.push({ severity: 'error', code, message, modules: [piece.id] })
    let made: Built
    try {
      made = build(piece)
    } catch (e) {
      if (!(e instanceof ApiError)) throw e
      error('invalid_parameter', `${name}: ${e.message}`)
      continue
    }
    const { module, whole } = made
    items.push({ piece, module, solid: place(whole, piece.pose) })
    issues.push(...vehicleIssues(module, design.vehicle, name, piece.id))
    const t = findTemplate(piece.template_id, piece.template_version)!
    const { grid } = module
    capacity += module.info.capacity ?? 0
    if (module.joined && !builtIn(standard)) error('old_joint', `${name} only comes with the built-in joint, but this project has printed tracks with loose keys. Use it in a new project.`)
    if (grid) capacity += grid.capacity
    if (grid?.tipsOver?.((piece.pose.z ?? 0) + grid.extent[1]))
      issues.push({ severity: 'warning', code: 'tips_over', message: `${name} is tall and narrow, so it could tip over. Use more bays or fewer levels.`, modules: [piece.id] })
    const across = ([x0, z0, x1, z1]: Rect): Front => {
      const [, x, z] = front(piece.pose, x1, z1)
      return [...front(piece.pose, x0, z0), x, z]
    }
    if (piece.printed) {
      if (grid) placeEdges(piece, grid.outerEdges())
      placed.push({ part: -1, solid: items.at(-1)!.solid, front: grid && across([0, 0, ...grid.extent]) })
      continue
    }
    const { nozzle } = design.printer
    if (module.params.wall_thickness < 2 * nozzle) error('thin_wall', `${name}: walls must be at least ${g(2 * nozzle)} mm thick for your ${g(nozzle)} mm nozzle.`)
    for (const [hx, hy, turn, low, high] of module.info.hooks ?? []) hooks.push([...spot(piece.pose, hx, hy), (((turn + piece.pose.rotation) % 360) + 360) % 360, low, high])
    const pieces = split(piece, bed, clearance, standard)
    if (!pieces) {
      const b = box(whole)
      const tall = grid ? grid.height : b[5] - b[2]
      error('too_big', tall > bed[2] ? `${name} is ${tall.toFixed(0)} mm tall on the print bed but your printer can only print ${g(bed[2])} mm high.` : `${name} is too big for your printer and can't be split. Try a smaller size.`)
      continue
    }
    const bodies = pieces.filter((p) => !p.role).length
    if (bodies > 1 && !module.parts && !grid?.byDesign)
      issues.push({ severity: 'warning', code: 'split', message: `${name} is larger than your print bed, so it will print in ${bodies} connecting parts.`, modules: [piece.id] })
    for (const cut of pieces) {
      for (const [jx, jy, heading, top] of cut.joints ?? []) {
        const [x, y] = spot(piece.pose, jx, jy)
        join(x, y, heading + piece.pose.rotation, module.info.narrowest ?? module.params.width, top)
      }
      placeEdges(piece, cut.edges ?? [])
      const sig = signature(cut.local)
      let index = signatures.findIndex((s) => s.role === (cut.role ?? '') && s.sig.every((v, k) => Math.abs(v - sig[k]) <= 0.01))
      if (index < 0) {
        index = parts.length
        signatures.push({ role: cut.role ?? '', sig })
        const slug = t.name.toLowerCase().replaceAll(' ', '_').replaceAll('-', '_') + (cut.role && `_${cut.role}`)
        parts.push(makePart(`${t.category}_${String(index + 1).padStart(2, '0')}_${slug}`, t.name + cut.note, cut.flat.rotate([0, 0, cut.turn]), 0))
      }
      parts[index].count++
      placed.push({ part: index, solid: place(cut.solid, piece.pose), front: cut.rect && across(cut.rect) })
    }
  }

  const linked = connect(items, names, standard)
  issues.push(...linked.issues)
  const printed = new Set(design.modules.filter((m) => m.printed).map((m) => m.id))
  for (const c of linked.connections)
    if (c.compatible && c.type === 'track' && !c.modules.every((id) => printed.has(id))) join(...c.at, c.rotation, c.width, BASE + c.elevation, c.lows)
  const between = meetings(edges)
  const gridJoints = between.map((e) => e.spot)
  keys.push(...between.map((e) => e.key))
  const held = new Set(linked.connections.flatMap((c) => c.modules))
  for (const m of design.modules)
    if ((m.pose.z ?? 0) > 0.5 && !held.has(m.id))
      issues.push({ severity: 'error', code: 'floating', message: `${names.get(m.id)} is floating. Put it back on the ground or on another one.`, modules: [m.id] })

  const boxes = items.map((i) => box(i.solid))
  for (let i = 0; i < items.length; i++)
    for (let j = i + 1; j < items.length; j++)
      if (touch(boxes[i], boxes[j]) && items[i].solid.intersect(items[j].solid).volume() > 20) {
        const modules = [items[i].piece.id, items[j].piece.id]
        issues.push({ severity: 'error', code: 'overlap', message: `${names.get(modules[0])} and ${names.get(modules[1])} run into each other.`, modules })
      }
  if (keys.length) parts.push(makePart('connector_key', 'Connector key', key(), keys.length))

  const size = [0, 1, 2].map((k) => (boxes.length ? Math.max(...boxes.map((b) => b[k + 3])) - Math.min(...boxes.map((b) => b[k])) : 0)) as [number, number, number]
  const errors = issues.filter((i) => i.severity === 'error')
  return {
    issues: [...errors, ...issues.filter((i) => i.severity !== 'error')],
    parts,
    placed,
    joints,
    gridJoints,
    keys,
    hooks,
    capacity,
    connections: linked.connections,
    openEnds: linked.openEnds,
    size,
    ok: parts.length > 0 && !errors.length,
  }
}

// Rough figures, as on the server: see `estimate` in design.py.
export function summarise(r: Compiled): Summary {
  let grams = 0
  let minutes = 0
  const one = (v: number) => Math.round(v * 10) / 10
  const parts = r.parts.map((p) => {
    const volume = p.solid.volume()
    const shell = Math.min(volume, p.solid.surfaceArea() * 0.9)
    const plastic = shell + (volume - shell) * 0.15
    grams += plastic * 1.24e-3 * p.count
    minutes += (plastic / 7 / 60) * p.count
    return { name: p.name, label: p.label, count: p.count, size: p.size.map(one), grams: one(plastic * 1.24e-3) }
  })
  return {
    ok: r.ok,
    issues: r.issues,
    parts,
    part_count: r.parts.reduce((n, p) => n + p.count, 0),
    size: r.size.map(one),
    open_ends: r.openEnds,
    hooks: r.hooks.map((h) => h.map((v) => Math.round(v * 100) / 100) as Summary['hooks'][number]),
    keys: r.keys.map((k) => k.map((v) => Math.round(v * 100) / 100) as KeySpot),
    capacity: r.capacity,
    estimate: { grams: Math.round(grams), minutes: Math.round(minutes), note: 'Approximate. Your slicer will give exact numbers.' },
  }
}
