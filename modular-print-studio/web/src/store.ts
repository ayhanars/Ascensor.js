import { BufferAttribute, BufferGeometry, Color } from 'three'
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { create } from 'zustand'
import { api, ApiError } from './api'
import { findLinks, gridFor, MATES, towerFor, normalise, poseAgainst, snap, straightGap, toWorld, walk, type Placed, type PortRef, type WorldPort } from './layout'
import { storage } from './storage'
import { isRoadhouse, paint, surprise } from './variants'
import type { Design, Params, Piece, Port, Pose, Printer, ProjectInfo, Summary, Template, Value } from './types'

export interface Built {
  params: Params
  ports: Port[]
  geometry: BufferGeometry
}

const DRAFT = 'mps.draft'
const HISTORY_LIMIT = 100

export const emptyDesign = (): Design => ({
  schema_version: 1,
  mcs_version: 'MCS-3',
  printer: { profile_id: 'creality-ender-3', custom: null, nozzle: 0.4, bed_clearance: 5 },
  vehicle: { width: 32, length: 75, height: 25, side_clearance: 4 },
  fit: { preset: 'standard', custom: null },
  modules: [],
})

/** Starter layouts: [template, settings, attach by its far end?] */
export const STARTERS: { id: string; name: string; text: string; pieces: [string, Params?, boolean?][] }[] = [
  { id: 'first', name: 'First print', text: 'One straight and one curve', pieces: [['TR01'], ['TR05']] },
  {
    id: 'oval',
    name: 'Oval',
    text: 'A closed racing loop',
    pieces: [['TR20'], ['TR05'], ['TR05'], ['TR01', { length: 100 }], ['TR05'], ['TR05']],
  },
  {
    id: 'hills',
    name: 'Up and over',
    text: 'Climb, cross a bridge, come down',
    pieces: [['TR03'], ['TR09'], ['TR15'], ['TR09', undefined, true], ['TR20']],
  },
  {
    id: 'town',
    name: 'Main street',
    text: 'A loop through a gas station and a car wash',
    pieces: [['TR30', { lanes: 1 }], ['TR03', { length: 60 }], ['TR05'], ['TR05'], ['TR31'], ['TR03', { length: 60 }], ['TR05'], ['TR05']],
  },
  {
    id: 'eight',
    name: 'Figure eight',
    text: 'Climb round, cross over the road, wind down',
    pieces: [
      ['TR01', { length: 170 }],
      ...[0, 1, 2].map((): [string, Params] => ['TR25', { radius: 85, height: 15 }]),
      ['TR15', { length: 170 }],
      ...[0, 1, 2].map((): [string, Params, boolean] => ['TR25', { radius: 85, height: 15 }, true]),
    ],
  },
  {
    id: 'wall',
    name: 'Wall ride',
    text: 'Round and round, up on the walls',
    pieces: [['TR20', { length: 150 }], ['TR26', { angle: 180 }], ['TR01'], ['TR26', { angle: 180 }]],
  },
  {
    id: 'round',
    name: 'There and back',
    text: 'Two turnarounds with a roundabout between them',
    pieces: [['TR28'], ['TR01'], ['TR27'], ['TR01'], ['TR28']],
  },
  {
    id: 'climb',
    name: 'Tower run',
    text: 'Up a parking tower and down a ramp',
    pieces: [['TR01'], ['PT03', { turns: 1 }], ['TR09', { height: 48 }, true], ['TR20']],
  },
  { id: 'empty', name: 'Empty', text: 'Start from scratch', pieces: [] },
]

// ------------------------------------------------------------- piece shapes

const cache = new Map<string, Built>()
type Model = Pick<Piece, 'template_id' | 'template_version' | 'params'>
type Standard = Design['mcs_version']
const standardNow = () => useStudio.getState().design.mcs_version
const keyOf = (p: Model, standard: Standard) =>
  `${standard}:${p.template_id}@${p.template_version}:${JSON.stringify(Object.entries(p.params).sort(([a], [b]) => (a < b ? -1 : 1)))}`

export const shapeOf = (p: Piece): Built | undefined => cache.get(keyOf(p, standardNow()))

