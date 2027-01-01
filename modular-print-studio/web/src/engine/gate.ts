// A big themed gate over the road. Port of backend/studio/gate.py, which explains it.

import { ApiError } from '../errors'
import type { Params } from '../types'
import { BASE, deck, level, trackBody, twoEnded, type Item, type Module, type P } from './generators'
import { extrude, flat, union, type Solid, type Vec2 } from './kernel'
import { ART, block, drawn, NOMINAL_GAP, slab, strokesOf, type Shape } from './roadhouse'
import { Path } from './sweep'

const OPENING = 33
const STRAIGHT = 26
const LEG = 52
const FOOT = 6
const BACK = 8
const FRONT = 11
const PLATE = 8
const TONGUE = 7

/** One drawn shape, scaled; `sym` gives its right half only, `pair` also draws its mirror image. */
function outlines([kind, ...v]: Shape, k: number): Vec2[][] {
  if (kind === 'text') {
    const [word, y, unit] = v as [string, number, number]
    return strokesOf(word, unit).map((line) => line.map(([a, b]): Vec2 => [a * k, (b + y) * k]))
  }
  if (kind === 'sym') {
    const right = v as number[][]
    const left = [...right].reverse().filter((q) => q[0]).map(([x, ...q]) => [-x, ...q]) // prettier-ignore
    return outlines(['curve', ...right, ...left], k)
  }
  if (kind === 'pair') {
    const one = outlines(v[0] as unknown as Shape, k)
    return [...one, ...one.map((o) => o.map(([x, y]): Vec2 => [-x, y]))]
  }
  return [drawn([kind, ...v]).map(([x, y]): Vec2 => [x * k, y * k])]
}

/** The face lying on its back, one body per colour. */
function face(style: string, k: number): [string, Solid][] {
  const art = ART.gates[style]
  const shapes = (all: Shape[]) => flat(all.flatMap((s) => outlines(s, k)))
  const opening = shapes([art.opening])
  return art.layers.map(({ color, low, high, round: r = 0, inside, add, cut }) => {
    let shape = shapes(add)
    if (cut) shape = shape.subtract(shapes(cut))
    if (!inside) shape = shape.subtract(opening)
    const steps = r ? [0, 1, 2, 3, 4].map((j) => [r * (1 - Math.cos((j * Math.PI) / 8)), high - r + r * Math.sin((j * Math.PI) / 8)]) : [[0, high]]
    const solids: Solid[] = []
    for (const [inset, top] of steps) {
      const level = inset ? shape.offset(-inset, 'Round', 2, 24) : shape
      if (!level.isEmpty()) solids.push(extrude(level, top - low).translate([0, 0, low]))
    }
    return [color, union(solids)]
  })
}

export function gate(p: P): Module {
  const style = String((p as unknown as Params).gate)
  const wide = p.width / 2 + p.wall_thickness
  const k = (wide + 0.6) / OPENING
  if (p.wall_height > FOOT + STRAIGHT * k) throw new ApiError(`Side walls can be up to ${Math.floor(FOOT + STRAIGHT * k)} mm high for this gate.`, 'wall_height')
  const { length } = p
  const mid = length / 2
  const path = new Path([[length, 0]], level(deck(p)))
  const plain = trackBody(path, p)
  const z = deck(p) + FOOT
  const y0 = 36.5 * k
  const y1 = 48.5 * k

  const base = (gap: number) => {
    const feet: Solid[] = []
    const slots: Solid[] = []
    for (const side of [1, -1]) {
      const middle = (side * (wide - 0.5 + (LEG + 3) * k)) / 2
      feet.push(slab((BACK + FRONT) / 2, ((LEG + 3) * k - wide + 0.5) / 2, 3, 0, z).translate([mid + (FRONT - BACK) / 2, middle, 0]))
      const [a, b] = side > 0 ? [y0 - gap, y1 + gap] : [-y1 - gap, -y0 + gap]
      slots.push(block(mid + BACK - PLATE - gap, a, z - TONGUE - 0.5, mid + BACK + gap, b, z + 1))
    }
    return union([plain(0, length), ...feet]).subtract(union(slots))
  }
  const lying = (): [string, Solid][] => {
    const [[color, first], ...rest] = face(style, k)
    return [[color, union([first, block(y0, -TONGUE, 0, y1, 1, PLATE), block(-y1, -TONGUE, 0, -y0, 1, PLATE)])], ...rest]
  }
  const stand = (m: Solid) => m.rotate([90, 0, -90]).translate([mid + BACK, 0, z])
  const parts = (gap: number): Item[] => {
    const down = union(lying().map(([, s]) => s))
    return [{ note: ' base', role: '', solid: base(gap) }, { note: ' face', role: 'face', solid: stand(down), flat: down }] // prettier-ignore
  }
  const preview = (): [string, Solid][] => [['road', base(NOMINAL_GAP)], ...lying().map(([tone, s]): [string, Solid] => [tone, stand(s)])]
  const clear = z - BASE + ART.gates[style].clear * k
  return twoEnded(path, p, {
    body: () => union(parts(NOMINAL_GAP).map((i) => i.solid)),
    split: 'nowhere',
    parts,
    preview,
    oneBase: true,
    zones: [[0, mid - 15, 0], [mid + 15, length, 0]], // prettier-ignore
    info: { tunnel_side: Math.min(clear, FOOT + STRAIGHT * k), tunnel_height: clear },
  })
}
