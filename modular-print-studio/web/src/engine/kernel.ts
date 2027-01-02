// Loads the Manifold geometry kernel and frees its objects for us.
// Port of the server's use of the same kernel version.

import init, { type CrossSection, type Manifold, type ManifoldToplevel } from 'manifold-3d'

export type Solid = Manifold
export type Vec2 = [number, number]
export let K: ManifoldToplevel

type Handle = { delete(): void; isDeleted(): boolean }
const arena = new Set<Handle>()
let depth = 0

export function own<T>(value: T): T {
  for (const v of Array.isArray(value) ? value : [value]) if (v instanceof K.Manifold || v instanceof K.CrossSection) arena.add(v as unknown as Handle)
  return value
}

/** Objects made inside `job` are freed when the outermost scope ends. */
export function scoped<T>(job: () => T): T {
  depth++
  try {
    return job()
  } finally {
    if (--depth === 0) {
      for (const h of arena) if (!h.isDeleted()) h.delete()
      arena.clear()
    }
  }
}

/** Keep an object alive past its scope (for caches). */
export function keep<T extends Manifold>(m: T): T {
  arena.delete(m as unknown as Handle)
  return m
}

export async function loadKernel(options?: { locateFile: () => string }): Promise<void> {
  if (K) return
  const kernel = await init(options)
  kernel.setup()
  K = kernel
  // Every operation returns a new object that JavaScript can't collect.
  const methods = ['translate', 'rotate', 'add', 'subtract', 'intersect', 'project', 'hull', 'simplify', 'decompose', 'trimByPlane', 'offset', 'slice', 'scale', 'mirror'] as const
  for (const Class of [K.Manifold, K.CrossSection]) {
    const proto = Class.prototype as unknown as Record<string, (...a: unknown[]) => unknown>
    for (const name of methods) {
      const original = proto[name]
      if (original) proto[name] = function (this: unknown, ...args: unknown[]) { return own(original.apply(this, args)) } // prettier-ignore
    }
  }
}

export const cube = (x: number, y: number, z: number): Solid => own(K.Manifold.cube([x, y, z]))
export const cylinder = (h: number, r: number, segments: number, top = r): Solid => own(K.Manifold.cylinder(h, r, top, segments))
export const union = (all: Solid[]): Solid => own(K.Manifold.union(all))
export const hull = (points: [number, number, number][]): Solid => own(K.Manifold.hull(points))
export const hullOf = (solids: Solid[]): Solid => own(K.Manifold.hull(solids))
export const outline = (points: Vec2[]): CrossSection => own(new K.CrossSection([points]))
/** Overlapping outlines as one shape, whichever way around each is drawn. */
export function flat(outlines: Vec2[][]): CrossSection {
  const area = (p: Vec2[]) => p.reduce((sum, a, i) => sum + a[0] * p[(i + 1) % p.length][1] - p[(i + 1) % p.length][0] * a[1], 0)
  return own(new K.CrossSection(outlines.map((p) => (area(p) > 0 ? p : [...p].reverse()))))
}
export const extrude = (shape: CrossSection, height: number, divisions = 0, twist = 0): Solid => own(K.Manifold.extrude(shape, height, divisions, twist))
/** Outlines that run counter-clockwise, and holes that run clockwise. */
export const outlines = (lines: Vec2[][]): CrossSection => own(new K.CrossSection(lines))
export const revolve = (shape: CrossSection, segments: number): Solid => own(K.Manifold.revolve(shape, segments))
export const sphere = (r: number, segments: number): Solid => own(K.Manifold.sphere(r, segments))
export function fromMesh(verts: Float64Array, tris: number[]): Solid {
  const solid = own(new K.Manifold(new K.Mesh({ numProp: 3, vertProperties: new Float32Array(verts), triVerts: new Uint32Array(tris) })))
  if (solid.status() !== 'NoError' || solid.volume() <= 0) throw new Error(`Sweep produced an invalid solid: ${solid.status()}`)
  return solid
}

export type Box = [number, number, number, number, number, number]
export function box(m: Solid): Box {
  const { min, max } = m.boundingBox()
  return [...(min as [number, number, number]), ...(max as [number, number, number])]
}
