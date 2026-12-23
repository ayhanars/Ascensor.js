import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeFigma, sampleDoc, FakeNode, type FakeState } from './fake-figma';

const state: FakeState = installFakeFigma(sampleDoc());
// code.ts registers figma.ui.onmessage when it is evaluated, so the fake must exist first.
await import('../src/code');

const figma = (globalThis as any).figma;
const onmessage = figma.ui.onmessage as (m: any) => Promise<void>;
const page = figma.currentPage as FakeNode;

const texts = (root: FakeNode): string[] => root.findAll((n) => n.type === 'TEXT').map((n) => (n as any).characters as string);
const lastOfType = (type: string) => [...state.posted].reverse().find((m) => m.type === type);
const sheets = () => page.children.filter((n) => n.getPluginData('figma-variables-printer') === '1');
const sheet = (suffix: string) => sheets().find((n) => n.name.endsWith(` · ${suffix}`))!;
let allCollections: any[] = [];

test('init reports local collections first, then libraries, without importing anything', async () => {
  await onmessage({ type: 'init' });
  const ready = lastOfType('ready');
  assert.equal(ready.fileName, 'Design System');
  assert.equal(ready.collections.length, 3);
  assert.equal(ready.defaultFallbackBrand, 'Commerzbank');
  const typo = ready.collections.find((c: any) => c.name === 'Typography Tokens');
  assert.deepEqual(typo.modes.map((m: any) => m.brand), ['Commerzbank', 'comdirect'], 'unnamed mode falls back to Commerzbank');
  assert.ok(ready.defaultRoles.text.includes('text'));
  const brand = ready.collections.find((c: any) => c.name === 'Brand');
  assert.deepEqual(brand.modes.map((m: any) => m.brand), ['Commerzbank', 'comdirect']);
  assert.deepEqual(brand.roleCounts, { text: 6, icon: 2, bg: 4, border: 2 });
  assert.equal(brand.a11yDefault, true, 'semantic collection is checked by default');
  const prim = ready.collections.find((c: any) => c.name === 'Primitives');
  assert.equal(prim.a11yDefault, false, 'global / primitive tokens are not checked by default');
  const libs = lastOfType('libraries');
  assert.equal(libs.collections.length, 1);
  const lib = libs.collections[0];
  assert.equal(lib.id, 'lib:libcol');
  assert.equal(lib.libraryName, 'Core library');
  assert.equal(lib.modesUnknown, true);
  assert.equal(state.imported.length, 0, 'opening the plugin imports nothing');
  assert.deepEqual(ready.styles, { text: 3, effect: 2, paint: 4 });
  allCollections = [...ready.collections, ...libs.collections];
});

const fullConfig = () => ({
  title: 'Design tokens · test',
  collections: allCollections.map((c: any) => ({ id: c.id, modeIds: c.modes.map((m: any) => m.modeId), a11y: c.a11yDefault })),
  sections: { colors: true, numbers: true, strings: true, booleans: true, contrastMatrix: true, textStyles: true, effectStyles: true, paintStyles: true },
  contrast: { showApca: true },
  roles: lastOfType('ready')?.defaultRoles,
  matrix: { max: 30 },
  fallbackBrand: 'Commerzbank',
  brands: [
    { name: 'Commerzbank', match: ['commerzbank', 'coba', 'cb'], badgeBg: '#FFCC33', badgeFg: '#002E3C' },
    { name: 'comdirect', match: ['comdirect', 'codi', 'cd'], badgeBg: '#1B2A4A', badgeFg: '#FFF100' },
  ],
  bindSwatches: true,
  replacePrevious: true,
  showMeta: true,
});

test('generate prints one frame per collection and style group, side by side', async () => {
  const roles = lastOfType('ready').defaultRoles;
  state.posted.length = 0;
  (globalThis as any).__VP_YIELD_MS = 0; // report every step so progress can be checked closely
  await onmessage({ type: 'generate', config: { ...fullConfig(), roles } });
  (globalThis as any).__VP_YIELD_MS = undefined;
  const err = lastOfType('error');
  assert.equal(err, undefined, err && err.message);
  const done = lastOfType('done');
  assert.ok(done);
  assert.equal(done.frameCount, 8);

  const frames = sheets();
  assert.deepEqual(frames.map((f) => f.name.replace('Design tokens · test · ', '')),
    ['Overview', 'Brand', 'Primitives', 'Typography Tokens', 'Shared tokens', 'Text styles', 'Effect styles', 'Colour styles']);
  for (let k = 1; k < frames.length; k++) {
    assert.equal(frames[k].y, frames[0].y, 'top-aligned');
    assert.ok(frames[k].x > frames[k - 1].x, 'left to right');
  }
  assert.ok(frames[0].x >= 1200, 'placed to the right of existing content');
  assert.deepEqual(figma.currentPage.selection, frames);
  assert.ok(state.imported.includes('key-libblue'), 'selected library collection imported at print time');
});

