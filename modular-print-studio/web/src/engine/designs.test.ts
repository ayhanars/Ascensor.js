import { unzipSync } from 'fflate'
import { expect, test } from 'vitest'
import { compile, summarise } from './design'
import { fitTest, packageDesign } from './export'
import { scoped } from './kernel'
import { reference, startEngine } from './parity'

startEngine()

test('whole designs get the same verdict, parts and estimates', () => {
  for (const { design, summary } of reference.designs) {
    const got = scoped(() => summarise(compile(design)))
    expect(got.ok).toBe(summary.ok)
    expect(got.issues).toEqual(summary.issues)
    expect(got.open_ends).toBe(summary.open_ends)
    expect(got.capacity).toBe(summary.capacity)
    expect(got.keys.length).toBe(summary.keys.length)
    expect(got.hooks.length).toBe(summary.hooks.length)
    got.hooks.forEach((h, i) => h.forEach((v, n) => expect(Math.abs(v - summary.hooks[i][n]) % 360, `hook ${i} ${n}`).toBeLessThan(0.03)))
    got.keys.forEach((k, i) => k.forEach((v, n) => expect(Math.abs(v - summary.keys[i][n])).toBeLessThan(0.03)))
    expect(got.parts.map((p) => [p.name, p.label, p.count])).toEqual(summary.parts.map((p) => [p.name, p.label, p.count]))
    got.parts.forEach((p, i) => p.size.forEach((v, k) => expect(v).toBeCloseTo(summary.parts[i].size[k], 0)))
    expect(Math.abs(got.estimate.grams - summary.estimate.grams)).toBeLessThanOrEqual(1)
  }
})

test('the download holds every file, and a bad design has none', () => {
  const [good, , bad] = reference.designs
  expect(Object.keys(unzipSync(packageDesign('Yarış Pisti', good.design)))).toEqual([
    'Yarış-Pisti/STL/track_01_finish_line.stl', 'Yarış-Pisti/STL/track_02_sharp_curve_x4.stl', 'Yarış-Pisti/STL/track_03_straight_track.stl',
    'Yarış-Pisti/3MF/project.3mf', 'Yarış-Pisti/Documentation/assembly-guide.html', 'Yarış-Pisti/project-config.json',
  ]) // prettier-ignore
  expect(() => packageDesign('x', bad.design)).toThrow(bad.summary.issues[0].message)
  expect(Object.keys(unzipSync(fitTest()))).toHaveLength(3)
})
