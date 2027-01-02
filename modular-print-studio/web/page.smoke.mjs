// Uses the built page like a person would: design, edit, save, reload, download.
// Run `npm run build:page` first. Needs the `playwright` package.
import { createReadStream, existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { extname, join, normalize } from 'node:path'
import { unzipSync } from 'fflate'

const { chromium } = createRequire(import.meta.url)('playwright')
const root = join(import.meta.dirname, 'dist-page')
const base = '/Ascensor.js/studio/' // served from a subfolder, as on GitHub Pages
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.woff2': 'font/woff2' }
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://x').pathname
  const file = path.startsWith(base) ? join(root, normalize(path.slice(base.length)) || 'index.html') : ''
  const found = path === base ? join(root, 'index.html') : file
  if (!found || !existsSync(found)) return res.writeHead(404).end()
  res.writeHead(200, { 'content-type': types[extname(found)] ?? 'application/octet-stream' })
  createReadStream(found).pipe(res)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
const page = await browser.newPage({ viewport: { width: 1360, height: 800 } })
page.setDefaultTimeout(20_000)
const problems = []
page.on('pageerror', (e) => problems.push(e.message))
page.on('response', (r) => r.status() >= 400 && !r.url().endsWith('favicon.ico') && problems.push(`${r.status()} ${r.url()}`))
const ready = () => page.getByRole('status').filter({ hasText: /^Ready to print/ }).first().waitFor()
const check = (ok, what) => {
  if (!ok) throw new Error(what)
  console.log('ok', what)
}
try {
  await page.goto(`http://127.0.0.1:${server.address().port}${base}`)
  await page.getByLabel('Your printer').selectOption('bambu-lab-a1-mini')
  await page.getByRole('button', { name: /^Up and over/ }).click()
  await ready()
  check((await page.locator('.pieces li').count()) === 5, 'starter track has five pieces')

  await page.getByRole('button', { name: 'Splitter', exact: true }).click()
  await page.getByRole('button', { name: /Whole project/ }).click()
  check((await page.locator('.pieces li').count()) === 6, 'a piece can be added')
  await page.getByRole('button', { name: 'Undo' }).click()
  await page.waitForFunction(() => document.querySelectorAll('.pieces li').length === 5)
  check(true, 'and undone')

  await page.getByLabel('Project name').fill('Smoke test')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByText('Saved', { exact: true }).first().waitFor()
  await page.reload()
  await ready()
  check((await page.getByLabel('Project name').inputValue()) === 'Smoke test', 'the project survives a reload')

  await page.getByRole('button', { name: 'Download', exact: true }).click()
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save and download' }).click()])
  const names = Object.keys(unzipSync(readFileSync(await file.path())))
  check(file.suggestedFilename() === 'Smoke test.zip', 'the download is named after the project')
  check(names.filter((n) => n.endsWith('.stl')).length >= 5 && names.some((n) => n.endsWith('.3mf')), 'it holds STL and 3MF files')
  check(!names.some((n) => n.includes('connector_key')), 'and nothing loose to join tracks')

  // Joints: every joint is part of the pieces, and widths can differ.
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('button', { name: 'Show joints' }).click()
  await page.getByText(/^[1-9]\d* joints are built into the pieces/).waitFor()
  await page.getByRole('button', { name: 'Hide joints' }).click()
  await page.getByRole('button', { name: 'Width Change' }).click()
  await page.getByRole('button', { name: 'Straight Track' }).click()
  await page.getByRole('button', { name: /Whole project/ }).click()
  await ready()
  check((await page.locator('.pieces li').count()) === 7, 'a wider track joins through a width change')

  // A garage: size it, print it, expand it, and get only the new part.
  await page.getByRole('button', { name: 'Projects' }).click()
  await page.getByRole('button', { name: 'Continue without saving' }).click()
  await page.getByRole('button', { name: 'New project' }).click()
  await page.getByRole('button', { name: /^Garage/ }).click()
  await page.getByLabel('How many cars?').fill('20')
  await page.getByRole('button', { name: /^Wall organizer/ }).click()
  await ready()
  await page.getByRole('checkbox', { name: 'Already printed' }).check()
  await page.getByLabel('More cars').fill('20')
  await page.getByRole('button', { name: 'Add beside' }).click()
  await page.getByRole('button', { name: /Whole project/ }).click()
  await page.getByText(/^Room for 40 cars/).waitFor()
  await ready()
  await page.getByRole('button', { name: 'Download', exact: true }).click()
  const [more] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save and download' }).click()])
  const stls = Object.keys(unzipSync(readFileSync(await more.path()))).filter((n) => n.endsWith('.stl')).map((n) => n.split('/').pop())
  // On this small printer the new 20-car garage is four blocks: 9 keys inside it, 5 to the old one.
  const blocks = stls.filter((n) => n.startsWith('garage_')).reduce((sum, n) => sum + Number(/_x(\d+)\.stl/.exec(n)?.[1] ?? 1), 0)
  check(blocks === 4 && stls.includes('connector_key_x14.stl'), `expanding a printed garage gives only the new part (${stls})`)

  // A tower: its own builder, and new levels come without the ones already printed.
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('button', { name: 'Projects' }).click()
  await page.getByRole('button', { name: 'New project' }).click()
  await page.getByRole('button', { name: /^Tower/ }).click()
  await page.getByLabel('How many cars?').fill('4')
  await page.getByRole('button', { name: /^Parking tower/ }).click()
  await ready()
  check((await page.getByRole('button', { name: 'Straight Track' }).count()) === 0, 'the tower builder shows only towers')
  await page.getByRole('checkbox', { name: 'Already printed' }).check()
  await page.getByLabel('More cars').fill('2')
  await page.getByRole('button', { name: 'Add on top' }).click()
  await page.getByRole('button', { name: /Whole project/ }).click()
  await page.getByText(/^Room for 6 cars/).waitFor()
  await ready()
  await page.getByRole('button', { name: 'Download', exact: true }).click()
  const [levels] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save and download' }).click()])
  const floors = Object.keys(unzipSync(readFileSync(await levels.path()))).filter((n) => n.endsWith('.stl')).map((n) => n.split('/').pop())
  check(floors.join() === 'tower_01_parking_tower_x2.stl', `expanding a printed tower gives only the new levels (${floors})`)

  // A road through buildings: a name on the sign, a new look, and every part as its own file.
  const fresh = async (starter) => {
    await page.getByRole('button', { name: 'Close', exact: true }).click()
    await page.getByRole('button', { name: 'Projects' }).click()
    await page.getByRole('button', { name: 'New project' }).click()
    await page.getByRole('button', { name: /^Track/ }).first().click()
    await page.getByRole('button', { name: starter }).click()
    await ready()
  }
  const download = async () => {
    await page.getByRole('button', { name: 'Download', exact: true }).click()
    const [zip] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save and download' }).click()])
    return Object.keys(unzipSync(readFileSync(await zip.path()))).filter((n) => n.endsWith('.stl'))
  }
  await fresh(/^Main street/)
  await page.locator('.pieces button').nth(4).click()
  await page.getByLabel('Name on the sign').fill('чай')
  await page.getByText(/^Signs can use letters/).waitFor()
  await page.getByLabel('Name on the sign').fill('Wash & Go')
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Surprise me' }).click()
  await ready()
  check((await page.getByLabel('Name on the sign').inputValue()) === 'Wash & Go', 'a new look keeps the name')
  const street = await download()
  check(['giant_pump_station', 'giant_pump_station_canopy', 'wave_car_wash'].every((n) => street.some((s) => s.replace(/(_x\d+)?\.stl$/, '').endsWith(`_${n}`))), `each part of a building is its own file (${street.length})`)

  // A tower on the road: in at the bottom, out at the top.
  await fresh(/^Tower run/)
  check((await page.locator('.pieces li').count()) === 4, 'a track leads up a tower and down again')
  const tower = await download()
  check(['tower_entrance', 'tower_top', 'tower_leg'].every((n) => tower.some((s) => s.includes(n))) && !tower.some((n) => n.includes('connector_key')), `the road tower prints without keys (${tower.length})`)

  // New road shapes, each in a starter track that closes and is ready to print.
  for (const [starter, pieces, file] of [[/^Figure eight/, 8, 'climbing_curve'], [/^Wall ride/, 4, 'wall_curve'], [/^There and back/, 7, 'turnaround'], [/^Sky jump/, 13, 'jump_over'], [/^Flyover/, 11, 'overpass']]) {
    await fresh(starter)
    check((await page.locator('.pieces li').count()) === pieces, `${file}: ${pieces} pieces`)
    check(/^Ready to print/.test((await page.getByRole('status').allInnerTexts()).join()), `${file}: ready to print`)
    const all = await download()
    check(all.some((s) => s.includes(file)), `${file}: in the download (${all.length})`)
  }

  // Road styles and the gate are not offered, but a project that has them can be changed back.
  check((await page.getByRole('button', { name: 'Big Gate' }).count()) === 0, 'no gate in the library')
  check((await page.getByText('Style of all roads').count()) === 0, 'no road styles')
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => localStorage[k].includes('"design"'))
    const draft = JSON.parse(localStorage[key])
    draft.design.modules = draft.design.modules.slice(1, 2)
    draft.design.modules[0].params.theme = 'dragon'
    localStorage[key] = JSON.stringify(draft)
  })
  await page.reload()
  await page.getByRole('button', { name: 'Plain', exact: true }).click()
  await page.getByText('Style of all roads').waitFor({ state: 'detached' })
  check(true, 'an older project with a style can go back to plain')
  check(problems.length === 0, `no errors on the page ${problems}`)
} catch (e) {
  await page.screenshot({ path: 'smoke-failure.png' })
  console.error(e, problems)
  process.exitCode = 1
} finally {
  await browser.close()
  server.close()
}
