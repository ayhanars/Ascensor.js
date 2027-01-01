import { ApiError } from './errors'
import type { Design, ExportJob, Params, Port, Printer, ProjectInfo, Summary, Template } from './types'

export { ApiError }

// Stands in for an account: projects on the server belong to this random key.
function workspaceKey(): string {
  let key = localStorage.getItem('mps.workspace')
  if (!key) {
    key = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('')
    localStorage.setItem('mps.workspace', key)
  }
  return key
}

async function request(path: string, method = 'GET', body?: unknown): Promise<Response> {
  let res: Response
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: { 'X-Workspace-Key': workspaceKey(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch {
    throw new ApiError("Can't reach the server. Check your connection and try again.")
  }
  if (!res.ok) {
    const detail = await res.json().catch(() => null)
    throw new ApiError(
      typeof detail?.detail === 'string' ? detail.detail : 'Something went wrong. Please try again.',
      detail?.field,
    )
  }
  return res
}
const json = async <T>(...args: Parameters<typeof request>): Promise<T> => (await request(...args)).json()

export interface BuildResponse {
  params: Params
  ports: Port[]
  positions: number[]
  indices: number[]
  tones: [string, number][] // name and number of points of each body, in order
}
export type ProjectFull = ProjectInfo & { design: Design }

export interface Api {
  templates(): Promise<Template[]>
  printers(): Promise<Printer[]>
  fitPresets(): Promise<Record<string, number>>
  build(templateId: string, templateVersion: string, params: Params, standard: Design['mcs_version']): Promise<BuildResponse>
  validate(design: Design): Promise<Summary>
  projects(): Promise<ProjectInfo[]>
  project(id: string): Promise<ProjectFull>
  save(id: string | null, name: string, design: Design): Promise<ProjectFull>
  duplicate(id: string): Promise<ProjectFull>
  remove(id: string): Promise<unknown>
  startExport(id: string): Promise<ExportJob>
  exportStatus(id: string): Promise<ExportJob>
  download(path: string, filename: string): Promise<void>
}

export const api: Api = {
  templates: () => json<Template[]>('/templates'),
  printers: () => json<Printer[]>('/printers'),
  fitPresets: () => json<Record<string, number>>('/fit-presets'),
  build: (template_id: string, template_version: string, params: Params, mcs_version: Design['mcs_version']) =>
    json<BuildResponse>('/modules/build', 'POST', { template_id, template_version, params, mcs_version }),
  validate: (design: Design) => json<Summary>('/designs/validate', 'POST', design),
  projects: () => json<ProjectInfo[]>('/projects'),
  project: (id: string) => json<ProjectFull>(`/projects/${id}`),
  save: (id: string | null, name: string, design: Design) =>
    json<ProjectFull>(id ? `/projects/${id}` : '/projects', id ? 'PUT' : 'POST', { name, design }),
  duplicate: (id: string) => json<ProjectFull>(`/projects/${id}/duplicate`, 'POST'),
  remove: (id: string) => request(`/projects/${id}`, 'DELETE'),
  startExport: (id: string) => json<ExportJob>(`/projects/${id}/export`, 'POST'),
  exportStatus: (id: string) => json<ExportJob>(`/exports/${id}`),
  async download(path: string, filename: string) {
    const url = URL.createObjectURL(await (await request(path)).blob())
    const a = Object.assign(document.createElement('a'), { href: url, download: filename })
    document.body.append(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  },
}
