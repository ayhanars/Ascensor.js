// The web page edition: the same interface as api.ts, with the geometry engine
// running in the browser. Projects go to the page's private per-person storage
// when it has one, and to this browser otherwise.

import wasmUrl from 'manifold-3d/manifold.wasm?url'
import type { Api } from './api'
import { build, categoryOf, compile, PRINTERS, resolve, summarise, TEMPLATES, trimCaches } from './engine/design'
import { fitTest, packageDesign } from './engine/export'
import { loadKernel, scoped } from './engine/kernel'
import { FIT_PRESETS } from './engine/mcs'
import { ApiError } from './errors'
import { storage } from './storage'
import type { Design, ExportJob, Printer, ProjectInfo } from './types'

export { ApiError }

interface Row {
  name: string
  design: string // JSON, so it comes back exactly as saved
  module_count: number
  updated_at: string
}
interface Snapshot {
  id: string
  exists: boolean
  data(): Row | undefined
  metadata: { fromCache: boolean }
}
interface Doc {
  get(): Promise<Snapshot>
  set(data: Row): Promise<void>
  delete(): Promise<void>
}
interface Collection {
  doc(id: string): Doc
  get(): Promise<{ docs: Snapshot[]; empty: boolean; metadata: { fromCache: boolean } }>
}
interface Capabilities {
  db: { collection(path: string): Collection }
  user: { id(): Promise<string | null> }
  downloads: { save(file: { filename: string; data: Blob }): Promise<unknown> }
}
function use<K extends keyof Capabilities>(name: K): Promise<Capabilities[K] | null> {
  const claude = (window as unknown as { claude?: { use(n: K): Promise<Capabilities[K] | null> } }).claude
  return claude?.use ? claude.use(name).catch(() => null) : Promise.resolve(null)
}

const later = (ms: number) => new Promise<null>((r) => setTimeout(() => r(null), ms))
async function connect(): Promise<Collection | null> {
  const [db, user] = await Promise.all([use('db'), use('user')])
  const id = await user?.id()
  return db && id ? db.collection(`data/users/${id}`) : null
}
let opening: Promise<Collection | null> | undefined
const account = () => Promise.race([(opening ??= connect().catch(() => null)), later(10_000)])

const LOCAL = 'mps.projects'
const isLocal = (id: string) => id.startsWith('local-')
function localRows(): Record<string, Row> {
  try {
    return JSON.parse(storage.get(LOCAL) ?? '{}')
  } catch {
    return {}
  }
}
function writeLocal(rows: Record<string, Row>) {
  if (!storage.set(LOCAL, JSON.stringify(rows))) throw new ApiError("This browser won't let the page save. You can still download your files.")
}

const info = (id: string, r: Row): ProjectInfo => ({ id, category: categoryOf((JSON.parse(r.design) as Design).modules[0]) ?? null, name: r.name, updated_at: r.updated_at, module_count: r.module_count })
const full = (id: string, r: Row) => ({ ...info(id, r), design: JSON.parse(r.design) as Design })
const unreachable = () => new ApiError("Can't reach your saved projects right now. Try again in a moment.")

async function read(id: string): Promise<Row> {
  if (isLocal(id)) {
    const row = localRows()[id]
    if (row) return row
    throw new ApiError('This project no longer exists.')
  }
  const rows = await account()
  const snap = await rows?.doc(id).get().catch(() => null)
  if (!snap) throw unreachable()
  const row = snap.data()
  if (!row) throw snap.metadata.fromCache ? unreachable() : new ApiError('This project no longer exists.')
  return row
}

async function write(id: string | null, row: Row): Promise<string> {
  if (!id || !isLocal(id)) {
    const rows = await account()
    const target = id ?? crypto.randomUUID()
    try {
      if (rows) {
        await rows.doc(target).set(row)
        return target
      }
    } catch (e) {
      // People with view-only access can't write there; keep it in this browser.
      if ((e as { code?: string }).code !== 'invalid_argument') throw unreachable()
    }
  }
  const target = id && isLocal(id) ? id : `local-${crypto.randomUUID()}`
  writeLocal({ ...localRows(), [target]: row })
  return target
}

const rowOf = (name: string, design: Design): Row => ({
  name,
  design: JSON.stringify(design),
  module_count: design.modules.length,
  updated_at: new Date().toISOString(),
})