test('progress is fine-grained, monotonic and ends at 100 %', () => {
  const prog = state.posted.filter((m) => m.type === 'progress');
  const phases = [...new Set(prog.map((m) => m.phase))];
  for (const p of ['Loading fonts', 'Reading variables', 'Importing library variables', 'Reading styles', 'Overview',
    'Loading text style fonts', 'Brand · Text colours · 6', 'Brand · Icon colours · 2', 'Brand · Background colours · 4',
    'Brand · Border colours · 2 · not checked', 'Primitives · Colours · 8', 'Typography Tokens · Typography numbers · 2',
    'Brand · Contrast matrix · Commerzbank', 'Text styles · 3', 'Effect styles · 2', 'Colour styles · 4', 'Placing on canvas']) {
    assert.ok(phases.includes(p), `phase "${p}" reported; got ${phases.join(' | ')}`);
  }
  const render = prog.slice(prog.findIndex((m) => m.phase === 'Overview'), prog.findIndex((m) => m.phase === 'Placing on canvas'));
  for (let k = 1; k < render.length; k++) assert.ok(render[k].pct >= render[k - 1].pct, `pct went backwards at ${render[k].detail}`);
  assert.ok(render.length > 60, `expected fine-grained updates, got ${render.length}`);
  assert.equal(render[render.length - 1].pct, 100, 'planned units match the work done');
  assert.ok(render.some((m) => /^\d+ \/ 6 · colour\/text\/muted$/.test(m.detail)), 'detail names the variable being drawn');
  assert.ok(render.some((m) => m.pct > 0 && m.pct < 50) && render.some((m) => m.pct > 50 && m.pct < 100));
  assert.ok(render[render.length - 1].nodes > render[0].nodes, 'layer count grows');
});

test('semantic collection: text and icons are checked on their own backgrounds per brand', () => {
  const t = texts(sheet('Brand'));
  const has = (s: string | RegExp) => assert.ok(t.some((x) => (typeof s === 'string' ? x.includes(s) : s.test(x))), `expected text matching ${s}`);
  const not = (s: RegExp) => assert.ok(!t.some((x) => s.test(x)), `unexpected text matching ${s}`);
  has('Commerzbank'); has('comdirect');
  has(/^Accessibility: \d+ pairs checked · \d+ pass · \d+ fail \(Commerzbank \d+(, comdirect \d+)?\) · \d+ exempt · 1 colours not paired$/);
  // roles and pairing explained per token
  has('Text · needs text ≥ 4.5:1 AA (WCAG 1.4.3)');
  has('Icon · needs icon ≥ 3:1 (WCAG 1.4.11)');
  has('Text · disabled, exempt from WCAG');
  has('checked on 1 · its own background (on brand)'); // on-brand → bg/brand
  has('checked on 2 · generic surfaces'); // text/default → page, overlay; not brand, not the broken one
  has('not checked · no background named like it'); // text/tooltip
  has('Not checked · 1 text / icon colour without a matching background');
  has('colour/text/tooltip');
  has('Border colours · 2 · not checked');
  has('Border · not checked (only text and icons are)');
  // brand band above the mode columns
  has(/^(Commerzbank|comdirect)$/);
  has(/^Background · \d+ text\/icon colours checked on it$/);
  // grey #888888 on white: 3.54. Fails as text (AA large only), passes as an icon (3:1).
  has('3.54 · AA large');
  has('3.54 · Pass');
  // petrol on Commerzbank yellow (on-primary → brand/primary, a non-background colour)
  has(/^9\.\d\d · AAA$/);
  has(/ · exempt$/);
  has(/^Lc -?\d+$/);
  // no more blanket white/black comparisons
  not(/^on (white|black)$/);
  // matrix per brand mode, with icon rows
  has('Contrast matrix · Commerzbank'); has('Contrast matrix · comdirect'); has('default (icon)');
});

test('global / primitive collection prints values without accessibility scores', () => {
  const t = texts(sheet('Primitives'));
  assert.ok(t.includes('No accessibility check: global / primitive tokens have no fixed background.'));
  assert.ok(!t.some((x) => / · (AAA|AA|AA large|Fail|Pass|exempt)$/.test(x)), 'no contrast pills on primitives');
  assert.ok(t.includes('#FFCC33'));
  assert.ok(!texts(sheet('Shared tokens')).some((x) => / · (AAA|AA|Fail|Pass)$/.test(x)));
});

test('other sections still print', () => {
  const all = sheets().flatMap(texts);
  const has = (s: string) => assert.ok(all.some((t) => t.includes(s)), `expected "${s}"`);
  has('↳ colour / yellow'); has('→ opacity/50 (opacity)'); has('#111111  50%');
  // the linked token comes first, its hex value after it
  const primary = texts(cellOf(sheet('Brand'), 'colour/brand/primary · Commerzbank'));
  assert.deepEqual(primary.slice(0, 3), ['↳ colour / yellow', '500', '#FFCC33']);
  // long names wrap inside the column instead of running into the next one
  const nameCell = cellOf(sheet('Brand'), 'colour/brand/primary');
  const leaf = nameCell.children.find((n) => (n as any).characters === 'primary')!;
  assert.equal(leaf.layoutSizingHorizontal, 'FILL', 'token names wrap in the name column');
  assert.equal((leaf as any).textAutoResize, 'HEIGHT');
  for (const linked of sheet('Brand').findAll((n) => n.name === 'linked token')) {
    assert.equal(linked.layoutSizingHorizontal, 'FILL');
    for (const t of linked.children) {
      assert.equal(t.layoutSizingHorizontal, 'FILL');
      assert.equal((t as any).textAutoResize, 'HEIGHT');
    }
  }
  has('Spacing · '); has('Radius · '); has('Sizes · '); has('bar clipped at'); has('Gotham'); has('true'); has('hidden');
  has('Main brand accent'); has('--color-brand-primary'); has('1 motion (easing / timing) variable not printed.');
  has('Large text · 3:1'); has('Body text · 4.5:1'); has('↳ fontSize ← font/size/h1'); has('↳ fontFamily ← font/family/heading');
  has('Drop shadow · x 0 y 4 blur 12 spread 0 · #000000 16%'); has('Background blur · 20');
  has('linear gradient · #FFCC33 → #002E3C'); has('↳ color ← colour/brand/primary');
  // colour styles use the same pairing: Text/Default (#111) on Background/Page (#fff)
  has('Accessibility: 1 pairs checked · 1 pass · 0 fail'); has('18.88 · AAA');
  has('How to read this sheet'); has('Accessibility rules (WCAG 2.2)'); has('What the labels mean');
  has('Lc (APCA lightness contrast)'); has('(assumed)'); has('exempt'); has('Large text: 24 px and up, or 18.66 px and up in bold');
  const done = lastOfType('done');
  assert.ok(done.checks > 10 && done.failures > 0, JSON.stringify({ checks: done.checks, failures: done.failures }));
  assert.ok(done.warnings.some((w: string) => w.includes('colour/bg/broken')));
  // swatches bound to variables and pinned to modes
  const bound = sheets().flatMap((f) => f.findAll((n) => n.fills.some((x: any) => x.boundVariables?.color)));
  assert.ok(bound.length >= 13);
  assert.ok(sheet('Brand').findAll((n) => n.explicitVariableModes['VariableCollectionId:brand'] === 'codi').length > 0);
});

