import { expect, test } from 'vitest'
import { build, compile, TEMPLATES } from './engine/design'
import { scoped } from './engine/kernel'
import { startEngine } from './engine/parity'
import { emptyDesign } from './store'
import { isGiant, isRoadhouse, looks, paint, surprise, surpriseGiant } from './variants'

startEngine()
const houses = TEMPLATES.filter(isRoadhouse)
const piece = (template_id: string, params: Record<string, string | number>) => ({ id: 'a', template_id, template_version: '1.0', params, pose: { x: 0, y: 0, z: 0, rotation: 0 }, printed: false })

let seed = 7
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647

// One test per building, as each look takes a while to build.
test.each(houses.map((t) => [t.name, t] as const))('random looks of the %s always build, print and fit the cars', (_, t) => {
  const printers = [['bambu-lab-a1-mini', [170, 170, 180]], ['creality-ender-3', [210, 210, 250]]] as const
  const seen = new Set<string>()
  for (const [profile_id, bed] of printers) {
    let now = Object.fromEntries(Object.entries(t.parameters).map(([k, s]) => [k, s.default]))
    expect(looks(t)).toBe(647040)
    for (let i = 0; i < 12; i++) {
      now = { ...now, lanes: 1 + (i % 2) }
      now = surprise(t, now, { car: { width: 32, height: 25 }, bed: [...bed], joined: false }, random)
      seen.add(`${now.building} ${now.lanes} ${now.side_roads}`)
      const design = { ...emptyDesign(), printer: { ...emptyDesign().printer, profile_id }, modules: [piece(t.model_id, now)] }
      const r = scoped(() => { const c = compile(design); return { ok: c.ok, issues: c.issues } }) // prettier-ignore
      expect(r, JSON.stringify(now)).toEqual({ ok: true, issues: [] })
    }
  }
  expect(seen.size).toBeGreaterThan(5)
})

test('a new look keeps joined roads', () => {
  const t = houses[0]
  const now = Object.fromEntries(Object.entries(t.parameters).map(([k, s]) => [k, s.default]))
  for (let i = 0; i < 20; i++) expect(surprise(t, now, { car: { width: 32, height: 25 }, bed: [210, 210, 250], joined: true }, random)).toMatchObject({ lanes: 1, side_roads: 'none' })
})

test('every part on screen has a colour in every palette', () => {
  const options = (houses[0].parameters.colors as { options: string[] }).options
  const all = [
    ...options.flatMap((colors) => ['hall', 'canopy'].map((building) => ['TR30', { colors, building }] as const)),
    ['PT03', { turns: 1 }] as const,
  ]
  for (const [id, params] of all) {
    const tones = scoped(() => build({ template_id: id, template_version: '1.0', params }).module.preview!().map(([n]): [string, number] => [n, 1]))
    const used: string[] = []
    paint(tones, params as never, (hex) => (used.push(hex), [0, 0, 0]))
    expect(used).toHaveLength(tones.length)
    expect(used).not.toContain('#9aa5b1')
  }
})

test('the road tower fits the smallest printer', () => {
  const design = { ...emptyDesign(), printer: { ...emptyDesign().printer, profile_id: 'bambu-lab-a1-mini' }, modules: [piece('PT03', { turns: 2 })] }
  const r = scoped(() => { const c = compile(design); return { ok: c.ok, issues: c.issues, capacity: c.capacity } }) // prettier-ignore
  expect(r).toEqual({ ok: true, issues: [], capacity: 8 })
})

test('giant buildings change shape and colours, but keep the road around them', () => {
  for (const t of TEMPLATES.filter(isGiant)) {
    let now = Object.fromEntries(Object.entries(t.parameters).map(([k, s]) => [k, s.default])) as Record<string, string | number>
    const ends = (params: typeof now) => JSON.stringify(scoped(() => build(piece(t.model_id, params)).module.ports))
    const before = ends({ ...now, lanes: 2, shape: 'burger' })
    now = { ...now, lanes: 2, shape: 'burger' }
    for (let i = 0; i < 4; i++) {
      const next = surpriseGiant(t, now, true, random) as typeof now
      expect([next.shape, next.colors]).not.toContain(now.shape)
      expect(next.colors).not.toBe(now.colors)
      expect(ends(next)).toBe(before)
      now = next
    }
    const fixed = { ...now, shape: 'lights', lanes: 2 }
    expect(surpriseGiant(t, fixed, true, random).shape).toBe('lights')
  }
})
