// Modular Connection Standard. See backend/studio/mcs.py, which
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
/** MCS-3 has hooks and slots in the pieces themselves; the older ones use loose keys. */
export const builtIn = (standard: Design['mcs_version'] = 'MCS-3') => standard === 'MCS-3'
/** Distance of each key from the centre line. MCS-1 used a quarter of the width. */
export const keyOffset = (width: number, standard: Design['mcs_version'] = 'MCS-3') => (standard === 'MCS-1' ? width / 4 : 10)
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

/** Cutter for a single pocket whose key crosses the face at (x, y). */
export const pocket = (x: number, y: number, headingDeg: number, clearance: number): Solid =>
  extrude(shape(clearance), MCS.pocketDepth + 1).rotate([0, 0, headingDeg]).translate([x, y, -1])

export function pockets(x: number, y: number, headingDeg: number, width: number, clearance: number, standard?: Design['mcs_version']): Solid {
  const offset = keyOffset(width, standard)
  const cutter = pocket(0, 0, 0, clearance)
  return union([-offset, offset].map((o) => cutter.translate([0, o, 0]))).rotate([0, 0, headingDeg]).translate([x, y, 0])
}

/** The hook of an end face at (x, y) whose outside is towards the heading. */
export const hook = (x: number, y: number, headingDeg: number, z0: number, z1: number): Solid =>
  extrude(shape(0), z1 - z0).trimByPlane([1, 0, 0], -1).translate([0, 10, z0]).rotate([0, 0, headingDeg]).translate([x, y, 0])

/** Cutter for the slot of the same face, open at the top and the bottom. */
export const slot = (x: number, y: number, headingDeg: number, clearance: number, top: number): Solid =>
  extrude(shape(clearance), top + 50).translate([0, -10, -50]).rotate([0, 0, headingDeg]).translate([x, y, 0])
