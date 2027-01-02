// Checked STL / 3MF files, the assembly guide and the ZIP. Port of
// backend/studio/export.py; the guide here is a web page instead of a PDF.

import { strToU8, zipSync } from 'fflate'
import { ApiError } from '../errors'
import type { Design } from '../types'
import { categoryOf, compile, generatorOf, type Compiled, type Part } from './design'
import { cube, cylinder, scoped, union, type Solid } from './kernel'
import { builtIn, FIT_PRESETS, hook, MCS, slot } from './mcs'

interface Mesh {
  verts: Float32Array
  tris: Uint32Array
}
function meshOf(solid: Solid): Mesh {
  const m = solid.simplify(0.002).getMesh()
  const verts = new Float32Array(m.numVert * 3)
  for (let i = 0; i < m.numVert; i++) for (let k = 0; k < 3; k++) verts[i * 3 + k] = m.vertProperties[i * m.numProp + k]
  return { verts, tris: m.triVerts }
}

function stl({ verts, tris }: Mesh): Uint8Array<ArrayBuffer> {
  const n = tris.length / 3
  const out = new DataView(new ArrayBuffer(84 + n * 50))
  new Uint8Array(out.buffer).set(strToU8('Modular Print Studio'))
  out.setUint32(80, n, true)
  for (let t = 0; t < n; t++) {
    const p = [0, 1, 2].map((c) => [0, 1, 2].map((k) => verts[tris[t * 3 + c] * 3 + k]))
    const u = [0, 1, 2].map((k) => p[1][k] - p[0][k])
    const v = [0, 1, 2].map((k) => p[2][k] - p[0][k])
    const nrm = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
    const len = Math.hypot(...nrm) || 1
    ;[...nrm.map((x) => x / len), ...p.flat()].forEach((x, i) => out.setFloat32(84 + t * 50 + i * 4, x, true))
  }
  return new Uint8Array(out.buffer)
}