test('text styles get one column per mode of their typography collection, with that mode\'s font', () => {
  const ts = sheet('Text styles');
  const t = texts(ts);
  assert.ok(t.includes('Default 100%') && t.includes('Comdirect'), 'one column per mode');
  assert.ok(t.includes('Commerzbank') && t.includes('comdirect'), 'brand band over the columns');
  assert.ok(t.includes('Roboto Bold · 32'), 'H1 in Default 100% resolves to Roboto 32');
  assert.ok(t.includes('Inter Bold · 28'), 'H1 in Comdirect resolves to Inter 28');
  assert.ok(!t.some((x) => x.startsWith('⚠') && !x.includes('Gotham')), `only the genuinely missing font is flagged: ${t.filter((x) => x.startsWith('⚠')).join(' | ')}`);
  assert.ok(t.includes('⚠ font Gotham is not available to Figma here'));
  const h1 = ts.findAll((n) => n.textStyleId === 'S:h1');
  assert.equal(h1.length, 2, 'H1 applied in both modes');
  assert.deepEqual(h1.map((n: any) => `${n.fontName.family} ${n.fontSize}`), ['Roboto 32', 'Inter 28']);
  const done = lastOfType('done');
  assert.ok(done.warnings.some((w: string) => w.includes('Font family "Gotham" is not available')), done.warnings.join('\n'));
  // typography collection: letter-spacing is typography, not spacing; brands by fallback
  const ty = texts(sheet('Typography Tokens'));
  assert.ok(ty.includes('Typography numbers · 2') && !ty.some((x) => x.startsWith('Spacing')));
  assert.ok(ty.includes('Commerzbank') && ty.includes('comdirect'));
  assert.ok(!ty.some((x) => x.startsWith('No accessibility check')), 'no colour, no accessibility message');
});

test('pair preview explains the pairing before printing', async () => {
  state.posted.length = 0;
  await onmessage({ type: 'preview-pairs', id: 'VariableCollectionId:brand', roles: lastOfType('ready')?.defaultRoles ?? {} });
  const msg = lastOfType('pairs');
  assert.ok(msg);
  assert.deepEqual(msg.roleCounts, { text: 6, icon: 2, bg: 4, border: 2 });
  const by = (n: string) => msg.items.find((i: any) => i.name === n);
  assert.deepEqual(by('colour/text/on-brand').bgs, ['colour/bg/brand']);
  assert.equal(by('colour/text/tooltip').paired, false);
  assert.ok(!msg.items.some((i: any) => i.name.includes('border')), 'borders are not paired');
});

test('re-running replaces all previous frames in place', async () => {
  const before = sheets();
  const origin = { x: Math.min(...before.map((n) => n.x)), y: Math.min(...before.map((n) => n.y)) };
  const cfg = fullConfig();
  cfg.sections.contrastMatrix = false;
  cfg.collections = cfg.collections.filter((c: any) => c.id === 'VariableCollectionId:brand');
  cfg.collections[0].modeIds = ['codi'];
  state.posted.length = 0;
  await onmessage({ type: 'generate', config: cfg });
  assert.equal(lastOfType('error'), undefined);
  assert.ok(before.every((n) => n.removed));
  const after = sheets();
  assert.deepEqual(after.map((n) => n.name.split(' · ').pop()), ['Overview', 'Brand', 'Text styles', 'Effect styles', 'Colour styles']);
  assert.deepEqual({ x: after[0].x, y: after[0].y }, origin);
  const t = texts(sheet('Brand'));
  assert.ok(t.includes('comdirect') && !t.includes('Commerzbank'), 'only the chosen brand mode');
  assert.ok(!t.some((x) => x.startsWith('Contrast matrix')));
  assert.ok(state.storage['figma-variables-printer.config.v1']);
});

