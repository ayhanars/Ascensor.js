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
  has('↳ colour/yellow/500'); has('↳ colour/grey/900 → opacity/50 (opacity)'); has('50%');
  has('Spacing · '); has('Radius · '); has('Sizes · '); has('bar clipped at'); has('Gotham'); has('true'); has('hidden');
  has('Main brand accent'); has('--color-brand-primary'); has('1 motion (easing / timing) variable not printed.');
  has('Large text · 3:1'); has('Body text · 4.5:1'); has('↳ fontSize ← font/size/h1'); has('↳ fontFamily ← font/family/heading');
  has('Drop shadow · x 0 y 4 blur 12 spread 0 · #000000 16%'); has('Background blur · 20');
  has('linear gradient · #FFCC33 → #002E3C'); has('↳ color ← colour/brand/primary');
  // colour styles use the same pairing: Text/Default (#111) on Background/Page (#fff)
  has('Accessibility: 1 pairs checked · 1 pass · 0 fail'); has('18.88 · AAA');
  has('How the accessibility check works');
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