/** Re-read the finished file and confirm it is a sound, closed solid. */
export function checkStl(data: Uint8Array, part: Pick<Part, 'label' | 'solid' | 'size'>): void {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const n = view.getUint32(80, true)
  const ids = new Map<string, number>()
  const edges = new Set<string>()
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  let volume = 0
  let repeated = false
  for (let t = 0; t < n; t++) {
    const p = [0, 1, 2].map((c) => [0, 1, 2].map((k) => view.getFloat32(84 + t * 50 + 12 + c * 12 + k * 4, true)))
    const [a, b, c] = p
    volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6
    const id = p.map((q) => {
      q.forEach((x, k) => {
        lo[k] = Math.min(lo[k], x)
        hi[k] = Math.max(hi[k], x)
      })
      const name = q.join()
      if (!ids.has(name)) ids.set(name, ids.size)
      return ids.get(name)!
    })
    for (let k = 0; k < 3; k++) {
      const edge = `${id[k]}>${id[(k + 1) % 3]}`
      if (edges.has(edge) || id[k] === id[(k + 1) % 3]) repeated = true
      edges.add(edge)
    }
  }
  const expected = part.solid.volume()
  const problems: string[] = []
  // Closed and consistently facing: each edge is used once in each direction.
  if (repeated || [...edges].some((e) => !edges.has(e.split('>').reverse().join('>')))) problems.push('the surface is not closed')
  if (Math.abs(volume - expected) > Math.max(0.001 * expected, 0.5)) problems.push('the volume is wrong')
  if (part.size.some((s, k) => Math.abs(hi[k] - lo[k] - s) > 0.02)) problems.push('the size is wrong')
  if (problems.length) throw new ApiError(`${part.label} failed its quality check: ${problems.join(', ')}.`)
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

function threemf(title: string, parts: { part: Part; mesh: Mesh }[]): Uint8Array {
  const objects: string[] = []
  const items: string[] = []
  let x = 0
  let y = 0
  let row = 0
  parts.forEach(({ part, mesh }, i) => {
    let v = ''
    let t = ''
    for (let k = 0; k < mesh.verts.length; k += 3) v += `<vertex x="${mesh.verts[k].toFixed(5)}" y="${mesh.verts[k + 1].toFixed(5)}" z="${mesh.verts[k + 2].toFixed(5)}"/>`
    for (let k = 0; k < mesh.tris.length; k += 3) t += `<triangle v1="${mesh.tris[k]}" v2="${mesh.tris[k + 1]}" v3="${mesh.tris[k + 2]}"/>`
    objects.push(`<object id="${i + 1}" type="model" name="${esc(part.name)}"><mesh><vertices>${v}</vertices><triangles>${t}</triangles></mesh></object>`)
    for (let n = 0; n < part.count; n++) {
      if (x && x + part.size[0] > 1000) {
        x = 0
        y += row + 5
        row = 0
      }
      items.push(`<item objectid="${i + 1}" transform="1 0 0 0 1 0 0 0 1 ${x.toFixed(3)} ${y.toFixed(3)} 0"/>`)
      x += part.size[0] + 5
      row = Math.max(row, part.size[1])
    }
  })
  const head = '<?xml version="1.0" encoding="UTF-8"?>\n'
  return zipSync({
    '[Content_Types].xml': strToU8(`${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`),
    '_rels/.rels': strToU8(`${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`),
    '3D/3dmodel.model': strToU8(`${head}<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><metadata name="Title">${esc(title)}</metadata><metadata name="Application">Modular Print Studio</metadata><resources>${objects.join('')}</resources><build>${items.join('')}</build></model>`),
  })
}

const COLORS = ['#ffd9a8', '#b9e3ff', '#c9f0c4', '#f6c6d8', '#dccbff', '#fff0a3', '#bdeee6', '#e3dccf']

const howTo = (title: string, steps: string[]) => `<h3>${title}</h3><ol>${steps.map((s) => `<li>${s}`).join('')}</ol>`
const HOOK_STEPS = [
  'Put the first piece on a flat surface.',
  'Hold the next piece just above it, so that each hook is over the slot opposite.',
  'Press it straight down until both roads are level. Nothing else is needed, and no glue.',
  'To take a piece out, lift it straight up.',
]
const TRACK_STEPS = [
  'Turn two neighbouring pieces upside down and push their ends together.',
  'Press one key into each of the two I-shaped pockets that cross the joint.',
  'Turn the joined pieces back over. Continue with the next piece.',
]
const ADJUSTABLE_STEP = 'Adjustable straights: slide the two halves together first, then set the length to fit.'
const GATE_STEP = 'Big gates: join the base to the road first, then lower the two tongues of the face into its feet.'
const GRID_STEPS = [
  'Lay the parts face down, next to each other as in the front view, mirrored left to right.',
  'Press one key into every I-shaped pocket that crosses from one part to the next.',
  'Stand it up. Wall models: hold it level and mark the wall through the screw holes.',
  'Fix every part with its own 4 mm countersunk screws and plugs that suit your wall.',
]
const TOWER_STEPS = [
  'Put the first level on a flat, steady surface, pegs up.',
  'Lower the next level onto the pegs until its posts touch. No glue is needed.',
  'Continue level by level. The roof goes on last.',
]

const BUILDING_STEPS = [
  'Join the base to the road like any other piece.',
  'Halls: set the walls into the groove on the islands, then drop the roof into the top of the walls.',
  'Canopies: lower the canopy onto the pegs of the posts.',
  'Push the tongue of the big figure, if there is one, into the slot on top.',
  'Nothing needs glue, so you can lift the roof off to reach the cars.',
]
const GIANT_STEPS = [
  'Join the base to the road like any other piece.',
  'Burger: bottom bun, lettuce, patty, cheese, top bun. The pegs show where each one goes.',
  'Engine: push the rims into the tires and lower both into the base. Then the engine, the exhausts, the cylinders and what goes on top.',
  'Hydrant: arches first, then lower the body over them. Add the ring, the dome and the nut, and push the caps on at the sides.',
  'Wave: put the brushes on their pins and lower the wave over them. Press the stripes into both ends and slide the foam onto its rails.',
  'Pumps: slide each front in from above, lower the canopy over the pegs, push the edges on and put the globes on top.',
  'Traffic lights: posts first, then the signs between them. Press the lights into the faces from behind, drop the faces in and close with the hats.',
  'Names are two equal signs, back to back in one slot. For white letters, change the filament where the letters begin.',
  'Nothing needs glue, so everything comes apart again.',
]
const ROAD_TOWER_STEPS = [
  'Put the entrance deck down. Its closed end is on the left when you look in through the gate.',
  'Work in the direction cars drive: two turns, a deck, two turns, a deck. Each has a hook for the next.',
  'The first time around, put the legs under the parts that start off the ground: shortest legs first.',
  'From then on every part stands on the pegs of the same part below it.',
  'The top deck, with the second gate, goes on last. Connect a raised road to it.',
]

const HOOK_DRAWING = (() => {
  const left = [[0, 0], [60, 0], [60, 15.5], [55, 15.5], [55, 12], [50, 12], [50, 27], [55, 27], [55, 23.5], [60, 23.5], [60, 36], [65, 36], [65, 32.5], [70, 32.5], [70, 47.5], [65, 47.5], [65, 44], [60, 44], [60, 60], [0, 60]] // prettier-ignore
  const draw = (points: number[][], fill: string) => `<path fill="${fill}" d="M${points.map((p) => p.join(' ')).join('L')}Z"/>`
  const up = left.map(([x, y]) => [x, 60 - y])
  return `<svg viewBox="-1 -1 148 62" style="max-width:420px">${draw(up, '#ffd9a8')}${draw(up.map(([x, y]) => [146 - x, 60 - y]), '#b9e3ff')}</svg>`
})()

function guide(name: string, r: Compiled, design: Design): string {
  const made = new Set(design.modules.map(generatorOf))
  const uses = (id: string) => design.modules.some((m) => m.template_id === id)
  const first = [...(uses('TR23') ? [ADJUSTABLE_STEP] : []), ...(uses('TR24') ? [GATE_STEP] : [])]
  const garage = design.modules.some((m) => categoryOf(m) === 'garage')
  const hooked = builtIn(design.mcs_version)
  const keyed = garage || (r.joints.length > 0 && !hooked)
  const rows = r.parts
    .map((p, i) => {
      const isKey = p.name === 'connector_key'
      return `<tr><td><b style="background:${isKey ? '#fff' : COLORS[i % COLORS.length]}">${isKey ? 'K' : i + 1}</b></td><td>${esc(p.label)}</td><td>${p.count}</td><td>${p.size.map((v) => v.toFixed(0)).join(' × ')}</td></tr>`
    })
    .join('')
  const color = (part: number) => (part < 0 ? '#fff' : COLORS[part % COLORS.length])
  const number = (part: number) => (part < 0 ? 'printed' : part + 1)
  const n = (v: number) => v.toFixed(1)
  /** A drawing with Y up. `unit` is one hundredth of its longer side. */
  const drawing = ([x0, y0, x1, y1]: number[], body: (unit: number) => string) => {
    const unit = Math.max(x1 - x0, y1 - y0) / 100
    return `<svg style="font-size:${n(unit * 3)}px" viewBox="${n(x0 - 2 * unit)} ${n(-y1 - 2 * unit)} ${n(x1 - x0 + 4 * unit)} ${n(y1 - y0 + 4 * unit)}">${body(unit)}</svg>`
  }
  const label = (x: number, y: number, part: number) => `<text x="${n(x)}" y="${n(-y)}">${number(part)}</text>`
  const dot = (x: number, y: number, unit: number) => `<circle cx="${n(x)}" cy="${n(-y)}" r="${n(unit)}"/>`

  // Parts on top would hide what is under them. Low pieces first, so a bridge is drawn over what passes under it.
  const shapes = r.placed
    .filter((p) => !p.front && !/_(cover|building|roof|leg|topper|bottom_bun|lettuce|patty|cheese|top_bun|sign|tire|rim|engine|cylinders|blower|intake|exhaust|arch|hydrant|cap|flange|dome|nut|brush|wave|long_stripe|short_stripe|crest_foam|back_foam|pump|front|canopy|left_edge|right_edge|globe|post|face|green_light|yellow_light|red_light|hat)$/.test(r.parts[p.part]?.name ?? ''))
    .map((p) => ({ part: p.part, polys: p.solid.project().toPolygons(), top: p.solid.boundingBox().max[2] }))
    .sort((a, b) => a.top - b.top)
  const pts = shapes.flatMap((s) => s.polys.flat())
  const xs = pts.map((p) => p[0])
  const ys = pts.map((p) => p[1])
  const plan = shapes.length
    ? drawing([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], (unit) =>
        [
          ...shapes.map((s) => `<path fill="${color(s.part)}" d="${s.polys.map((q) => `M${q.map(([x, y]) => `${n(x)} ${n(-y)}`).join('L')}Z`).join('')}"/>`),
          ...r.joints.map(([x, y]) => dot(x, y, unit)),
          ...shapes.map((s) => {
            const q = s.polys.reduce((a, b) => (b.length > a.length ? b : a))
            const at = (k: 0 | 1) => q.reduce((sum, p) => sum + p[k], 0) / q.length
            return label(at(0), at(1), s.part)
          }),
        ].join(''),
      )
    : ''
  const fronts = r.placed.flatMap((p) => (p.front ? [{ part: p.part, at: p.front }] : []))
  const walls = [...new Set(fronts.map((f) => f.at[0]))].map((wall) => {
    const here = fronts.filter((f) => f.at[0] === wall)
    const span = [1, 2, 3, 4].map((k) => (k < 3 ? Math.min : Math.max)(...here.map((f) => f.at[k] as number)))
    return drawing(span, (unit) =>
      [
        ...here.map(({ part, at: [, x0, z0, x1, z1] }) => `<path fill="${color(part)}" d="M${n(x0)} ${n(-z0)}H${n(x1)}V${n(-z1)}H${n(x0)}Z"/>${label((x0 + x1) / 2, (z0 + z1) / 2, part)}`),
        ...r.gridJoints.filter((j) => j[0] === wall).map(([, x, z]) => dot(x, z, unit)),
      ].join(''),
    )
  })
  const I = (y: number, fill: string) => `<path transform="translate(60 ${y})" fill="${fill}" d="M-10-7.5H-5V-4H5V-7.5H10V7.5H5V4H-5V7.5H-10Z"/>`
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(name)} - assembly guide</title>
<style>body{font:16px/1.5 system-ui,sans-serif;color:#1c2430;background:#fff;max-width:800px;margin:32px auto;padding:0 16px}td,th{text-align:left;padding:6px 16px 6px 0}td b{display:inline-block;min-width:26px;text-align:center;border:1px solid #c9d0d9;border-radius:5px}svg{width:100%;max-height:90vh}path{stroke:#1c2430;vector-effect:non-scaling-stroke}circle{fill:#ff6b2c}text{text-anchor:middle;dominant-baseline:middle;font-weight:700}section{break-inside:avoid}</style>
<h1>${esc(name)}</h1><section><h2>Parts to print</h2><p>Print every part flat, exactly as it loads.</p><table><tr><th>No.<th>Part<th>Copies<th>Size (mm)</tr>${rows}</table></section>
${r.joints.length && hooked ? `<section><h2>How track pieces join</h2><p>Every end has one hook and one slot, so any end fits any other.</p>${howTo('Track', [...first, ...HOOK_STEPS])}${HOOK_DRAWING}<p>Seen from above, just before the right piece goes down.</p></section>` : ''}
${made.has('road_tower') ? `<section><h2>How the road tower goes together</h2><p>Everything lifts off again.</p>${howTo('Road tower', ROAD_TOWER_STEPS)}</section>` : ''}
${made.has('parking_tower') ? `<section><h2>How towers stack</h2><p>Levels lift off again, so you can add more later.</p>${howTo('Towers', TOWER_STEPS)}</section>` : ''}
${made.has('roadhouse') ? `<section><h2>How buildings go together</h2><p>Cars drive in at one end and out at the other.</p>${howTo('Buildings', BUILDING_STEPS)}</section>` : ''}
${made.has('giant') ? `<section><h2>How giant buildings go together</h2><p>Cars drive in at one end and out at the other.</p>${howTo('Giant buildings', GIANT_STEPS)}</section>` : ''}
${keyed ? `<section><h2>How the keys go in</h2><p>The same connector key is used everywhere.</p>${r.joints.length && !hooked ? howTo('Track', [...first, ...TRACK_STEPS]) : ''}${garage ? howTo('Garages', GRID_STEPS) : ''}<svg viewBox="-1 -1 122 68" style="max-width:420px"><rect width="60" height="66" fill="#ffd9a8" stroke="#1c2430" stroke-width=".4"/><rect x="60" width="60" height="66" fill="#b9e3ff" stroke="#1c2430" stroke-width=".4"/>${I(18, '#fff')}${I(48, '#ff6b2c')}<text x="92" y="18" style="font-size:4px;font-weight:400">Empty pocket</text><text x="92" y="48" style="font-size:4px;font-weight:400">Key pressed in</text></svg><p>Seen from below, or from behind for a garage.</p></section>` : ''}
${walls.map((w) => `<section><h2>View from the front</h2><p>Numbers match the parts list. An orange dot marks a key at the back.</p>${w}</section>`).join('')}
${plan ? `<section><h2>Layout from above</h2><p>Numbers match the parts list. An orange dot marks a joint.</p>${plan}</section>` : ''}</html>`
}

export const folderName = (name: string) => name.replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^[-_]+|[-_]+$/g, '').slice(0, 60) || 'track-project'

export function packageDesign(name: string, design: Design): Uint8Array<ArrayBuffer> {
  return scoped(() => {
    const r = compile(design)
    if (!design.modules.length) throw new ApiError('Add at least one piece first.')
    if (!r.ok) throw new ApiError(r.issues.find((i) => i.severity === 'error')?.message ?? 'Everything in this design is already printed.')
    const root = folderName(name)
    const files: Record<string, Uint8Array> = {}
    const meshes = r.parts.map((part) => ({ part, mesh: meshOf(part.solid) }))
    for (const { part, mesh } of meshes) {
      const data = stl(mesh)
      checkStl(data, part)
      files[`${root}/STL/${part.name}${part.count > 1 ? `_x${part.count}` : ''}.stl`] = data
    }
    files[`${root}/3MF/project.3mf`] = threemf(name, meshes)
    files[`${root}/Documentation/assembly-guide.html`] = strToU8(guide(name, r, design))
    files[`${root}/project-config.json`] = strToU8(JSON.stringify({ name, design }, null, 2))
    return zipSync(files)
  })
}

export function fitTest(): Uint8Array<ArrayBuffer> {
  return scoped(() => {
    const gaps = [0.05, 0.1, 0.18, 0.28, 0.4]
    const pitch = 20
    const cutters = gaps.flatMap((c, i) => {
      const centre = pitch * (i + 0.5)
      const dots = Array.from({ length: i + 1 }, (_, d) => cylinder(2, 0.8, 16).translate([centre + (d - i / 2) * 2.8, 4, MCS.baseThickness - 0.6]))
      return [slot(centre - 10, 20, 90, c, MCS.baseThickness + 1), ...dots]
    })
    const parts = [
      makeCoupon('fit_test_bar', 'Fit test bar', cube(pitch * gaps.length, 20, MCS.baseThickness).subtract(union(cutters))),
      makeCoupon('fit_test_hook', 'Fit test hook', cube(12, 18, 12).add(hook(12, -1, 0, 0, MCS.baseThickness))),
    ]
    let text = 'MODULAR PRINT STUDIO - FIT TEST\n\nPrint both files flat, exactly as they load. Lower the hook into each slot of the\nbar from above. Pick the slot where it goes in by hand and does not rattle.\n\nDots  Gap per side  Setting\n'
    gaps.forEach((c, i) => {
      const preset = Object.keys(FIT_PRESETS).find((k) => FIT_PRESETS[k] === c) ?? 'custom'
      text += `${i + 1}     ${c.toFixed(2)} mm       ${preset[0].toUpperCase()}${preset.slice(1)}\n`
    })
    const files: Record<string, Uint8Array> = { 'fit-test/README.txt': strToU8(text) }
    for (const p of parts) {
      const data = stl(meshOf(p.solid))
      checkStl(data, p)
      files[`fit-test/${p.name}.stl`] = data
    }
    return zipSync(files)
  })
}
function makeCoupon(name: string, label: string, solid: Solid) {
  const { min, max } = solid.boundingBox()
  return { name, label, solid, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] as [number, number, number] }
}