test('turning the check off for a collection removes its scores', async () => {
  const cfg = fullConfig();
  cfg.collections = cfg.collections.filter((c: any) => c.id === 'VariableCollectionId:brand').map((c: any) => ({ ...c, a11y: false }));
  state.posted.length = 0;
  await onmessage({ type: 'generate', config: cfg });
  const t = texts(sheet('Brand'));
  assert.ok(!t.some((x) => / · (AAA|AA|AA large|Fail|Pass)$/.test(x)));
  assert.equal(lastOfType('done').checks, 1, 'only the colour-style pair remains');
});

test('stop during a run removes the partial frames and keeps the previous printout', async () => {
  const before = sheets();
  const childCount = page.children.length;
  state.posted.length = 0;
  (globalThis as any).__VP_YIELD_MS = 0;
  const run = onmessage({ type: 'generate', config: fullConfig() });
  for (let t = 0; t < 500 && !state.posted.some((m) => m.type === 'progress' && /colours/i.test(m.phase)); t++) await new Promise((r) => setTimeout(r, 2));
  await onmessage({ type: 'stop' });
  await run;
  (globalThis as any).__VP_YIELD_MS = undefined;
  assert.ok(lastOfType('cancelled'));
  assert.equal(lastOfType('done'), undefined);
  assert.equal(lastOfType('error'), undefined);
  assert.deepEqual(sheets(), before, 'previous printout untouched');
  assert.equal(page.children.length, childCount, 'no partial frames left behind');
  state.posted.length = 0;
  await onmessage({ type: 'generate', config: fullConfig() });
  assert.ok(lastOfType('done'), 'a new run works after stopping');
});

test('a failing step or section is reported and the rest still prints', async () => {
  const styles = (globalThis as any).__fakeStyles;
  const h1 = styles.text.find((t: any) => t.id === 'S:h1');
  const effect = styles.effect[0];
  const origList = figma.listAvailableFontsAsync;
  const savedH1 = Object.getOwnPropertyDescriptor(h1, 'boundVariables')!;
  const savedFx = Object.getOwnPropertyDescriptor(effect, 'effects')!;
  Object.defineProperty(h1, 'boundVariables', { get() { throw new Error('boom: bound variables unreadable'); }, configurable: true });
  Object.defineProperty(effect, 'effects', { get() { throw new Error('boom: effects unreadable'); }, configurable: true });
  figma.listAvailableFontsAsync = async () => { throw new Error('boom: no font list'); };
  const errors: unknown[] = [];
  const origErr = console.error;
  console.error = (...a: unknown[]) => { errors.push(a); };
  try {
    state.posted.length = 0;
    await onmessage({ type: 'generate', config: fullConfig() });
  } finally {
    Object.defineProperty(h1, 'boundVariables', savedH1);
    Object.defineProperty(effect, 'effects', savedFx);
    figma.listAvailableFontsAsync = origList;
    console.error = origErr;
  }
  assert.equal(lastOfType('error'), undefined, lastOfType('error')?.message);
  const done = lastOfType('done');
  assert.ok(done, 'run completes');
  const w = done.warnings.join('\n');
  assert.ok(w.includes('Could not list fonts (boom: no font list)'), w);
  assert.ok(w.includes('Text style "Heading/H1": its variables could not be read (boom: bound variables unreadable)'), w);
  assert.ok(w.includes('Effect styles could not be printed: boom: effects unreadable'), w);
  const names = sheets().map((f) => f.name.split(' · ').pop());
  assert.ok(names.includes('Effect styles (failed)'), names.join(', '));
  assert.ok(names.includes('Text styles') && names.includes('Colour styles') && names.includes('Brand'), 'other sections still printed');
  assert.ok(texts(sheet('Effect styles (failed)')).some((t) => t.startsWith('boom: effects unreadable')));
  assert.ok(errors.length >= 1, 'failures are logged to the console');
});

test('an error outside the sections names the step it happened in', async () => {
  const orig = figma.getLocalTextStylesAsync;
  figma.getLocalTextStylesAsync = async () => { throw new Error('styles exploded'); };
  const origErr = console.error;
  console.error = () => {};
  try {
    state.posted.length = 0;
    await onmessage({ type: 'generate', config: fullConfig() });
  } finally {
    figma.getLocalTextStylesAsync = orig;
    console.error = origErr;
  }
  const err = lastOfType('error');
  assert.ok(err, 'error reported');
  assert.ok(err.message.startsWith('Failed during "Reading styles": styles exploded'), err.message);
  state.posted.length = 0;
  await onmessage({ type: 'generate', config: fullConfig() });
  assert.ok(lastOfType('done'), 'a later run works');
});

test('a second generate while one is running is ignored', async () => {
  state.posted.length = 0;
  await Promise.all([onmessage({ type: 'generate', config: fullConfig() }), onmessage({ type: 'generate', config: fullConfig() })]);
  assert.equal(state.posted.filter((m) => m.type === 'done').length, 1);
});

test('nothing selected still completes and warns', async () => {
  const cfg = fullConfig();
  cfg.collections = [];
  cfg.sections = { colors: true, numbers: true, strings: true, booleans: true, contrastMatrix: false, textStyles: false, effectStyles: false, paintStyles: false };
  state.posted.length = 0;
  await onmessage({ type: 'generate', config: cfg });
  assert.equal(lastOfType('error'), undefined);
  assert.ok(lastOfType('done').warnings.includes('Nothing selected to print.'));
});

test('cancel closes the plugin', async () => {
  await onmessage({ type: 'cancel' });
  assert.equal(state.closed, true);
});

