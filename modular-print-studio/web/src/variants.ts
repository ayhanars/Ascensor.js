// How styled roads, drive-through buildings and road towers look on screen, and random new buildings.

import type { Params, Template } from './types'

/** Screen colours per part. Every part also prints on its own, so each can have its own filament. */
const COMMON = { plot: '#3d434c', posts: '#f2f4f6' }
const PALETTES: Record<string, Record<string, string>> = {
  classic: { ...COMMON, main: '#e4572e', accent: '#1f9e9a', building: '#fff4dc', roof: '#e4572e', canopy: '#e4572e', trim: '#1f9e9a', decor: '#e4572e', pumps: '#1f9e9a', panel: '#17474f', letters: '#ffe9b0' },
  red: { ...COMMON, main: '#e0241b', accent: '#ffbe0b', building: '#e02b20', roof: '#ffffff', canopy: '#e02b20', trim: '#ffc72c', decor: '#ffc72c', pumps: '#e02b20', panel: '#ffffff', letters: '#e02b20' },
  blue: { ...COMMON, main: '#1273e6', accent: '#ffd21f', building: '#1e7be0', roof: '#35c4f0', canopy: '#1e7be0', trim: '#ffffff', decor: '#8be4ff', pumps: '#ff4fa0', panel: '#ffffff', letters: '#1260bd' },
  green: { ...COMMON, main: '#2fae3b', accent: '#ffd21f', building: '#2b3138', roof: '#6fd128', canopy: '#2b3138', trim: '#6fd128', decor: '#6fd128', pumps: '#14181d', panel: '#6fd128', letters: '#14181d' },
  yellow: { ...COMMON, main: '#f5a800', accent: '#2b3442', building: '#ffc61a', roof: '#e8352c', canopy: '#ffc61a', trim: '#ffffff', decor: '#1d2127', pumps: '#e8352c', panel: '#1d2127', letters: '#ffd84d' },
  night: { ...COMMON, main: '#6a3df0', accent: '#3fe0e6', plot: '#4b525c', posts: '#9a5cff', building: '#232a3b', roof: '#3a2a6b', canopy: '#232a3b', trim: '#9a5cff', decor: '#ff3fa4', pumps: '#3fe0e6', panel: '#0f1420', letters: '#3fe0e6' },
}
/** Roads by style. `plain` is for a Big Gate on a plain road. */
const ROADS: Record<string, Record<string, string>> = {
  plain: { road: '#8a94a0', wall: '#8a94a0' },
  city: { road: '#4a515b', wall: '#a9b1ba', line: '#ffd23f', edge: '#ffffff', cover: '#20252c', rail: '#e9edf1', rib: '#c9d0d8', post: '#1f5fae', lamp: '#ffe27a' },
  race: { road: '#343a43', wall: '#ffffff', line: '#ffffff', white: '#ffffff', stripe: '#e6281e', tyre: '#15181c' },
  dragon: { road: '#e8b65a', wall: '#14804a', belly: '#a8641c', scale: '#22b455', spike: '#ff7a1a' },
}
const TOWER = { deck: '#18b0a4', turn: '#ffb02e', leg: '#8f979f' }

/** One red, green and blue value per point, or null for a piece in a single colour. */
export function paint(tones: [string, number][], params: Params, rgb: (hex: string) => number[]): Float32Array | null {
  let palette: Record<string, string> | undefined = PALETTES[String(params.colors)]
  if (!palette && tones.some(([t]) => t === 'turn')) palette = TOWER
  if (!palette && tones.some(([t]) => t === 'road')) palette = ROADS[String(params.theme)]
  if (!palette) return null
  const out = new Float32Array(3 * tones.reduce((sum, [, n]) => sum + n, 0))
  let at = 0
  for (const [tone, n] of tones) {
    const c = rgb(tone.startsWith('#') ? tone : (palette[tone] ?? '#9aa5b1')) // figures have their own colours
    for (let i = 0; i < n; i++, at += 3) out.set(c, at)
  }
  return out
}