async function buildShape(p: Model, standard = standardNow()): Promise<Built> {
  const hit = cache.get(keyOf(p, standard))
  if (hit) return hit
  const r = await api.build(p.template_id, p.template_version, p.params, standard)
  const raw = new BufferGeometry()
  raw.setAttribute('position', new BufferAttribute(new Float32Array(r.positions), 3))
  raw.setIndex(r.indices)
  const colors = paint(r.tones, r.params, (hex) => new Color(hex).toArray())
  if (colors) raw.setAttribute('color', new BufferAttribute(colors, 3))
  const built = { params: r.params, ports: r.ports, geometry: toCreasedNormals(raw, 0.6) }
  // Key on the full settings too, since that's what a placed piece stores.
  cache.set(keyOf(p, standard), built)
  cache.set(keyOf({ ...p, params: r.params }, standard), built)
  return built
}

export function placed(p: Piece): Placed {
  return { id: p.id, pose: p.pose, ports: shapeOf(p)?.ports ?? [] }
}

/** Compartment sizes that suit a car: room to grip it, and to clear the lip. */
export function roomFor(v: Design['vehicle'], parking: Value): Params {
  const [across, along] = parking === 'side-on' ? [v.length, v.width] : [v.width, v.length]
  const within = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Math.ceil(n)))
  return {
    opening_width: within(across + 2 * v.side_clearance, 38, 260),
    opening_height: within(v.height + 6, 20, 140),
    depth: within(along + 12, 30, 270),
  }
}
export const pitchOf = (p: Params): [number, number] => {
  const wall = 2 * (p.wall_thickness as number)
  return [(p.opening_width as number) + wall, (p.opening_height as number) + wall]
}
export const roomInTower = (v: Design['vehicle']): Params => {
  const within = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Math.ceil(n)))
  return {
    bay_width: within(v.width + 2 * v.side_clearance, 20, 110),
    bay_length: within(v.length + 5, 30, 270),
    clear_height: within(v.height + 10, 18, 140),
  }
}
export const roomIn = (t: Template, v: Design['vehicle'], p: Params) => (t.category === 'tower' ? roomInTower(v) : roomFor(v, p.parking ?? t.parameters.parking.default))
/** Columns and rows, or bays and levels, for a number of cars. */
export const layoutFor = (t: Template, cars: number, p: Params): Params => (t.category === 'tower' ? towerFor(cars) : gridFor(cars, pitchOf(p)))
export const holds = (p: Params) => Number(p.columns ?? p.bays) * Number(p.rows ?? p.levels)
/** A tower that cars drive up. It is laid out like a track, and both builders have it. */
export const isRoadTower = (t?: Template) => t?.generator === 'road_tower'
/** Garages and stacked towers: anything that isn't laid out like a track. */
export const isBuilding = (t?: Template) => t !== undefined && t.category !== 'track' && !isRoadTower(t)
/** Bays and storeys of a road tower that suit a car. */
export const roomOnTower = (v: Design['vehicle']): Params => ({
  bay_length: Math.min(200, Math.max(40, Math.ceil(v.length + 5))),
  storey: Math.min(80, Math.max(48, 4 * Math.ceil((v.height + 10) / 3))),
})
/** Two bays per deck, as often around as needed: the two gates take a bay each. */
export const turnsFor = (cars: number): Params => ({ bays: 2, turns: Math.min(5, Math.max(1, Math.ceil(cars / 4))) })

/** The separate builders. They share one engine, so all save and print alike. */
export const BUILDERS: Record<string, { name: string; project: string; text: string }> = {
  track: { name: 'Track', project: 'My track', text: 'Curves, ramps and bridges to race on' },
  garage: { name: 'Garage', project: 'My garage', text: 'Store cars on a table or on the wall' },
  tower: { name: 'Tower', project: 'My tower', text: 'Parking levels that stack, or a tower to drive up' },
}

/** The setting that raises a whole piece (a bridge calls it "height"). */
const liftParam = (t: Template) => ('elevation' in t.parameters ? 'elevation' : t.generator === 'bridge' ? 'height' : null)

// -------------------------------------------------------------------- store

interface State {
  templates: Template[]
  printers: Printer[]
  fitPresets: Record<string, number>
  ready: boolean
  loadError: string | null

  projectId: string | null
  name: string
  builder: string // which builder an empty project is in
  design: Design
  savedDesign: Design | null
  savedName: string
  past: Design[]
  future: Design[]

  selected: string | null
  target: PortRef | null // open end that the next piece will attach to
  drag: { id: string; pose: Pose } | null
  summary: Summary | null
  checking: boolean
  notice: { text: string; tone: 'info' | 'error' } | null
  fitView: number