// ---------------------------------------------------------------------------
// Combinations found in real layers
// ---------------------------------------------------------------------------
const paint = (hexOrVar: string) => {
  if (hexOrVar.startsWith('#')) {
    const h = hexOrVar.slice(1);
    return { type: 'SOLID', color: { r: parseInt(h.slice(0, 2), 16) / 255, g: parseInt(h.slice(2, 4), 16) / 255, b: parseInt(h.slice(4, 6), 16) / 255 }, opacity: 1, visible: true };
  }
  return { type: 'SOLID', color: { r: 0.5, g: 0.5, b: 0.5 }, opacity: 1, visible: true, boundVariables: { color: { type: 'VARIABLE_ALIAS', id: `VariableID:${hexOrVar}` } } };
};
function node(type: string, name: string, parent: FakeNode, opts: { fill?: string; x?: number; y?: number; w?: number; h?: number; size?: number; bold?: boolean; visible?: boolean } = {}): FakeNode {
  const n = type === 'TEXT' ? figma.createText() : new FakeNode(type, state);
  n.name = name;
  n.x = opts.x ?? 0; n.y = opts.y ?? 0;
  n.resize(opts.w ?? 100, opts.h ?? 20);
  n.fills = opts.fill ? [paint(opts.fill)] : [];
  if (opts.visible === false) n.visible = false;
  if (type === 'TEXT') {
    (n as any).fontSize = opts.size ?? 14;
    if (opts.bold) (n as any)._font = { family: 'Inter', style: 'Bold' };
  }
  parent.appendChild(n);
  return n;
}
let componentsPage: FakeNode[] = [];
function buildComponents(): void {
  const set = node('COMPONENT_SET', 'Button', page, { x: 5000, y: 0, w: 300, h: 100 });
  const primary = node('COMPONENT', 'Type=Primary', set, { fill: 'bgbrand', w: 120, h: 40 });
  node('TEXT', 'Label', primary, { fill: 'onbrand', x: 10, y: 10, w: 60, h: 16, size: 14 });
  node('VECTOR', 'Icon', primary, { fill: 'icononbrand', x: 90, y: 12, w: 16, h: 16 });
  const card = node('COMPONENT', 'Card', page, { fill: 'bgpage', x: 5400, y: 0, w: 300, h: 200 });
  node('TEXT', 'Title', card, { fill: 'textdef', x: 16, y: 16, w: 200, h: 30, size: 24, bold: true });
  node('TEXT', 'Body', card, { fill: 'textdef', x: 16, y: 60, w: 200, h: 20, size: 14 });
  node('TEXT', 'Meta', card, { fill: 'textmuted', x: 16, y: 90, w: 200, h: 20, size: 14 });
  node('TEXT', 'Hidden', card, { fill: 'textdis', x: 16, y: 120, visible: false });
  node('VECTOR', 'Chevron', card, { fill: 'icondef', x: 260, y: 16, w: 16, h: 16 });
  node('VECTOR', 'Illustration', card, { fill: 'bgbrand', x: 0, y: 0, w: 200, h: 200 }); // artwork, not an icon
  const tip = node('COMPONENT', 'Tooltip', page, { x: 5800, y: 0, w: 200, h: 40 });
  node('RECTANGLE', 'Bubble', tip, { fill: '#333333', w: 200, h: 40 });
  node('TEXT', 'Tip', tip, { fill: 'tooltip', x: 8, y: 8, w: 150, h: 16, size: 12 });
  const link = node('COMPONENT', 'Link', page, { x: 6100, y: 0, w: 100, h: 20 });
  node('TEXT', 'Link text', link, { fill: 'onprimary', w: 80, h: 16 });
  const loose = node('TEXT', 'Loose text', page, { fill: 'textdis', x: 6400, y: 0 });
  componentsPage = [set, card, tip, link, loose];
}
const cellOf = (root: FakeNode, name: string) => root.findAll((n) => n.name === name)[0];
const pairRows = (c: FakeNode) => c.findAll((n) => n.type === 'FRAME' && n.name.startsWith('on ')).map((n) => n.name.slice(3));

let exported = '';
test('scanning a library file finds the combinations used in components', async () => {
  buildComponents();
  state.posted.length = 0;
  (globalThis as any).__VP_YIELD_MS = 0;
  await onmessage({ type: 'scan-usage', scope: 'pages', pageIds: [page.id], look: 'components' });
  (globalThis as any).__VP_YIELD_MS = undefined;
  assert.equal(lastOfType('error'), undefined, lastOfType('error')?.message);
  const done = lastOfType('scan-done');
  assert.ok(done, 'scan finished');
  const prog = state.posted.filter((m) => m.type === 'progress');
  const phases = [...new Set(prog.map((m) => m.phase.split(' · ')[0]))];
  assert.deepEqual(phases, ['Step 1 of 4', 'Step 2 of 4', 'Step 3 of 4', 'Step 4 of 4'], 'the scan reports its steps in order');
  assert.ok(prog.some((m) => m.phase === 'Step 2 of 4 · Finding components'));
  assert.ok(prog.every((m) => m.pct !== null), 'the bar always shows a percentage');
  for (let k = 1; k < prog.length; k++) assert.ok(prog[k].pct >= prog[k - 1].pct - 1e-9, `bar never goes back: ${prog[k - 1].pct} → ${prog[k].pct} (${prog[k].phase})`);
  assert.ok(prog[prog.length - 1].pct >= 95);
  assert.ok(prog.some((m) => /^Step 2/.test(m.phase) && m.detail.includes('"Page 1" › "Card"')), 'the frame being searched is named');
  assert.ok(prog.some((m) => /^Step 3/.test(m.phase) && / layers · \d+ combinations · Card$/.test(m.detail)), prog.filter((m) => /^Step 3/.test(m.phase)).map((m) => m.detail).join('\n'));
  assert.ok(prog[prog.length - 1].nodes > 0, 'layers checked are counted');
  assert.equal(done.file.pairs, 7, 'button text + icon, card default/muted text + icon, tooltip, link');
  assert.equal(done.noBackground, 1, 'the link text is transparent');
  assert.deepEqual(done.transparent, [{ where: 'Link', layers: 1, colours: 1 }]);
  assert.equal(done.choices[0], 'colour/bg/brand', 'backgrounds seen in the scan come first');
  assert.ok(done.choices.includes('colour/bg/page'));
  assert.ok(done.choices.includes('colour/link'), 'library colours can be chosen too');
  assert.equal(state.storage['variables-printer-usage-v1'], undefined, 'a scan is exported, not stored');
});

