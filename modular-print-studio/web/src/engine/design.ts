// Turns a design into checked, printable parts. Port of backend/studio/design.py.

import printerFile from '../../../backend/studio/printers.json'
import { ApiError } from '../errors'
import type { Design, Issue, Params, Piece, Pose, Printer, Summary, Template } from '../types'
import { g, GENERATORS, MIN_PIECE, pocketsFitCurve, type Module, type P } from './generators'
import { box, keep, scoped, union, type Box, type Solid } from './kernel'
import { clearanceFor, key, pockets } from './mcs'

const RAD = Math.PI / 180
const files = import.meta.glob<Template>('../../../backend/studio/templates/TR*.json', { eager: true, import: 'default' })
// There is one version of each template so far.
export const TEMPLATES = Object.values(files).sort((a, b) => (a.model_id < b.model_id ? -1 : 1))
export const PRINTERS: Printer[] = printerFile.printers

const findTemplate = (id: string, version: string) => TEMPLATES.find((t) => t.model_id === id && t.version === version)

export function resolve(t: Template, given: Params): Params {
  for (const name of Object.keys(given)) if (!(name in t.parameters)) throw new ApiError(`${t.name} has no setting called '${name}'.`, name)
  const out: Params = {}
  for (const [name, spec] of Object.entries(t.parameters)) {
    const value = given[name] ?? spec.default
    if (spec.type === 'choice') {
      if (!spec.options.includes(String(value))) throw new ApiError(`${spec.label} must be one of: ${spec.options.join(', ')}.`, name)
    } else {
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new ApiError(`${spec.label} must be a number.`, name)
      if (value < spec.min || value > spec.max) throw new ApiError(`${spec.label} must be between ${g(spec.min)} and ${g(spec.max)}${spec.unit === 'deg' ? '°' : ' mm'}.`, name)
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
interface Cut {
  solid: Solid
  s0: number
  turn: number
}
const built = new Map<string, Built>()
const cuts = new Map<string, Cut[] | null>()
const sourceKey = (s: Source) => `${s.template_id}@${s.template_version}:${JSON.stringify(Object.entries(s.params).sort(([a], [b]) => (a < b ? -1 : 1)))}`

/** Kernel memory is limited, so start over once a lot has been tried. */
export function trimCaches() {
  if (built.size + cuts.size < 600) return
  for (const b of built.values()) b.whole.delete()
  for (const list of cuts.values()) for (const c of list ?? []) c.solid.delete()
  built.clear()
  cuts.clear()
}

export function build(s: Source): Built {
  const id = sourceKey(s)
  const hit = built.get(id)
  if (hit) return hit
  const t = findTemplate(s.template_id, s.template_version)
  if (!t) throw new ApiError(`Unknown track piece ${s.template_id} version ${s.template_version}.`, 'template')
  const params = resolve(t, s.params)
  const module = GENERATORS[t.generator](params as unknown as P)
  const made = { module, whole: scoped(() => keep(module.body(0, module.length))), params }
  built.set(id, made)
  return made
}

function bedRotation(solid: Solid, bed: number[]): number | null {
  const b = box(solid)
  if (b[5] - b[2] > bed[2] + 1e-6) return null
  const pts = solid.project().hull().toPolygons().flat()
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

export function split(s: Source, bed: number[], clearance: number): Cut[] | null {
  const id = `${sourceKey(s)}|${bed}|${clearance}`
  const hit = cuts.get(id)
  if (hit !== undefined) return hit
  const { module, whole } = build(s)
  const made = scoped(() => {
    for (const plan of cutPlans(module)) {
      const edges = [0, ...plan, module.length]
      const solids = plan.length ? edges.slice(1).map((b, i) => module.body(edges[i], b)) : [whole]
      const turns = solids.map((x) => bedRotation(x, bed))
      if (turns.includes(null)) continue
      const faces = module.ports.map((p) => [p.x, p.y, p.rotation + 180])
      for (const c of plan) {
        const f = module.path!.frame(c)
        faces.push([f.x, f.y, f.heading / RAD])
      }
      const cutter = union(faces.map(([x, y, h]) => pockets(x, y, h, module.params.width, clearance)))
      return solids.map((x, i) => ({ solid: keep(x.subtract(cutter)), s0: edges[i], turn: turns[i]! }))
    }
    return null
  })
  cuts.set(id, made)
  return made
}

const place = (m: Solid, pose: Pose) => m.rotate([0, 0, pose.rotation]).translate([pose.x, pose.y, 0])
const spot = (pose: Pose, x: number, y: number): [number, number] => {
  const c = Math.cos(pose.rotation * RAD)
  const s = Math.sin(pose.rotation * RAD)
  return [pose.x + x * c - y * s, pose.y + x * s + y * c]
}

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
  placed: { part: number; solid: Solid }[]
  joints: [number, number][]
  connections: { compatible: boolean; at: [number, number] }[]
  openEnds: number
  size: [number, number, number]
  ok: boolean
}
function makePart(name: string, label: string, solid: Solid, count: number): Part {
  const b = box(solid)
  return { name, label, count, solid: solid.translate([-b[0], -b[1], -b[2]]), size: [b[3] - b[0], b[4] - b[1], b[5] - b[2]] }
}

// -------------------------------------------------------------------- checks

function connect(items: { piece: Piece; module: Module }[], names: Map<string, string>) {
  const ports = items.flatMap(({ piece, module }) =>
    module.ports.map((p) => {
      const [x, y] = spot(piece.pose, p.x, p.y)
      return { id: piece.id, x, y, rotation: p.rotation + piece.pose.rotation, elevation: p.elevation, params: module.params }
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
      if (a.id === b.id || used.has(i) || used.has(j)) continue
      const gap = Math.hypot(a.x - b.x, a.y - b.y)
      const turn = Math.abs(((((a.rotation - b.rotation) % 360) + 360) % 360) - 180)
      if (gap > 0.5 || turn > 1) {
        if (gap < 15 && turn < 30) near.push([i, j, gap])
        continue
      }
      used.add(i).add(j)
      const problems: string[] = []
      const step = Math.abs(a.elevation - b.elevation)
      if (step > 0.05) problems.push(`one end is ${step.toFixed(1)} mm higher than the other`)
      if (a.params.width !== b.params.width) problems.push('the track widths are different')
      const who = `${names.get(a.id)} and ${names.get(b.id)}`
      const modules = [a.id, b.id]
      if (problems.length) issues.push({ severity: 'error', code: 'incompatible_connection', message: `${who} don't connect: ${problems.join(' and ')}.`, modules })
      else if (a.params.wall_height !== b.params.wall_height || a.params.wall_thickness !== b.params.wall_thickness)
        issues.push({ severity: 'warning', code: 'wall_mismatch', message: `${who} have different side walls, so there will be a small step in the wall.`, modules })
      connections.push({ compatible: !problems.length, at: [a.x, a.y] })
    }
  }
  for (const [i, j, gap] of near)
    if (!used.has(i) && !used.has(j)) {
      const modules = [ports[i].id, ports[j].id]
      issues.push({ severity: 'warning', code: 'near_miss', message: `${names.get(modules[0])} and ${names.get(modules[1])} almost meet, but there is a ${gap.toFixed(1)} mm gap.`, modules })
    }
  return { connections, openEnds: ports.length - used.size, issues }
}

const GROUND_CLEARANCE = 2
function vehicleIssues(m: Module, v: Design['vehicle'], name: string, id: string): Issue[] {
  const out: Issue[] = []
  const warn = (code: string, message: string) => out.push({ severity: 'warning', code, message, modules: [id] })
  const { params: p, info } = m
  const lane = v.width + 2 * v.side_clearance
  if (p.width < v.width) warn('vehicle_width', `${name} is narrower than your car (${g(v.width)} mm).`)
  else if (p.width < lane) warn('vehicle_width', `${name} leaves less side room than you asked for. Use a track at least ${g(lane)} mm wide.`)
  else if (info.radius) {
    const reach = Math.hypot(info.radius - p.width / 2 + v.side_clearance + v.width, v.length / 2)
    if (reach > info.radius + p.width / 2 - v.side_clearance)
      warn('vehicle_curve', `${name} may be too tight for a ${g(v.length)} mm long car. Use a larger curve radius or wider track.`)
  }
  const crest = info.crest_radius
  if (crest && (0.6 * v.length) ** 2 / (8 * crest) > GROUND_CLEARANCE) warn('vehicle_crest', `Cars may scrape their underside on ${name}. Make it longer or lower.`)
  const bend = info.dip_radius || crest
  if (bend && v.length ** 2 / (8 * bend) > GROUND_CLEARANCE + 6) warn('vehicle_nose', `${name} bends up sharply, so car noses may touch the track.`)
  if (info.tunnel_height !== undefined) {
    const edge = Math.min(info.tunnel_height, info.tunnel_side! + p.width / 2 - v.width / 2)
    if (edge < v.height + 3) warn('vehicle_tunnel', `${name} is too low for a ${g(v.height)} mm high car. Raise its inside height.`)
  }
  return out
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
  const signatures: number[][] = []
  const placed: Compiled['placed'] = []
  const joints: [number, number][] = []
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
    const { nozzle } = design.printer
    if (module.params.wall_thickness < 2 * nozzle) error('thin_wall', `${name}: side walls must be at least ${g(2 * nozzle)} mm thick for your ${g(nozzle)} mm nozzle.`)
    const pieces = split(piece, bed, clearance)
    if (!pieces) {
      const b = box(whole)
      const tall = b[5] - b[2]
      error('too_big', tall > bed[2] ? `${name} is ${tall.toFixed(0)} mm tall but your printer can only print ${g(bed[2])} mm high.` : `${name} is too big for your printer and can't be split. Try a smaller size.`)
      continue
    }
    if (pieces.length > 1)
      issues.push({ severity: 'warning', code: 'split', message: `${name} is larger than your print bed, so it will print in ${pieces.length} connecting parts.`, modules: [piece.id] })
    const t = findTemplate(piece.template_id, piece.template_version)!
    pieces.forEach((cut, i) => {
      let local = cut.solid
      if (module.path) {
        const f = module.path.frame(cut.s0)
        if (i) joints.push(spot(piece.pose, f.x, f.y))
        local = local.translate([-f.x, -f.y, 0]).rotate([0, 0, -f.heading / RAD])
      }
      const sig = [...box(local), local.volume() / 1000, local.surfaceArea() / 1000]
      let index = signatures.findIndex((s) => s.every((v, k) => Math.abs(v - sig[k]) <= 0.01))
      if (index < 0) {
        index = parts.length
        signatures.push(sig)
        const slug = t.name.toLowerCase().replaceAll(' ', '_').replaceAll('-', '_')
        const label = pieces.length > 1 ? `${t.name} (part ${i + 1} of ${pieces.length})` : t.name
        parts.push(makePart(`track_${String(index + 1).padStart(2, '0')}_${slug}`, label, cut.solid.rotate([0, 0, cut.turn]), 0))
      }
      parts[index].count++
      placed.push({ part: index, solid: place(cut.solid, piece.pose) })
    })
  }

  const linked = connect(items, names)
  issues.push(...linked.issues)
  joints.push(...linked.connections.filter((c) => c.compatible).map((c) => c.at))

  const boxes = items.map((i) => box(i.solid))
  for (let i = 0; i < items.length; i++)
    for (let j = i + 1; j < items.length; j++)
      if (touch(boxes[i], boxes[j]) && items[i].solid.intersect(items[j].solid).volume() > 20) {
        const modules = [items[i].piece.id, items[j].piece.id]
        issues.push({ severity: 'error', code: 'overlap', message: `${names.get(modules[0])} and ${names.get(modules[1])} run into each other.`, modules })
      }
  if (joints.length) parts.push(makePart('connector_key', 'Connector key', key(), 2 * joints.length))

  const size = [0, 1, 2].map((k) => (boxes.length ? Math.max(...boxes.map((b) => b[k + 3])) - Math.min(...boxes.map((b) => b[k])) : 0)) as [number, number, number]
  const errors = issues.filter((i) => i.severity === 'error')
  return {
    issues: [...errors, ...issues.filter((i) => i.severity !== 'error')],
    parts,
    placed,
    joints,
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
    estimate: { grams: Math.round(grams), minutes: Math.round(minutes), note: 'Approximate. Your slicer will give exact numbers.' },
  }
}