export const isRoadhouse = (t?: Template) => t?.generator === 'roadhouse'
/** Width of the islands of a giant building. Traffic lights need more room to stand. */
export const islandOf = (p: object) => {
  const { shape, island } = p as { shape: string; island: number }
  return shape === 'lights' ? Math.max(island, 26) : island
}
export const isGiant = (t?: Template) => t?.generator === 'giant'
/** Settings that do nothing for an open canopy. */
export const HALL_ONLY = ['roof', 'windows', 'upstairs', 'crest']

interface Limits {
  car: { width: number; height: number }
  bed: number[] // room on the print bed: x, y, z
  joined: boolean // roads are joined to it, so its lanes and side roads stay
}

/** Another shape and other colours. All shapes are equally long, so the track around them stays as it is. */
export function surpriseGiant(t: Template, now: Params, joined: boolean, random = Math.random): Params {
  const options = (name: string) => (t.parameters[name] as { options: string[] }).options
  const other = (name: string, from = options(name)) => {
    const rest = from.filter((o) => o !== now[name])
    return rest[Math.floor(random() * rest.length)]
  }
  // Traffic lights have their lanes further apart, and only the burger has side roads.
  const fixed = joined && (now.side_roads !== 'none' || (now.lanes === 2 && now.shape === 'lights'))
  const shapes = options('shape').filter((s) => !(joined && now.lanes === 2 && s === 'lights'))
  return { ...now, colors: other('colors'), ...(fixed ? {} : { shape: other('shape', shapes) }) }
}

/** Every choice at random. Keeps the name, and the sizes too unless the new look needs others to work or to fit the printer. */
export function surprise(t: Template, now: Params, { car, bed, joined }: Limits, random = Math.random): Params {
  const size = (name: string) => Number(now[name])
  const pick = <T>(from: readonly T[]) => from[Math.floor(random() * from.length)]
  const width = size('width')
  const flat = Math.min(bed[0], bed[1])
  let out = now
  for (let attempt = 0; attempt < 60; attempt++) {
    out = { ...now }
    for (const [name, spec] of Object.entries(t.parameters)) if (spec.type === 'choice') out[name] = pick(spec.options)
    // The lanes are the person's own choice, and so are roads that are joined already.
    if (joined) out.side_roads = now.side_roads
    // Doors slope at the top, so a wide road needs a higher one for the same car.
    const hall = out.building === 'hall'
    const least = Math.ceil(hall ? Math.max(width / 2 + 3, car.height + car.width / 2 - 2, car.height + 3) : car.height + 2)
    const clear = Math.min(90, Math.max(least, size('clear_height')))
    out.clear_height = clear
    out.upstairs = Math.floor(random() * (1 + Math.min(2, Math.max(0, Math.floor((bed[2] - clear - 32) / 34)))))
    // The joints stick out 10 mm at every road.
    const sides = { none: 0, left: 1, right: 1, both: 2 }[String(out.side_roads)]!
    const island = size('island')
    const across = Number(out.lanes) * (width + island) + island + 10 * sides
    const shortest = Math.max(60, sides ? width + 56 : 60)
    out.length = Math.max(shortest, Math.min(size('length'), Math.floor(flat - 20)))
    if (across <= flat && Number(out.length) + 20 <= flat) break
  }
  return out
}

/** How many different buildings the choices give, before sizes, names and colours. */
export function looks(t: Template): number {
  const many = (name: string) => {
    const s = t.parameters[name]
    return s.type === 'choice' ? s.options.length : s.type === 'number' ? s.max - s.min + 1 : 1
  }
  return many('side_roads') * many('equipment') * many('lanes') * many('topper') * many('decor') * (1 + HALL_ONLY.reduce((n, name) => n * many(name), 1))
}