test('the scan tab lists the pages, and only ticked pages are scanned', async () => {
  const ready = lastOfType('ready') ?? (await onmessage({ type: 'init' }), lastOfType('ready'));
  assert.deepEqual(ready.pages.map((p: any) => p.name), ['Page 1']);
  assert.equal(ready.currentPageId, page.id);
  // a second page with another component, and a documentation frame with a placed instance
  const other = new FakeNode('PAGE', state);
  other.name = 'Patterns';
  let loads = 0;
  (other as any).loadAsync = async () => { loads++; };
  figma.root.children.push(other);
  const chip = node('COMPONENT', 'Chip', other, { fill: 'bgbrand', w: 80, h: 24 });
  node('TEXT', 'Chip label', chip, { fill: 'textdis', x: 4, y: 4, w: 40, h: 16 });
  const docs = node('FRAME', 'Docs', page, { fill: 'bgpage', x: 12000, w: 600, h: 400 });
  const inst = node('INSTANCE', 'Badge', docs, { fill: 'bgbrand', x: 10, y: 10, w: 80, h: 24 });
  node('TEXT', 'Badge label', inst, { fill: 'tooltip', x: 4, y: 4, w: 40, h: 16 });
  const fgs = (msg: any) => JSON.parse(msg.json).pairs.map((p: any) => p.fg.id.replace('VariableID:', '')).sort();
  const scanAndExport = async (m: any) => {
    state.posted.length = 0;
    await onmessage({ type: 'scan-usage', ...m });
    assert.ok(lastOfType('scan-done'), lastOfType('error')?.message);
    await onmessage({ type: 'export-usage', background: 'color-background-page', perComponent: {} });
    return fgs(lastOfType('export-ready'));
  };
  try {
    await onmessage({ type: 'init' });
    const r2 = lastOfType('ready');
    assert.deepEqual(r2.pages.map((p: any) => p.name), ['Page 1', 'Patterns']);
    assert.deepEqual(r2.scanPrefs, { pageIds: [page.id], look: 'components' }, 'the last choice for this file is remembered');

    const onlyOther = await scanAndExport({ scope: 'pages', pageIds: [other.id], look: 'components' });
    assert.deepEqual(onlyOther, ['textdis'], 'only the ticked page is scanned');
    assert.equal(loads, 1, 'the ticked page is loaded');
    const mainOnly = await scanAndExport({ scope: 'pages', pageIds: [page.id], look: 'components' });
    assert.equal(mainOnly.filter((x: string) => x === 'tooltip').length, 1, 'only the Tooltip component; the placed Badge instance is skipped');
    assert.ok(!mainOnly.includes('textdis'));
    const withInstances = await scanAndExport({ scope: 'pages', pageIds: [page.id], look: 'instances' });
    assert.equal(withInstances.filter((x: string) => x === 'tooltip').length, mainOnly.filter((x: string) => x === 'tooltip').length + 1, 'the placed Badge instance is read');
    assert.equal(loads, 1, 'unticked pages are not loaded');
  } finally {
    figma.root.children.splice(figma.root.children.indexOf(other), 1);
    docs.remove();
  }
});

test('page names that are rarely worth scanning are unticked by default', async () => {
  const names = ['Cover', '------', '———', 'Archive 2023', 'Changelog', 'Playground', 'Buttons', 'Forms & Inputs', 'Old stuff', 'Colours'];
  const extra = names.map((n) => { const p = new FakeNode('PAGE', state); p.name = n; figma.root.children.push(p); return p; });
  try {
    await onmessage({ type: 'init' });
    const skip = lastOfType('ready').pages.filter((p: any) => p.skipByDefault).map((p: any) => p.name);
    assert.deepEqual(skip, ['Cover', '------', '———', 'Archive 2023', 'Changelog', 'Playground', 'Old stuff']);
  } finally {
    for (const p of extra) figma.root.children.splice(figma.root.children.indexOf(p), 1);
  }
});

test('a big component set is read once, not once per layer', async () => {
  const set = node('COMPONENT_SET', 'Big set', page, { x: 9000, w: 2000, h: 2000 });
  for (let k = 0; k < 150; k++) {
    const v = node('COMPONENT', `Variant=${k}`, set, { fill: 'bgbrand', x: 0, y: k * 50, w: 120, h: 40 });
    node('TEXT', 'Label', v, { fill: 'onbrand', x: 10, y: 10, w: 60, h: 16 });
  }
  let reads = 0;
  const kids = set.children;
  Object.defineProperty(set, 'children', { get() { reads++; return kids; }, configurable: true });
  state.posted.length = 0;
  await onmessage({ type: 'scan-usage', scope: 'pages', pageIds: [page.id], look: 'components' });
  assert.ok(lastOfType('scan-done'), lastOfType('error')?.message);
  assert.ok(reads < 10, `component set children read ${reads} times`);
  delete (set as any).children;
  (set as any).children = kids;
  set.remove();
});

