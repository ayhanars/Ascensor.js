export type Value = number | string
export type Params = Record<string, Value>

export interface NumberSpec {
  type: 'number'
  label: string
  default: number
  min: number
  max: number
  step: number
  unit: 'mm' | 'deg' | 'count'
  advanced?: boolean
  shared?: boolean // one value for the whole track
  linked?: boolean // one value for all joined garages
}
export interface ChoiceSpec {
  type: 'choice'
  label: string
  default: string
  options: string[]
  advanced?: boolean
}
export interface TextSpec {
  type: 'text'
  label: string
  default: string
  max_length: number
  advanced?: boolean
}
export type ParamSpec = NumberSpec | ChoiceSpec | TextSpec

export interface Template {
  model_id: string
  name: string
  category: string
  tier: 'free' | 'premium'
  icon: { path: string; filled: boolean }
  version: string
  group: string
  description: string
  hidden?: boolean // not offered, but still opens in projects that have it
  generator: string
  parameters: Record<string, ParamSpec>
}

export interface Printer {
  id: string
  brand: string
  model: string
  x: number
  y: number
  z: number
}

export interface Port {
  id: string
  x: number
  y: number
  rotation: number
  elevation: number
  type: string
  width?: number | null // where the track changes width
}

export interface Pose {
  x: number
  y: number
  z: number // height, for garages; tracks have their own setting
  rotation: number
}

export interface Piece {
  id: string
  template_id: string
  template_version: string
  params: Params
  pose: Pose
  printed: boolean
}

export type FitPreset = 'tight' | 'standard' | 'loose' | 'custom'

export interface Design {
  schema_version: 1
  mcs_version: 'MCS-1' | 'MCS-2' | 'MCS-3'
  printer: {
    profile_id: string
    custom: { x: number; y: number; z: number } | null
    nozzle: number
    bed_clearance: number
  }
  vehicle: { width: number; length: number; height: number; side_clearance: number }
  fit: { preset: FitPreset; custom: number | null }
  modules: Piece[]
}

export interface Issue {
  severity: 'error' | 'warning'
  code: string
  message: string
  modules: string[]
}

export interface Summary {
  ok: boolean
  issues: Issue[]
  parts: { name: string; label: string; count: number; size: number[]; grams: number }[]
  part_count: number
  size: number[]
  open_ends: number
  /** Every connector key: x, y, z, rotation, and how it lies (0 flat, 1 in a back, 2 upright in a back). */
  keys: [x: number, y: number, z: number, rotation: number, lies: number][]
  /** Every built-in joint, two hooks each: x, y, rotation, and from which height to which. */
  hooks: [x: number, y: number, rotation: number, low: number, high: number][]
  capacity: number
  estimate: { grams: number; minutes: number; note: string }
}

export interface ProjectInfo {
  category: string | null
  id: string
  name: string
  updated_at: string
  module_count: number
}

export interface ExportJob {
  id: string
  status: 'pending' | 'processing' | 'validating' | 'completed' | 'failed'
  error: string | null
}
