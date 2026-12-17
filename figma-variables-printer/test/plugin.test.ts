import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeFigma, sampleDoc, FakeNode, type FakeState } from './fake-figma';

const state: FakeState = installFakeFigma(sampleDoc());
// code.ts registers figma.ui.onmessage at import time; the fake must exist first (it does: ESM
// evaluates this module's body only after the static import above, and the dynamic import below runs later).
await import('../src/code');

const figma = (globalThis as any).figma;
const onmessage = figma.ui.onmessage as (m: any) => Promise<void>;

function texts(root: FakeNode): string[] {
  return root.findAll((n) => n.type === 'TEXT').map((n) => (n as any).characters as string);
}
function lastOfType(type: string) {
  return [...state.posted].reverse().find((m) => m.type === type);
}

test('init reports collections, modes, brands and style counts', async () => {
  await onmessage({ type: 'init' });
  const ready = lastOfType('ready');
  assert.ok(ready, 'ready message posted');
  assert.equal(ready.fileName, 'Design System');
  assert.equal(ready.collections.length, 3, 'two local + one library collection');
  const brand = ready.collections.find((c: any) => c.name === 'Brand');
  assert.deepEqual(brand.modes.map((m: any) => m.brand), ['Commerzbank', 'comdirect']);
  assert.equal(brand.colorVariables.length, 9);
  const lib = ready.collections.find((c: any) => c.isLibrary);
  assert.equal(lib.libraryName, 'Core library');
  assert.equal(lib.variableCount, 1);
  assert.deepEqual(ready.styles, { text: 3, effect: 2, paint: 2 });
});

const fullConfig = (ready: any) => ({
  title: 'Design tokens · test',
  collections: ready.collections.map((c: any) => ({ id: c.id, modeIds: c.modes.map((m: any) => m.modeId) })),
  sections: { colors: true, numbers: true, strings: true, booleans: true, contrastMatrix: true, textStyles: true, effectStyles: true, paintStyles: true },
  contrast: { vsWhite: true, vsBlack: true, vsVariableId: 'VariableID:bgpage', showApca: true },
  matrix: { fgPattern: '', bgPattern: '', max: 30 },
  brands: [
    { name: 'Commerzbank', match: ['commerzbank', 'coba', 'cb'], badgeBg: '#FFCC33', badgeFg: '#002E3C' },
    { name: 'comdirect', match: ['comdirect', 'codi', 'cd'], badgeBg: '#1B2A4A', badgeFg: '#FFF100' },
  ],
  bindSwatches: true,
  replacePrevious: true,
  showMeta: true,
});