test('export puts the chosen background behind transparent layers', async () => {
  await onmessage({ type: 'scan-usage', scope: 'pages', pageIds: [page.id], look: 'components' });
  state.posted.length = 0;
  await onmessage({ type: 'export-usage', background: 'color-background-page', perComponent: {} });
  const ex = lastOfType('export-ready');
  assert.ok(ex, lastOfType('error')?.message);
  assert.equal(ex.fileName, 'Design-System.colour-combinations.json');
  assert.equal(ex.unscored, 0);
  assert.deepEqual(ex.resolved, [{ typed: 'color-background-page', name: 'colour/bg/page' }], 'colour/bg/page matches color-background-page');
  const json = JSON.parse(ex.json);
  assert.equal(json.format, 'variables-printer/colour-combinations');
  assert.equal(json.transparent.default, 'color-background-page');
  const byFg = (id: string) => json.pairs.filter((p: any) => p.fg.id === `VariableID:${id}`);
  assert.equal(byFg('textdis').length, 0, 'hidden layers and layers outside components are skipped');
  const def = byFg('textdef');
  assert.equal(def.length, 1);
  assert.equal(def[0].count, 2);
  assert.equal(def[0].minSize, 14);
  assert.equal(def[0].allLarge, false, 'one use is 14 px, so the 4.5:1 rule applies');
  assert.equal(def[0].bg[0].key, 'key-bgpage');
  assert.deepEqual(def[0].where, ['Card']);
  assert.equal(byFg('onbrand')[0].where[0], 'Button', 'named after the component set');
  assert.equal(byFg('tooltip')[0].bg[0].hex, '#333333', 'shape underneath the text counts as its background');
  assert.equal(byFg('tooltip')[0].bg[0].key, undefined);
  const link = byFg('onprimary')[0];
  assert.deepEqual([link.bg[0].key, link.bg[0].assumed, link.bg.length], ['key-bgpage', true, 1]);
  assert.equal(json.pairs.filter((p: any) => p.fg.id === 'VariableID:bgbrand').length, 0, 'large artwork is not an icon');
  exported = ex.json;

  await onmessage({ type: 'export-usage', background: 'color-background-page', perComponent: { Link: 'none' } });
  const ex2 = lastOfType('export-ready');
  assert.equal(ex2.unscored, 1, 'a component can be left unscored');
  assert.ok(JSON.parse(ex2.json).pairs.find((p: any) => p.fg.id === 'VariableID:onprimary').bg[0].canvas);
});

test('loading the JSON in the variables file scores only those combinations, in every mode', async () => {
  for (const n of componentsPage) n.remove();
  state.posted.length = 0;
  await onmessage({ type: 'import-usage', files: [{ name: 'broken.json', text: '{' }, { name: 'other.json', text: '{"hello":1}' }, { name: 'ds.json', text: exported }] });
  const u = lastOfType('usage');
  assert.equal(u.files.length, 1);
  assert.equal(u.files[0].pairs, 7);
  assert.deepEqual(u.errors, ['broken.json is not valid JSON', 'other.json is not a colour combinations file exported by this plugin']);

  await onmessage({ type: 'generate', config: { ...fullConfig(), pairSource: 'usage' } });
  assert.equal(lastOfType('error'), undefined, lastOfType('error')?.message);
  const done = lastOfType('done');
  assert.ok(!done.warnings.some((w: string) => w.includes('No colour combination files loaded')), done.warnings.join('\n'));
  const brand = sheet('Brand');
  const all = texts(brand);
  assert.ok(all.some((t) => t.startsWith('Accessibility (combinations found in 1 scanned file)')), all.filter((t) => t.startsWith('Accessibility')).join('|'));
  for (const mode of ['Commerzbank', 'comdirect']) {
    assert.deepEqual(pairRows(cellOf(brand, `colour/text/default · ${mode}`)), ['page'], 'default text is only checked on the page background it is used on');
    assert.deepEqual(pairRows(cellOf(brand, `colour/text/on-brand · ${mode}`)), ['brand']);
    assert.deepEqual(pairRows(cellOf(brand, `colour/icon/default · ${mode}`)), ['page']);
    assert.deepEqual(pairRows(cellOf(brand, `colour/text/tooltip · ${mode}`)), [], 'hex-only background skipped by default');
    assert.deepEqual(pairRows(cellOf(brand, `colour/brand/on-primary · ${mode}`)), ['page (assumed)']);
  }
  const muted = texts(cellOf(brand, 'colour/text/muted · Commerzbank'));
  assert.ok(muted.includes('3.54 · Fail'), `14 px text needs 4.5:1: ${muted.join('|')}`);
  assert.ok(muted.includes('text 14 px · Card'));
  assert.ok(texts(cellOf(brand, 'colour/text/default')).includes('Found 2× · text on 1 background'));
  assert.ok(all.some((t) => t.includes('not found in any scanned layer')));
  assert.ok(all.some((t) => t.startsWith('colour/text/disabled')), 'disabled text is listed as not found');
  assert.ok(texts(cellOf(brand, 'colour/text/disabled')).includes('Text · not found in the scanned files'));
  assert.ok(!texts(sheet('Primitives')).some((t) => / · (Pass|Fail|AA)/.test(t)), 'primitives stay unscored');
});

