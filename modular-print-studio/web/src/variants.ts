// How drive-through buildings and road towers look on screen, and random new buildings.

import type { Params, Template } from './types'

/** Screen colours per part. Every part also prints on its own, so each can have its own filament. */
const COMMON = { plot: '#8f979f', posts: '#e8ebee', pumps: '#e8ebee', canopy: '#f4f5f6' }
const PALETTES: Record<string, Record<string, string>> = {
  classic: { ...COMMON, building: '#ead9b8', roof: '#b5543a', letters: '#3b4a5a' },
  red: { ...COMMON, building: '#f1efe9', roof: '#c8352e', canopy: '#d63a32', letters: '#c8352e' },
  blue: { ...COMMON, building: '#dfe8f0', roof: '#2b62a8', canopy: '#2f6fc0', letters: '#2b62a8' },
  green: { ...COMMON, building: '#eef0e2', roof: '#3b8256', canopy: '#3f9362', letters: '#2f7a4c' },
  yellow: { ...COMMON, building: '#f6d978', roof: '#4a4f57', canopy: '#f2b61f', letters: '#33383f' },
  night: { ...COMMON, plot: '#5b626b', building: '#434b57', roof: '#242a33', canopy: '#242a33', letters: '#3fd6e0' },
}
/** Canopies share their colour with the letters' background, so the letters turn white there. */
const ON_CANOPY: Record<string, string> = { classic: '#3b4a5a', yellow: '#33383f', night: '#3fd6e0' }
const TOWER = { deck: '#18b0a4', turn: '#ffb02e', leg: '#8f979f' }

/** One red, green and blue value per point, or null for a piece in a single colour. */
export function paint(tones: [string, number][], params: Params, rgb: (hex: string) => number[]): Float32Array | null {
  let palette: Record<string, string> | undefined = PALETTES[String(params.colors)]
  if (palette && params.building === 'canopy') palette = { ...palette, letters: ON_CANOPY[String(params.colors)] ?? '#ffffff' }
  if (!palette && tones.some(([t]) => t === 'turn')) palette = TOWER
  if (!palette) return null
  const out = new Float32Array(3 * tones.reduce((sum, [, n]) => sum + n, 0))
  let at = 0
  for (const [tone, n] of tones) {
    const c = rgb(palette[tone] ?? '#9aa5b1')
    for (let i = 0; i < n; i++, at += 3) out.set(c, at)
  }
  return out
}

export const isRoadhouse = (t?: Template) => t?.generator === 'roadhouse'
/** Settings that do nothing for an open canopy. */
export const HALL_ONLY = ['roof', 'windows', 'upstairs']

interface Limits {
  car: { width: number; height: number }
  bed: number[] // room on the print bed: x, y, z
  joined: boolean // roads are joined to it, so its lanes and side roads stay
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
    out.lanes = pick([1, 2])
    if (joined) Object.assign(out, { lanes: now.lanes, side_roads: now.side_roads })
    // Doors slope at the top, so a wide road needs a higher one for the same car.
    const hall = out.building === 'hall'
    const least = Math.ceil(hall ? Math.max(width / 2, car.height + 3 + car.width / 2 - 10, car.height + 3) : car.height + 2)
    const clear = Math.min(90, Math.max(least, size('clear_height')))
    out.clear_height = clear
    out.upstairs = Math.floor(random() * (1 + Math.min(2, Math.max(0, Math.floor((bed[2] - clear - 16) / 34)))))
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
  return many('side_roads') * many('equipment') * many('lanes') * (1 + HALL_ONLY.reduce((n, name) => n * many(name), 1))
}