const files = new Map<string, Blob>()
const zip = (data: Uint8Array<ArrayBuffer>) => new Blob([data], { type: 'application/zip' })

function browserDownload(data: Blob, filename: string) {
  const url = URL.createObjectURL(data)
  const a = Object.assign(document.createElement('a'), { href: url, download: filename })
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

async function engine() {
  try {
    await loadKernel({ locateFile: () => wasmUrl })
  } catch {
    throw new ApiError("The 3D engine couldn't start. Reload the page, or try a current version of Chrome, Safari, Firefox or Edge.")
  }
  trimCaches()
}

export const api: Api = {
  async templates() {
    await engine()
    return TEMPLATES
  },
  printers: async (): Promise<Printer[]> => PRINTERS,
  fitPresets: async () => FIT_PRESETS,
  async build(template_id, template_version, params) {
    await engine()
    return scoped(() => {
      const { module, whole } = build({ template_id, template_version, params })
      const positions: number[] = []
      const indices: number[] = []
      const tones: [string, number][] = []
      for (const [tone, body] of module.preview?.() ?? [['', whole] as const]) {
        const mesh = body.getMesh()
        const start = positions.length / 3
        for (let i = 0; i < mesh.numVert; i++) for (let k = 0; k < 3; k++) positions.push(mesh.vertProperties[i * mesh.numProp + k])
        for (const i of mesh.triVerts) indices.push(start + i)
        tones.push([tone, mesh.numVert])
      }
      const template = TEMPLATES.find((t) => t.model_id === template_id)!
      return { params: resolve(template, params), ports: module.ports, positions, indices, tones }
    })
  },
  async validate(design) {
    await engine()
    return scoped(() => summarise(compile(design)))
  },
  async projects() {
    const local = Object.entries(localRows()).map(([id, r]) => info(id, r))
    const rows = await account()
    const got = rows ? await rows.get().catch(() => null) : { docs: [], empty: true, metadata: { fromCache: false } }
    if (!got || (got.empty && got.metadata.fromCache)) throw unreachable()
    return [...got.docs.map((d) => info(d.id, d.data()!)), ...local].sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1))
  },
  project: async (id) => full(id, await read(id)),
  async save(id, name, design) {
    const row = rowOf(name, design)
    return full(await write(id, row), row)
  },
  async duplicate(id) {
    const row = await read(id)
    const copy = { ...row, name: `${row.name.slice(0, 113)} (copy)`, updated_at: new Date().toISOString() }
    return full(await write(null, copy), copy)
  },
  async remove(id) {
    if (isLocal(id)) {
      const { [id]: _gone, ...rest } = localRows()
      return writeLocal(rest)
    }
    const rows = await account()
    if (!rows) throw unreachable()
    await rows.doc(id).delete().catch(() => {
      throw unreachable()
    })
  },
  async startExport(id) {
    const { name, design } = await read(id)
    await engine()
    const job: ExportJob = { id: crypto.randomUUID(), status: 'completed', error: null }
    try {
      files.clear()
      files.set(`/exports/${job.id}/download`, zip(packageDesign(name, JSON.parse(design))))
    } catch (e) {
      if (!(e instanceof ApiError)) throw new ApiError('Something went wrong while making your files. Please try again.')
      return { ...job, status: 'failed', error: e.message }
    }
    return job
  },
  async exportStatus() {
    throw new ApiError('This export is already finished.')
  },
  async download(path, filename) {
    if (path === '/fit-test') await engine()
    const data = path === '/fit-test' ? zip(fitTest()) : files.get(path)
    if (data && !('claude' in window)) return browserDownload(data, filename) // an ordinary website
    const downloads = await Promise.race([use('downloads'), later(10_000)])
    if (!data || !downloads) throw new ApiError("Files can't be downloaded here. Open this page while signed in to Claude.")
    try {
      await downloads.save({ filename, data })
    } catch (e) {
      const code = (e as { code?: string }).code
      throw new ApiError(
        code === 'declined'
          ? 'Download cancelled.'
          : code === 'rate_limited'
            ? 'A download is already waiting. Finish that one, then try again.'
            : "The files couldn't be downloaded here. Try opening this page in a browser on a computer.",
      )
    }
  },
}