test('hex-only backgrounds are skipped unless switched off, and every pair is shown', async () => {
  const brand0 = sheet('Brand');
  const all0 = texts(brand0);
  assert.ok(all0.some((t) => t.includes('only found on backgrounds without a variable')));
  assert.ok(all0.some((t) => t.startsWith('colour/text/tooltip  ·  #333333 (no variable) in Tooltip')));
  assert.ok(texts(cellOf(brand0, 'colour/text/tooltip')).includes('1 on hex-only backgrounds, skipped'));

  // a second file: a see-through hex layer over a real background, and default text on six backgrounds
  const ref = (id: string, name: string) => ({ key: `key-${id}`, id: `VariableID:${id}`, name, hex: '#000000', a: 1 });
  const fgDef = ref('textdef', 'colour/text/default');
  const extra = {
    format: 'variables-printer/colour-combinations', version: 1, file: 'Patterns', scannedAt: '2026-12-23T00:00:00.000Z', scope: 'x', layers: 9,
    transparent: { default: null, perComponent: {} },
    pairs: [
      { role: 'text', fg: ref('onbrand', 'colour/text/on-brand'), bg: [{ hex: '#FFFFFF', a: 0.15 }, ref('bgbrand', 'colour/bg/brand')], count: 2, minSize: 14, allLarge: false, where: ['Hero'], whereTotal: 1 },
      ...[['bgbrand', 'colour/bg/brand'], ['overlay', 'colour/bg/overlay'], ['primary', 'colour/brand/primary'], ['yellow500', 'colour/yellow/500'], ['white', 'colour/white']]
        .map(([id, name]) => ({ role: 'text', fg: fgDef, bg: [ref(id, name)], count: 1, minSize: 16, allLarge: false, where: ['Patterns'], whereTotal: 1 })),
    ],
  };
  state.posted.length = 0;
  await onmessage({ type: 'import-usage', files: [{ name: 'patterns.json', text: JSON.stringify(extra) }] });
  assert.equal(lastOfType('usage').files.length, 2);
  await onmessage({ type: 'generate', config: { ...fullConfig(), pairSource: 'usage', contrast: { showApca: true, skipHexBackgrounds: false } } });
  assert.equal(lastOfType('error'), undefined, lastOfType('error')?.message);
  let brand = sheet('Brand');
  assert.deepEqual(pairRows(cellOf(brand, 'colour/text/tooltip · Commerzbank')), ['#333333 (no variable)'], 'checked when the option is off');
  assert.deepEqual(pairRows(cellOf(brand, 'colour/text/default · Commerzbank')).sort(), ['500', 'brand', 'overlay', 'page', 'primary', 'white'], 'all six backgrounds are listed, not only four');
  assert.ok(pairRows(cellOf(brand, 'colour/text/on-brand · Commerzbank')).includes('#FFFFFF 15% (no variable) over brand'));

  await onmessage({ type: 'generate', config: { ...fullConfig(), pairSource: 'usage' } });
  brand = sheet('Brand');
  assert.deepEqual(pairRows(cellOf(brand, 'colour/text/on-brand · Commerzbank')), ['brand'], 'see-through hex layer dropped: checked on the real background below, merged with the same pair');
  assert.ok(texts(cellOf(brand, 'colour/text/on-brand · Commerzbank')).includes('text 14 px · Button, Hero'));
});

test('the brand of each mode can be chosen, including both brands', async () => {
  state.posted.length = 0;
  await onmessage({ type: 'generate', config: { ...fullConfig(), modeBrands: { 'VariableCollectionId:type': { t1: '*both', t2: '*none' } } } });
  assert.equal(lastOfType('error'), undefined, lastOfType('error')?.message);
  const t = texts(sheet('Typography Tokens'));
  assert.ok(t.includes('Commerzbank + comdirect'), 'Default 100% is shown for both brands');
  assert.ok(t.includes('No brand'));
  const b = texts(sheet('Brand'));
  assert.ok(b.includes('Commerzbank') && b.includes('comdirect'), 'other collections keep their automatic brands');
});

test('opacity tokens show a layer at that opacity over an object', () => {
  const brand = sheet('Brand');
  for (const mode of ['Commerzbank', 'comdirect']) {
    const c = cellOf(brand, `opacity/disabled · ${mode}`);
    const layer = c.findAll((n) => n.name === 'layer at this opacity')[0];
    assert.ok(layer, 'preview drawn');
    assert.equal(layer.opacity, 0.4, '0.4 and 40 both mean 40 %');
    assert.ok(c.findAll((n) => n.name === 'object behind').length === 1);
    assert.ok(texts(c).includes('40% opaque'));
  }
});

test('loaded files can be removed; printing then falls back to token names', async () => {
  state.posted.length = 0;
  await onmessage({ type: 'clear-usage' });
  assert.deepEqual(lastOfType('usage').files, []);
  await onmessage({ type: 'generate', config: { ...fullConfig(), pairSource: 'usage' } });
  const done = lastOfType('done');
  assert.ok(done.warnings.some((w: string) => w.includes('No colour combination files loaded')));
  assert.ok(texts(sheet('Brand')).some((t) => t.startsWith('checked on ')), 'name-based pairing is used again');
});
