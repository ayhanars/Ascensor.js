// Modular Connection Standard, version 1. See backend/studio/mcs.py, which
// explains the design. Released versions must never change.

import { ApiError } from '../errors'
import type { Design } from '../types'
import { extrude, outline, union, type Solid } from './kernel'

export const MCS = {
  baseThickness: 4,
  pocketDepth: 2.2,
  keyHeight: 1.9,
  neckHalfWidth: 4,
  headHalfWidth: 7.5,
  neckHalfLength: 5,
  keyHalfLength: 10,
}
export const FIT_PRESETS: Record<string, number> = { tight: 0.1, standard: 0.18, loose: 0.28 }

export function clearanceFor({ preset, custom }: Design['fit']): number {
  if (preset !== 'custom') return FIT_PRESETS[preset]
  if (custom === null || !(custom >= 0 && custom <= 0.6)) throw new ApiError('Custom fit must be between 0.0 and 0.6 mm.', 'fit')
  return custom
}

function shape(grow: number) {
  const nw = MCS.neckHalfWidth + grow
  const hw = MCS.headHalfWidth + grow
  const nl = MCS.neckHalfLength - grow
  const kl = MCS.keyHalfLength + grow
  return outline([[-kl, -hw], [-nl, -hw], [-nl, -nw], [nl, -nw], [nl, -hw], [kl, -hw], [kl, hw], [nl, hw], [nl, nw], [-nl, nw], [-nl, hw], [-kl, hw]]) // prettier-ignore
}

export const key = (): Solid => extrude(shape(0), MCS.keyHeight)

export function pockets(x: number, y: number, headingDeg: number, width: number, clearance: number): Solid {
  const cutter = extrude(shape(clearance), MCS.pocketDepth + 1).translate([0, 0, -1])
  return union([-width / 4, width / 4].map((o) => cutter.translate([0, o, 0]))).rotate([0, 0, headingDeg]).translate([x, y, 0])
}
