import { BufferAttribute, BufferGeometry } from 'three'
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { create } from 'zustand'
import { api, ApiError } from './api'
import { findLinks, normalise, poseAgainst, snap, toWorld, walk, type Placed, type PortRef, type WorldPort } from './layout'
import { storage } from './storage'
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
  category: 'track',
  mcs_version: 'MCS-1',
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
  { id: 'empty', name: 'Empty', text: 'Start from scratch', pieces: [] },
]

// ------------------------------------------------------------- piece shapes

const cache = new Map<string, Built>()
const keyOf = (p: Pick<Piece, 'template_id' | 'template_version' | 'params'>) =>
  `${p.template_id}@${p.template_version}:${JSON.stringify(Object.entries(p.params).sort(([a], [b]) => (a < b ? -1 : 1)))}`

export const shapeOf = (p: Piece): Built | undefined => cache.get(keyOf(p))

async function buildShape(p: Pick<Piece, 'template_id' | 'template_version' | 'params'>): Promise<Built> {
  const hit = cache.get(keyOf(p))
  if (hit) return hit
  const r = await api.build(p.template_id, p.template_version, p.params)
  const raw = new BufferGeometry()
  raw.setAttribute('position', new BufferAttribute(new Float32Array(r.positions), 3))
  raw.setIndex(r.indices)
  const built = { params: r.params, ports: r.ports, geometry: toCreasedNormals(raw, 0.6) }
  // Key on the full settings too, since that's what a placed piece stores.
  cache.set(keyOf(p), built)
  cache.set(keyOf({ ...p, params: r.params }), built)
  return built
}

export function placed(p: Piece): Placed {
  return { id: p.id, pose: p.pose, ports: shapeOf(p)?.ports ?? [] }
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
  add(templateId: string, params?: Params, byFarEnd?: boolean): Promise<void>
  duplicate(id: string): Promise<void>
  remove(id: string): void
  setParam(id: string, name: string, value: Value): Promise<string | null>
  setShared(name: string, value: number): Promise<string | null>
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
        const end = toWorld(placed(base), shapeOf(base)!.ports.find((p) => p.id === from.port)!)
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

  /** Where the next piece goes: the chosen open end, or the latest one. */
  function nextEnd(): WorldPort | null {
    const { design, target, selected } = get()
    const { open } = findLinks(design.modules.map(placed))
    return (
      open.find((o) => o.piece === target?.piece && o.port === target.port) ??
      open.findLast((o) => o.piece === selected) ??
      open.at(-1) ??
      null
    )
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

  async function show(design: Design, extra: Partial<State>) {
    await Promise.all(design.modules.map(buildShape))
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
          const end = nextEnd()
          // Follow the track's shared width and walls.
          const model = design.modules[0]
          const shared = Object.fromEntries(
            Object.entries(t.parameters).flatMap(([k, s]) => (model && s.type === 'number' && s.shared ? [[k, model.params[k]]] : [])),
          )
          const draft: Piece = {
            id: newId(),
            template_id: t.model_id,
            template_version: t.version,
            params: { ...shared, ...given },
            pose: { x: 0, y: 0, rotation: 0 },
          }
          let piece = { ...draft, params: (await buildShape(draft)).params }
          if (end) {
            const ports = shapeOf(piece)!.ports
            const by = (byFarEnd ? ports.at(-1) : ports[0])!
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
            extra: { selected: piece.id, target: null, ...(first ? { fitView: get().fitView + 1 } : {}) },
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
        return { pieces: await reseat([{ ...p, params: { ...p.params, [name]: value } }], id) }
      }, `${id}.${name}`),

    setShared: (name, value) =>
      edit(async () => {
        const all = get().design.modules
        return { pieces: await reseat(all.map((p) => ({ ...p, params: { ...p.params, [name]: value } })), all[0]?.id ?? '') }
      }, `shared.${name}`),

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
      set({ drag: { id, pose: snap({ ...placed(piece), pose }, others, 30) ?? pose }, selected: id, target: null })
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
      await show({ ...emptyDesign(), printer, vehicle, fit }, { projectId: null, savedDesign: null, savedName: '', name: 'My track', summary: null })
      for (const [t, params, far] of STARTERS.find((s) => s.id === starterId)!.pieces) await get().add(t, params, far)
      set({ selected: null, past: [], fitView: get().fitView + 1 })
    },

    rename: (name) => set({ name }),

    async save() {
      const { projectId, design } = get()
      const name = get().name.trim() || 'My track'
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

function spin(p: Piece, by: number): Piece {
  // Turn about the middle of the piece rather than its first end.
  const g = shapeOf(p)!.geometry
  if (!g.boundingBox) g.computeBoundingBox()
  const { min, max } = g.boundingBox!
  const mid: Port = { id: '', x: (min.x + max.x) / 2, y: (min.y + max.y) / 2, rotation: 0, elevation: 0 }
  const centre = toWorld(placed(p), mid)
  const rotation = normalise(p.pose.rotation + by)
  return { ...p, pose: poseAgainst(mid, { x: centre.x, y: centre.y, rotation: rotation + 180 }) }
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
