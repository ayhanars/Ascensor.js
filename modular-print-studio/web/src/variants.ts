// How the shops beside the track look on screen, and random new ones.

import type { Params, Template } from './types'

/** Screen colours per part. Every part also prints on its own, so each can have its own filament. */
const COMMON = { plot: '#8f979f', posts: '#e8ebee', pumps: '#e8ebee', trees: '#3f9a57', canopy: '#f4f5f6', sign: '#f4f5f6' }
const PALETTES: Record<string, Record<string, string>> = {
  classic: { ...COMMON, building: '#ead9b8', roof: '#b5543a', sign: '#3b4a5a', letters: '#ffffff' },
  red: { ...COMMON, building: '#f1efe9', roof: '#c8352e', canopy: '#d63a32', letters: '#c8352e' },
  blue: { ...COMMON, building: '#dfe8f0', roof: '#2b62a8', canopy: '#2f6fc0', letters: '#2b62a8' },
  green: { ...COMMON, building: '#eef0e2', roof: '#3b8256', canopy: '#3f9362', letters: '#2f7a4c' },
  yellow: { ...COMMON, building: '#f6d978', roof: '#4a4f57', canopy: '#f2b61f', sign: '#33383f', letters: '#ffd24a' },
  night: { ...COMMON, plot: '#5b626b', building: '#434b57', roof: '#242a33', canopy: '#242a33', sign: '#1b2027', letters: '#3fd6e0' },
}

/** One red, green and blue value per point, or null for a piece in a single colour. */
export function paint(tones: [string, number][], params: Params, rgb: (hex: string) => number[]): Float32Array | null {
  const palette = PALETTES[String(params.colors)]
  if (!palette) return null
  const out = new Float32Array(3 * tones.reduce((sum, [, n]) => sum + n, 0))
  let at = 0
  for (const [tone, n] of tones) {
    const c = rgb(palette[tone] ?? '#9aa5b1')
    for (let i = 0; i < n; i++, at += 3) out.set(c, at)
  }
  return out
}

export const isShop = (t?: Template) => t?.generator === 'roadside'

interface Limits {
  car: { length: number; height: number }
  bed: number[] // room on the print bed: x, y, z
}
const between = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))

/** Every choice at random. Keeps the name, and the sizes too unless the new look needs others to work or to fit the printer. */
export function surprise(t: Template, now: Params, { car, bed }: Limits, random = Math.random): Params {
  const size = (name: string) => Number(now[name])
  let out = now
  for (let attempt = 0; attempt < 40; attempt++) {
    out = { ...now }
    for (const [name, spec] of Object.entries(t.parameters)) if (spec.type === 'choice') out[name] = spec.options[Math.floor(random() * spec.options.length)]
    const inside = out.front === 'drive-in'
    // Room for the car under the canopy, or through the doors.
    const over = out.canopy === 'yes' ? 22 : inside ? 17 : 0
    const tall = over ? Math.min(70, Math.max(Math.ceil(car.height + over), size('floor_height'))) : size('floor_height')
    out.floor_height = tall
    const most = between(1 + Math.floor((bed[2] - 7 - tall) / (0.75 * tall)), 1, 3)
    out.floors = 1 + Math.floor(random() * most)
    // The plot has to fit the bed: give up space in front first, then the building's depth.
    const room = Math.min(bed[0], bed[1]) - size('width') - 2 * size('wall_thickness') - 4
    const leastFront = out.canopy === 'yes' || out.outside === 'pumps' ? 40 : 20
    const leastDepth = inside ? Math.ceil(car.length + 6) : 30
    const depth = between(size('building_depth'), leastDepth, Math.max(leastDepth, Math.floor(room - leastFront)))
    const front = between(size('forecourt'), leastFront, Math.max(leastFront, Math.floor(room - depth)))
    Object.assign(out, { building_depth: Math.min(120, depth), forecourt: front })
    if (depth + front <= room && depth <= 120) break
  }
  return out
}

/** How many looks the choices of a template give, before sizes and names. Colours don't count: they are only for the screen. */
export const looks = (t: Template) =>
  Object.entries(t.parameters).reduce((n, [name, s]) => n * (s.type === 'choice' && name !== 'colors' ? s.options.length : s.type === 'number' && s.unit === 'count' ? s.max - s.min + 1 : 1), 1)