  load(): Promise<void>
  notify(text: string, tone?: 'info' | 'error'): void
  select(id: string | null): void
  aim(port: PortRef): void
  surprise(id: string): Promise<void>
  add(templateId: string, params?: Params, byFarEnd?: boolean): Promise<void>
  duplicate(id: string): Promise<void>
  remove(id: string): void
  setParam(id: string, name: string, value: Value): Promise<string | null>
  setTheme(theme: string): Promise<string | null>
  setShared(name: string, value: number): Promise<string | null>
  setMany(id: string, params: Params): Promise<string | null>
  expand(id: string, cars: number, where: 'right' | 'top'): Promise<void>
  setPrinted(ids: string[], printed: boolean): void
  startBuilding(templateId: string, cars: number): Promise<void>
  turnAround(id: string): Promise<void>
  rotate(id: string, by: number): void
  dragTo(id: string, pose: Pose): void
  drop(): Promise<void>
  settings(change: Partial<Pick<Design, 'printer' | 'vehicle' | 'fit'>>): void
  undo(): void
  redo(): void
  start(starterId: string): Promise<void>
  rename(name: string): void
  save(): Promise<string>
  open(id: string): Promise<void>
}

const newId = () => crypto.randomUUID().slice(0, 8)
const messageOf = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Please try again.')

// Edits wait for the server's shapes, so run them strictly one at a time.
let queue: Promise<unknown> = Promise.resolve()
function inOrder<T>(job: () => Promise<T>): Promise<T> {
  const next = queue.then(job, job)
  queue = next.catch(() => {})
  return next
}

let lastEdit = { key: '', at: 0 }