test('generate prints every section without errors', async () => {
  const ready = lastOfType('ready');
  state.posted.length = 0;
  await onmessage({ type: 'generate', config: fullConfig(ready) });
  const err = lastOfType('error');
  assert.equal(err, undefined, err && err.message);
  const done = lastOfType('done');
  assert.ok(done, 'done message posted');
  assert.ok(done.nodeCount > 300, `expected a substantial tree, got ${done.nodeCount}`);

  const page = figma.currentPage as FakeNode;
  const roots = page.children.filter((n) => n.getPluginData('figma-variables-printer') === '1');
  assert.equal(roots.length, 1);
  const root = roots[0];
  assert.equal(root.name, 'Design tokens · test');
  assert.ok(root.x >= 1000, 'placed to the right of existing content');
  assert.deepEqual(figma.currentPage.selection, [root]);

  const all = texts(root);
  const has = (s: string) => assert.ok(all.some((t) => t.includes(s)), `expected a text containing "${s}"`);
  // collections, modes, brands
  has('Brand'); has('Primitives'); has('Shared tokens'); has('Commerzbank'); has('comdirect'); has('Library · Core library');
  // colours resolved through aliases, with alias chain and hex
  has('#FFCC33'); has('#FFF100'); has('↳ colour/yellow/500');
  // composed colour: grey900 at 50 % opacity
  has('↳ colour/grey/900 → opacity/50 (opacity)'); has('50%');
  // contrast badges incl. the per-mode "on <variable>" target
  has('on white'); has('on black'); has('on page'); has('· AA'); has('Lc ');
  // numbers by category
  has('Spacing · '); has('Radius · '); has('Sizes · '); has('Stroke widths · '); has('Typography numbers · '); has('Opacity · ');
  has('bar clipped at'); // space/10 = 320 exceeds the column
  // strings / booleans / hidden / motion note / meta
  has('Gotham'); has('true'); has('false'); has('hidden'); has('1 motion (easing / timing) variable not printed.');
  has('Main brand accent'); has('--color-brand-primary');
  // contrast matrix per brand mode
  has('Contrast matrix · Commerzbank'); has('Contrast matrix · comdirect'); has('foreground ↓ / background →');
  // text styles with a11y guidance and bound variable
  has('Text styles · 3'); has('Large text'); has('Body text'); has('needs ≥ 4.5:1 for AA'); has('needs ≥ 3:1 for AA'); has('↳ fontSize ← font/size/lg');
  has('⚠ font unavailable in this file');
  // effect styles
  has('Effect styles · 2'); has('Drop shadow · x 0 y 4 blur 12 spread 0 · #000000 16%'); has('Background blur · 20'); has('(hidden)'); has('↳ color ← colour/grey/900');
  // paint styles
  has('Colour styles · 2'); has('linear gradient · #FFCC33 → #002E3C'); has('↳ color ← colour/brand/primary');

  // swatches are bound to their variable and pinned to the mode
  const bound = root.findAll((n) => n.fills.some((f: any) => f.boundVariables?.color));
  assert.ok(bound.length >= 9, `expected bound swatches, got ${bound.length}`);
  const pinned = root.findAll((n) => Object.keys(n.explicitVariableModes).length > 0);
  assert.ok(pinned.some((n) => n.explicitVariableModes['VariableCollectionId:brand'] === 'codi'));

  // warnings mention the broken alias and the missing font, nothing else unexpected
  assert.ok(done.warnings.some((w: string) => w.includes('colour/bg/broken')), done.warnings.join('\n'));
  assert.ok(done.warnings.some((w: string) => w.includes('Gotham')));
  assert.ok(!done.warnings.some((w: string) => w.includes('Could not bind')), done.warnings.join('\n'));
  // text styles applied via style id
  assert.ok(root.findAll((n) => n.textStyleId === 'S:h1').length === 1);
  assert.ok(root.findAll((n) => n.effectStyleId === 'E:1').length === 1);
});

test('contrast values on the sheet match the maths', async () => {
  const page = figma.currentPage as FakeNode;
  const root = page.children.find((n) => n.getPluginData('figma-variables-printer') === '1')!;
  const all = texts(root);
  // #002E3C (on-primary, Commerzbank) on white is about 13.9:1 → AAA
  assert.ok(all.some((t) => /^13\.\d\d · AAA$/.test(t)), 'on-primary vs white badge');
  // #FFCC33 on white is ~1.5 → Fail
  assert.ok(all.some((t) => /^1\.5\d · Fail$/.test(t)), 'primary vs white badge');
});

test('re-running with replacePrevious removes the earlier sheet and keeps its position', async () => {
  const page = figma.currentPage as FakeNode;
  const before = page.children.find((n) => n.getPluginData('figma-variables-printer') === '1')!;
  const pos = { x: before.x, y: before.y };
  const ready = lastOfType('ready') ?? (await onmessage({ type: 'init' }), lastOfType('ready'));
  const cfg = fullConfig(ready);
  cfg.sections.contrastMatrix = false;
  cfg.collections = cfg.collections.slice(0, 1); // Brand only
  cfg.collections[0].modeIds = cfg.collections[0].modeIds.slice(1); // comdirect only
  state.posted.length = 0;
  await onmessage({ type: 'generate', config: cfg });
  assert.equal(lastOfType('error'), undefined);
  const roots = page.children.filter((n) => n.getPluginData('figma-variables-printer') === '1');
  assert.equal(roots.length, 1);
  assert.ok(before.removed);
  assert.deepEqual({ x: roots[0].x, y: roots[0].y }, pos);
  const all = texts(roots[0]);
  assert.ok(!all.some((t) => t === 'Primitives'), 'deselected collection is not printed');
  assert.ok(!all.some((t) => t.startsWith('Contrast matrix')), 'matrix disabled');
  assert.ok(all.some((t) => t === 'comdirect'));
  assert.ok(!all.some((t) => t === 'Commerzbank'), 'deselected mode column is not printed');
  // config persisted for the next run
  assert.ok(state.storage['figma-variables-printer.config.v1']);
});

test('generate with nothing selected still completes and warns', async () => {
  const ready = lastOfType('ready') ?? (await onmessage({ type: 'init' }), lastOfType('ready'));
  const cfg = fullConfig(ready);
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
