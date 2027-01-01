import { expect, test } from 'vitest'
import { build, compile, TEMPLATES } from './engine/design'
import { scoped } from './engine/kernel'
import { startEngine } from './engine/parity'
import { emptyDesign } from './store'
import { isShop, looks, paint, surprise } from './variants'

startEngine()
const shops = TEMPLATES.filter(isShop)

test('random looks always build, print and fit the cars', () => {
  let seed = 7
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const printers = [['bambu-lab-a1-mini', [170, 170, 180]], ['creality-ender-3', [210, 210, 250]]] as const
  for (const t of shops) for (const [profile_id, bed] of printers) {
    let now = Object.fromEntries(Object.entries(t.parameters).map(([k, s]) => [k, s.default]))
    expect(looks(t)).toBe(1440)
    for (let i = 0; i < 12; i++) {
      now = surprise(t, now, { car: { length: 75, height: 25 }, bed: [...bed] }, random)
      const design = { ...emptyDesign(), printer: { ...emptyDesign().printer, profile_id }, modules: [{ id: 'a', template_id: t.model_id, template_version: '1.0', params: now, pose: { x: 0, y: 0, z: 0, rotation: 0 }, printed: false }] }
      const r = scoped(() => { const c = compile(design); return { ok: c.ok, issues: c.issues } }) // prettier-ignore
      expect(r, JSON.stringify(now)).toEqual({ ok: true, issues: [] })
    }
  }
})

test('every part on screen has a colour in every palette', () => {
  const t = shops[0]
  for (const colors of (t.parameters.colors as { options: string[] }).options) {
    const params = { outside: 'trees', colors }
    const { module } = build({ template_id: t.model_id, template_version: '1.0', params })
    const tones = scoped(() => [...module.preview!().map(([n]): [string, number] => [n, 1]), ['pumps', 1] as [string, number]])
    const used: string[] = []
    paint(tones, params, (hex) => (used.push(hex), [0, 0, 0]))
    expect(used).toHaveLength(tones.length)
    expect(used).not.toContain('#9aa5b1')
  }
})