export const useStudio = create<State>((set, get) => {
  /** Record a new version of the design. Repeated edits with one key undo together. */
  function commit(design: Design, extra: Partial<State> = {}, key = '') {
    const { past, design: before } = get()
    const now = Date.now()
    const merge = key !== '' && key === lastEdit.key && now - lastEdit.at < 1000
    lastEdit = { key, at: now }
    set({ design, past: merge ? past : [...past, before].slice(-HISTORY_LIMIT), future: [], ...extra })
  }

  const template = (p: Piece) => get().templates.find((t) => t.model_id === p.template_id)!

  /** Raise or lower a piece so `portId` sits at `elevation`, if it can. */
  async function lift(piece: Piece, portId: string, elevation: number): Promise<Piece> {
    const port = (await buildShape(piece)).ports.find((p) => p.id === portId)!
    const name = liftParam(template(piece))
    const change = elevation - port.elevation
    if (!name || Math.abs(change) < 0.01) return piece
    const params = { ...piece.params, [name]: Math.round(((piece.params[name] as number) + change) * 100) / 100 }
    const lifted = { ...piece, params }
    await buildShape(lifted)
    return lifted
  }

  /** Swap in edited pieces, then re-seat everything connected to them. */
  async function reseat(changed: Piece[], anchor: string): Promise<Piece[]> {
    const before = get().design.modules
    const made = changed.find((c) => c.printed)
    if (made)
      throw new ApiError(`#${before.findIndex((p) => p.id === made.id) + 1} is already printed, so this size is fixed. Untick "Already printed" to change it.`)
    const { links } = findLinks(before.map(placed))
    const now = new Map(before.map((p) => [p.id, p]))
    for (const p of changed) {
      await buildShape(p)
      now.set(p.id, p)
    }
    const anchors = [anchor, ...before.map((p) => p.id)]
    const settled = new Set<string>()
    for (const start of anchors) {
      if (settled.has(start)) continue
      settled.add(start)
      for (const { from, to } of walk(start, links)) {
        settled.add(to.piece)
        const base = now.get(from.piece)!
        const exit = shapeOf(base)!.ports.find((p) => p.id === from.port)
        // That road end is gone, for example with a building's second lane.
        if (!exit || !shapeOf(now.get(to.piece)!)!.ports.some((p) => p.id === to.port)) continue
        const end = toWorld(placed(base), exit)
        let piece = now.get(to.piece)!
        try {
          piece = await lift(piece, to.port, end.elevation)
        } catch {
          // Can't follow in height; stays joined and is reported as a step.
        }
        const port = shapeOf(piece)!.ports.find((p) => p.id === to.port)!
        now.set(piece.id, { ...piece, pose: poseAgainst(port, end) })
      }
    }
    return before.map((p) => now.get(p.id)!)
  }

  /** Where the next piece goes: the chosen open end, or the latest one that fits it. */
  function nextEnd(ports: Port[]): WorldPort | null {
    const { design, target, selected } = get()
    const open = findLinks(design.modules.map(placed)).open.filter((o) => ports.some((p) => MATES[p.type] === o.type) && !(o.type.endsWith('_bottom') && o.elevation < 1))
    return (
      open.find((o) => o.piece === target?.piece && o.port === target.port) ??
      open.findLast((o) => o.piece === selected) ??
      open.at(-1) ??
      null
    )
  }

  /** How wide the track is at one end of a piece. */
  const widthAt = (p: Piece, port: string) => shapeOf(p)?.ports.find((x) => x.id === port)?.width ?? (shapeOf(p)?.params.width as number)

  /** Everything that must follow when the far side of a Width Change gets a new width. */
  function downstream(id: string, width: number): Piece[] {
    const { modules } = get().design
    const { links } = findLinks(modules.map(placed))
    const seen = new Set([id])
    const queue = [{ piece: id, port: 'b' }]
    const out: Piece[] = []
    while (queue.length) {
      const at = queue.shift()!
      const link = links.find((l) => l.some((r) => r.piece === at.piece && r.port === at.port))
      const to = link?.find((r) => r.piece !== at.piece)
      if (!to || seen.has(to.piece)) continue
      seen.add(to.piece)
      const piece = modules.find((m) => m.id === to.piece)!
      const changes = 'end_width' in shapeOf(piece)!.params
      out.push({ ...piece, params: { ...piece.params, [changes && to.port === 'b' ? 'end_width' : 'width']: width } })
      // The next Width Change takes over from there.
      if (!changes) queue.push(...shapeOf(piece)!.ports.filter((p) => p.id !== to.port).map((p) => ({ piece: piece.id, port: p.id })))
    }
    return out
  }

  /** This piece and everything joined to it. */
  function walkAll(id: string): string[] {
    const { links } = findLinks(get().design.modules.map(placed))
    return [id, ...walk(id, links).map((s) => s.to.piece)]
  }

  /** New levels on top of a tower. A roof moves up to the new top. */
  async function addLevels(tower: Piece[], cars: number) {
    const top = tower.reduce((a, b) => (b.pose.z > a.pose.z ? b : a))
    const levels = Math.ceil(cars / Number(top.params.bays))
    if (levels > 12) return get().notify('That is too many for one step. Add them in smaller groups.', 'error')
    const roofed = top.params.roof === 'covered'
    report(
      await edit(async () => {
        const base = { ...top, params: { ...top.params, roof: 'open' } }
        const ports = (await buildShape(base)).ports
        // A roof that was printed can be lifted onto the new levels.
        const params = { ...top.params, levels, roof: roofed && !top.printed ? 'covered' : 'open' }
        const added: Piece = { ...top, id: newId(), params, printed: false }
        const from = (await buildShape(added)).ports[0]
        added.pose = poseAgainst(from, toWorld({ id: base.id, pose: base.pose, ports }, ports[1]))
        const pieces = get().design.modules.map((m) => (m.id === top.id ? base : m))
        return { pieces: [...pieces, added], extra: { selected: added.id, target: null, fitView: get().fitView + 1 } }
      }),
    )
    if (roofed && top.printed) get().notify('Lift the roof you printed onto the new top level.')
  }

  /** A piece with new settings, and joined garages that must share some of them. */
  function joined(p: Piece, change: Params): Piece[] {
    const specs = template(p).parameters
    const linked = Object.fromEntries(
      Object.entries(change).filter(([k, v]) => {
        const spec = specs[k]
        return spec.type === 'number' && spec.linked && v !== p.params[k]
      }),
    )
    const others = Object.keys(linked).length ? walkAll(p.id).slice(1) : []
    return [
      { ...p, params: { ...p.params, ...change } },
      ...get().design.modules.filter((m) => others.includes(m.id)).map((m) => ({ ...m, params: { ...m.params, ...linked } })),
    ]
  }

  function edit(make: () => Promise<{ pieces: Piece[]; extra?: Partial<State> }>, key = ''): Promise<string | null> {
    return inOrder(async () => {
      try {
        const { pieces, extra } = await make()
        commit({ ...get().design, modules: pieces }, extra, key)
        return null
      } catch (e) {
        return messageOf(e)
      }
    })
  }
  const report = (error: string | null) => {
    if (error) get().notify(error, 'error')
  }

  async function show(saved: Design, extra: Partial<State>) {
    // Projects from before garages existed don't have these two fields.
    const known = saved.modules.filter((m) => template(m))
    const modules = known.map((m) => ({ ...m, pose: { ...m.pose, z: m.pose.z ?? 0 }, printed: m.printed ?? false }))
    // Move older tracks to the built-in joint, unless some were printed with loose keys.
    const keep = modules.some((m) => m.printed && !isBuilding(template(m)))
    const design: Design = { ...saved, mcs_version: keep ? saved.mcs_version : 'MCS-3', modules }
    const kind = get().templates.find((t) => t.model_id === modules[0]?.template_id)?.category
    if (kind) extra = { builder: kind, ...extra }
    const gone = saved.modules.length - known.length
    if (gone) get().notify(`${gone === 1 ? 'One piece' : `${gone} pieces`} of this project no longer exist${gone === 1 ? 's' : ''}, so we left ${gone === 1 ? 'it' : 'them'} out. The new buildings are under Drive-through buildings.`)
    if (extra.savedDesign === saved && !gone) extra = { ...extra, savedDesign: design }
    await Promise.all(design.modules.map((m) => buildShape(m, design.mcs_version)))
    lastEdit = { key: '', at: 0 }
    set({ design, past: [], future: [], selected: null, target: null, drag: null, fitView: get().fitView + 1, ...extra })
  }

  return {
    templates: [],
    printers: [],
    fitPresets: {},
    ready: false,
    loadError: null,
    projectId: null,
    name: 'My track',
    builder: 'track',
    design: emptyDesign(),
    savedDesign: null,
    savedName: '',
    past: [],
    future: [],
    selected: null,
    target: null,
    drag: null,
    summary: null,
    checking: false,
    notice: null,
    fitView: 0,

    async load() {
      set({ loadError: null })
      try {
        const [templates, printers, fitPresets] = await Promise.all([api.templates(), api.printers(), api.fitPresets()])
        set({ templates, printers, fitPresets })
        try {
          const draft = JSON.parse(storage.get(DRAFT) ?? 'null')
          if (draft?.design?.schema_version === 1) {
            await show(draft.design, { name: draft.name, projectId: draft.projectId })
            const { projectId } = get()
            if (projectId) {
              const p = await api.project(projectId)
              // Compare as the server stored it, to know if there are unsaved changes.
              set({ savedDesign: JSON.stringify(p.design) === JSON.stringify(draft.design) ? get().design : null, savedName: p.name })
            }
          }
        } catch {
          // An unusable draft, or its project was deleted: keep what we have, unsaved.
          set({ projectId: null, savedDesign: null })
        }
        set({ ready: true })
      } catch (e) {
        set({ loadError: messageOf(e) })
      }
    },

    notify: (text, tone = 'info') => set({ notice: { text, tone } }),
    select: (id) => set({ selected: id, target: null }),
    aim: (port) => set({ target: port, selected: null }),

    async add(templateId, given = {}, byFarEnd = false) {
      report(
        await edit(async () => {
          const { design, templates } = get()
          const t = templates.find((x) => x.model_id === templateId)!
          // Follow the track's shared width and walls.
          const model = design.modules.find((m) => (isBuilding(t) ? template(m).category === t.category : !isBuilding(template(m))))
          const shared: Params = Object.fromEntries(
            Object.entries(t.parameters).flatMap(([k, s]) => (model && s.type === 'number' && s.shared ? [[k, model.params[k]]] : [])),
          )
          // And its road style, as the last piece has it.
          const styled = design.modules.findLast((m) => 'theme' in template(m).parameters)
          if (styled && 'theme' in t.parameters) {
            shared.theme = shapeOf(styled)!.params.theme
            if (shared.theme !== 'plain' && 'gate' in t.parameters) shared.gate = shared.theme
          }
          if (isBuilding(t)) Object.assign(shared, roomIn(t, design.vehicle, given))
          if (isRoadTower(t)) Object.assign(shared, roomOnTower(design.vehicle))
          const draft: Piece = {
            id: newId(),
            template_id: t.model_id,
            template_version: t.version,
            params: { ...shared, ...given },
            pose: { x: 0, y: 0, z: 0, rotation: 0 },
            printed: false,
          }
          const { ports: kinds } = await buildShape(draft)
          const end = nextEnd(kinds)
          if (end && isBuilding(t)) {
            // Match the compartments of the garage it joins.
            const host = design.modules.find((m) => m.id === end.piece)!
            for (const [k, s] of Object.entries(t.parameters)) if (s.type === 'number' && s.linked) draft.params[k] = host.params[k]
          }
          if (end && !isBuilding(t)) {
            // Take the width of the end it joins; a Width Change must lead to another one.
            const width = widthAt(design.modules.find((m) => m.id === end.piece)!, end.port)
            draft.params.width = width
            const far = t.parameters.end_width
            if (far?.type === 'number' && !given.end_width) draft.params.end_width = width >= 80 ? 60 : 80
            // An adjustable piece reaches for the end across the gap.
            if (templateId === 'TR23') {
              const { min, max } = t.parameters.length as { min: number; max: number }
              const gap = straightGap(end, findLinks(design.modules.map(placed)).open.filter((o) => o.piece !== end.piece || o.port !== end.port), min, max)
              if (gap) {
                draft.params.length = gap
                get().notify(`Set to ${gap} mm to close the gap.`)
              }
            }
          }
          let piece = { ...draft, params: (await buildShape(draft)).params }
          if (!end && design.modules.length) piece.pose = { ...piece.pose, x: Math.ceil((rightEdge(design.modules) + 40) / 10) * 10 }
          if (end) {
            const ports = shapeOf(piece)!.ports
            const by = (byFarEnd ? ports.at(-1) : ports.find((p) => MATES[p.type] === end.type))!
            try {
              piece = await lift(piece, by.id, end.elevation)
            } catch {
              get().notify(`${t.name} can't sit at this height, so it doesn't line up yet.`, 'error')
            }
            piece = { ...piece, pose: poseAgainst(shapeOf(piece)!.ports.find((p) => p.id === by.id)!, end) }
          }
          const first = design.modules.length === 0
          return {
            pieces: [...design.modules, piece],
            // Garages are big: bring the new one into view.
            extra: { selected: piece.id, target: null, ...(first || t.category !== 'track' ? { fitView: get().fitView + 1 } : {}) },
          }
        }),
      )
    },

    async duplicate(id) {
      const p = get().design.modules.find((m) => m.id === id)
      if (!p) return
      set({ selected: id, target: null })
      await get().add(p.template_id, p.params)
    },

    remove(id) {
      void edit(async () => ({
        pieces: get().design.modules.filter((m) => m.id !== id),
        extra: { selected: null, target: null },
      }))
    },

    setParam: (id, name, value) =>
      edit(async () => {
        const p = get().design.modules.find((m) => m.id === id)
        if (!p) return { pieces: get().design.modules }
        const follow = name === 'end_width' ? downstream(id, Number(value)) : []
        return { pieces: await reseat([...joined(p, { [name]: value }), ...follow], id) }
      }, `${id}.${name}`),

    async surprise(id) {
      const p = get().design.modules.find((m) => m.id === id)
      if (!p || !isRoadhouse(template(p))) return
      const { printer, vehicle } = get().design
      const size = printer.custom ?? get().printers.find((x) => x.id === printer.profile_id) ?? { x: 220, y: 220, z: 250 }
      const bed = [size.x - 2 * printer.bed_clearance, size.y - 2 * printer.bed_clearance, size.z]
      const joined = findLinks(get().design.modules.map(placed)).links.some((l) => l.some((r) => r.piece === id))
      report(await get().setMany(id, surprise(template(p), p.params, { car: vehicle, bed, joined })))
    },

    setTheme: (theme) =>
      edit(async () => {
        const { modules } = get().design
        const fits = (p: Piece) => 'theme' in template(p).parameters
        const changed = modules.filter((p) => fits(p) && !p.printed).map((p) => ({ ...p, params: { ...p.params, theme, ...(theme !== 'plain' && 'gate' in p.params ? { gate: theme } : {}) } }))
        if (changed.length < modules.filter(fits).length) get().notify('Pieces that are already printed keep their style.')
        return { pieces: changed.length ? await reseat(changed, changed[0].id) : modules }
      }, 'theme'),

    setShared: (name, value) =>
      edit(async () => {
        const all = get().design.modules.filter((p) => name in p.params && !isBuilding(template(p)))
        // Beyond a Width Change the track has a width of its own.
        const before = all[0]?.params[name]
        const names = name === 'width' ? ['width', 'end_width'] : [name]
        const changed = all.flatMap((p) => {
          const hit = names.filter((k) => p.params[k] !== undefined && (name !== 'width' || p.params[k] === before))
          return hit.length ? [{ ...p, params: { ...p.params, ...Object.fromEntries(hit.map((k) => [k, value])) } }] : []
        })
        return { pieces: await reseat(changed, all[0]?.id ?? '') }
      }, `shared.${name}`),

    setMany: (id, params) =>
      edit(async () => {
        const p = get().design.modules.find((m) => m.id === id)!
        return { pieces: await reseat(joined(p, params), id) }
      }),

    async expand(id, cars, where) {
      const { modules } = get().design
      const group = new Set(walkAll(id))
      const { open } = findLinks(modules.map(placed))
      // The outermost free side of these garages, in line with the chosen one if possible.
      const chosen = modules.find((m) => m.id === id)!
      if (template(chosen).category === 'tower') return addLevels(modules.filter((m) => group.has(m.id)), cars)
      const sides = open.filter((o) => o.type === `grid_${where}` && group.has(o.piece))
      const end = sides.find((o) => o.piece === id) ?? sides.at(-1)
      if (!end) return get().notify('There is no free side here. Try the other direction.', 'error')
      const host = modules.find((m) => m.id === end.piece)!
      const { columns, rows } = host.params as Record<string, number>
      const size = where === 'right' ? { rows, columns: Math.ceil(cars / rows) } : { columns, rows: Math.ceil(cars / columns) }
      if (Math.max(size.rows, size.columns) > 20) return get().notify('That is too many for one step. Add them in smaller groups.', 'error')
      set({ target: { piece: end.piece, port: end.port }, selected: null })
      await get().add(host.template_id, { ...host.params, ...size })
    },

    setPrinted: (ids, printed) =>
      void edit(async () => ({ pieces: get().design.modules.map((m) => (ids.includes(m.id) ? { ...m, printed } : m)) })),

    async startBuilding(templateId, cars) {
      await get().start('empty')
      const t = get().templates.find((x) => x.model_id === templateId)!
      set({ builder: t.category, name: BUILDERS[t.category].project })
      if (isRoadTower(t)) {
        await get().add(templateId, turnsFor(cars))
        return set({ past: [] })
      }
      const defaults = Object.fromEntries(Object.entries(t.parameters).map(([k, s]) => [k, s.default]))
      await get().add(templateId, layoutFor(t, cars, { ...defaults, ...roomIn(t, get().design.vehicle, {}) }))
      set({ past: [] })
    },

    async turnAround(id) {
      report(
        await edit(async () => {
          const { modules } = get().design
          const piece = modules.find((m) => m.id === id)!
          const ports = shapeOf(piece)!.ports
          const { links } = findLinks(modules.map(placed))
          const link = links.find((l) => l.some((r) => r.piece === id))
          if (!link || ports.length < 2) return { pieces: modules.map((m) => (m.id === id ? spin(m, 180) : m)) }
          const [mine, other] = link[0].piece === id ? link : [link[1], link[0]]
          const host = modules.find((m) => m.id === other.piece)!
          const end = toWorld(placed(host), shapeOf(host)!.ports.find((p) => p.id === other.port)!)
          const next = ports[(ports.findIndex((p) => p.id === mine.port) + 1) % ports.length]
          let turned: Piece
          try {
            turned = await lift(piece, next.id, end.elevation)
          } catch {
            throw new ApiError("Turned around, this piece would go below the ground. Raise the track first.")
          }
          turned = { ...turned, pose: poseAgainst(shapeOf(turned)!.ports.find((p) => p.id === next.id)!, end) }
          return { pieces: modules.map((m) => (m.id === id ? turned : m)) }
        }),
      )
    },

    rotate: (id, by) => void edit(async () => ({ pieces: get().design.modules.map((m) => (m.id === id ? spin(m, by) : m)) }), `${id}.spin`),

    dragTo(id, pose) {
      const { modules } = get().design
      const piece = modules.find((m) => m.id === id)
      if (!piece) return
      const others = modules.filter((m) => m.id !== id).map(placed)
      set({ drag: { id, pose: snap({ ...placed(piece), pose }, others, 30) ?? { ...pose, z: 0 } }, selected: id, target: null })
    },

    async drop() {
      const { drag } = get()
      if (!drag) return
      await edit(async () => {
        const { modules } = get().design
        let piece = { ...modules.find((m) => m.id === drag.id)!, pose: drag.pose }
        // Match the height of the end it was dropped on, where possible.
        const { links } = findLinks([...modules.filter((m) => m.id !== drag.id), piece].map(placed))
        const link = links.find((l) => l.some((r) => r.piece === drag.id))
        if (link) {
          const [mine, other] = link[0].piece === drag.id ? link : [link[1], link[0]]
          const host = modules.find((m) => m.id === other.piece)!
          try {
            piece = await lift(piece, mine.port, shapeOf(host)!.ports.find((p) => p.id === other.port)!.elevation)
          } catch {
            // Left as is; the height difference shows up as a problem.
          }
        }
        return { pieces: modules.map((m) => (m.id === drag.id ? piece : m)) }
      })
      set({ drag: null })
    },

    settings: (change) => commit({ ...get().design, ...change }, {}, `settings.${Object.keys(change)}`),

    undo: () =>
      set(({ past, future, design }) =>
        past.length ? { design: past.at(-1)!, past: past.slice(0, -1), future: [design, ...future], selected: null, target: null } : {},
      ),
    redo: () =>
      set(({ past, future, design }) =>
        future.length ? { design: future[0], past: [...past, design], future: future.slice(1), selected: null, target: null } : {},
      ),

    async start(starterId) {
      const { printer, vehicle, fit } = get().design
      await show({ ...emptyDesign(), printer, vehicle, fit }, { projectId: null, savedDesign: null, savedName: '', name: 'My track', builder: 'track', summary: null })
      for (const [t, params, far] of STARTERS.find((s) => s.id === starterId)!.pieces) await get().add(t, params, far)
      set({ selected: null, past: [], fitView: get().fitView + 1 })
    },

    rename: (name) => set({ name }),

    async save() {
      const { projectId, design } = get()
      const name = get().name.trim() || BUILDERS[get().builder].project
      const p = await api.save(projectId, name, design)
      set({ projectId: p.id, savedDesign: design, savedName: name, name })
      return p.id
    },

    async open(id) {
      const p = await api.project(id)
      await show(p.design, { projectId: p.id, name: p.name, savedDesign: p.design, savedName: p.name, summary: null })
    },
  }
})

