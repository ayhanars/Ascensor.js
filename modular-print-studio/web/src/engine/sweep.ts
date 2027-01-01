// Track paths, and solids swept along them. Port of backend/studio/sweep.py.

import { fromMesh, K, type Solid, type Vec2 } from './kernel'

export const CHORD_TOLERANCE = 0.04
const PROFILE_STEP = 3

export interface Frame {
  x: number
  y: number
  heading: number
  z: number
  bank: number
}
export type Section = (f: Frame) => Vec2[]

export class Path {
  readonly length: number
  constructor(
    readonly segments: [length: number, curvature: number][],
    readonly z: (s: number) => number,
    readonly bank: (s: number) => number = () => 0,
    readonly flat = true,
  ) {
    this.length = segments.reduce((sum, [l]) => sum + l, 0)
  }

  frame(s: number): Frame {
    let x = 0
    let y = 0
    let h = 0
    let left = s
    for (const [i, [length, k]] of this.segments.entries()) {
      const step = Math.min(left, length)
      if (step < 0 || Math.abs(k) < 1e-12) {
        x += step * Math.cos(h)
        y += step * Math.sin(h)
      } else {
        x += (Math.sin(h + k * step) - Math.sin(h)) / k
        y -= (Math.cos(h + k * step) - Math.cos(h)) / k
        h += k * step
      }
      left -= step
      if (step < 0 || left <= 1e-9) break
      if (i === this.segments.length - 1) {
        x += left * Math.cos(h)
        y += left * Math.sin(h)
      }
    }
    const on = Math.min(Math.max(s, 0), this.length)
    return { x, y, heading: h, z: this.z(on), bank: this.bank(on) }
  }

  stations(s0: number, s1: number, halfWidth: number): number[] {
    const points = [s0, s1]
    let start = 0
    for (const [length, k] of this.segments) {
      const end = start + length
      const a = Math.max(s0, start)
      const b = Math.min(s1, end)
      if (b > a) {
        points.push(a, b)
        let step = b - a
        if (Math.abs(k) > 1e-12) step = (2 * Math.acos(1 - CHORD_TOLERANCE / (1 / Math.abs(k) + halfWidth))) / Math.abs(k)
        if (!this.flat) step = Math.min(step, PROFILE_STEP)
        const n = Math.ceil((b - a) / step - 1e-9)
        for (let i = 1; i < n; i++) points.push(a + ((b - a) * i) / n)
      }
      start = end
    }
    points.sort((a, b) => a - b)
    const kept = [points[0]]
    for (const p of points) if (p - kept.at(-1)! > 1e-6) kept.push(p)
    return kept
  }
}

export function sweep(path: Path, section: Section, s0: number, s1: number, halfWidth: number): Solid {
  const stations = path.stations(s0, s1, halfWidth)
  const n = stations.length
  const m = section(path.frame(s0)).length
  const verts = new Float64Array(n * m * 3)
  stations.forEach((s, r) => {
    const f = path.frame(s)
    const sin = Math.sin(f.heading)
    const cos = Math.cos(f.heading)
    section(f).forEach(([u, z], c) => verts.set([f.x - u * sin, f.y + u * cos, z], (r * m + c) * 3))
  })
  const tris: number[] = []
  for (let i = 0; i < (n - 1) * m; i++) {
    const next = i - (i % m) + (((i % m) + 1) % m)
    tris.push(i, next, i + m, next, next + m, i + m)
  }
  for (const [a, b, c] of K.triangulate([section(path.frame(s0))])) tris.push(c, b, a)
  const last = (n - 1) * m
  for (const [a, b, c] of K.triangulate([section(path.frame(s1))])) tris.push(a + last, b + last, c + last)
  return fromMesh(verts, tris)
}