/** Corners of a piece's bounding box on the ground, in the scene. */
function corners(p: Piece) {
  const g = shapeOf(p)!.geometry
  if (!g.boundingBox) g.computeBoundingBox()
  const { min, max } = g.boundingBox!
  return [min.x, max.x].flatMap((x) => [min.y, max.y].map((y) => toWorld(placed(p), { id: '', x, y, rotation: 0, elevation: 0, type: '' })))
}
const rightEdge = (pieces: Piece[]) => Math.max(...pieces.flatMap((p) => corners(p).map((c) => c.x)))

function spin(p: Piece, by: number): Piece {
  // Turn about the middle of the piece rather than its first end.
  const g = shapeOf(p)!.geometry
  if (!g.boundingBox) g.computeBoundingBox()
  const { min, max } = g.boundingBox!
  const mid: Port = { id: '', x: (min.x + max.x) / 2, y: (min.y + max.y) / 2, rotation: 0, elevation: 0, type: '' }
  const centre = toWorld(placed(p), mid)
  const rotation = normalise(p.pose.rotation + by)
  return { ...p, pose: { ...poseAgainst(mid, { x: centre.x, y: centre.y, rotation: rotation + 180, elevation: 0 }), z: p.pose.z } }
}

export const isDirty = (s: State) => s.design.modules.length > 0 && (s.design !== s.savedDesign || s.name !== s.savedName)

export type { ProjectInfo }

// ------------------------------------------- checks and draft, after changes

let timer: ReturnType<typeof setTimeout> | undefined
useStudio.subscribe((s, before) => {
  if (!s.ready || (s.design === before.design && s.name === before.name && s.projectId === before.projectId && before.ready)) return
  storage.set(DRAFT, JSON.stringify({ design: s.design, name: s.name, projectId: s.projectId }))
  if (s.design === before.design && before.ready) return
  clearTimeout(timer)
  if (!s.design.modules.length) {
    useStudio.setState({ summary: null, checking: false })
    return
  }
  useStudio.setState({ checking: true })
  timer = setTimeout(async () => {
    const { design } = useStudio.getState()
    try {
      const summary = await api.validate(design)
      if (useStudio.getState().design === design) useStudio.setState({ summary, checking: false })
    } catch (e) {
      if (useStudio.getState().design === design) useStudio.setState({ checking: false, summary: null, notice: { text: messageOf(e), tone: 'error' } })
    }
  }, 300)
})
