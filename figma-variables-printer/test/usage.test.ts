import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addSighting, applyBackgrounds, findChoice, fromJson, indexByForeground, mergePairs, normaliseName, pairId, toJson, transparentGroups, usageRequirement, type UsageFile, type UsagePair } from '../src/lib/usage';

const fg = { key: 'k-text', id: 'V:text', name: 'text/default', hex: '#111111', a: 1 };
const page = { key: 'k-page', name: 'bg/page', hex: '#FFFFFF', a: 1 };

test('sightings of the same pair add up, keep the smallest text size and the components', () => {
  const m = new Map<string, UsagePair>();
  addSighting(m, 'text', fg, [page], 'Card', { size: 24, large: true });
  addSighting(m, 'text', fg, [page], 'Card', { size: 24, large: true });
  assert.equal(m.size, 1);
  let p = [...m.values()][0];
  assert.equal(p.count, 2);
  assert.equal(p.allLarge, true);
  assert.deepEqual(usageRequirement(p), { min: 3, label: 'large text ≥ 3:1' });
  addSighting(m, 'text', fg, [page], 'List item', { size: 14, large: false });
  p = [...m.values()][0];
  assert.equal(p.minSize, 14);
  assert.equal(p.allLarge, false);
  assert.deepEqual(p.where, ['Card', 'List item']);
  assert.equal(usageRequirement(p).min, 4.5);
  addSighting(m, 'icon', fg, [page], 'Card');
  assert.equal(m.size, 2, 'text and icon uses are separate pairs');
});

test('pair identity uses variable keys, so the same pair from two files merges', () => {
  const a = pairId({ role: 'text', fg, bg: [page] });
  const b = pairId({ role: 'text', fg: { ...fg, id: 'V:other-file-id' }, bg: [{ ...page, hex: '#000000' }] });
  assert.equal(a, b);
  const mk = (where: string, count: number): UsageFile => ({ id: where, name: where, scannedAt: '', scope: '', layers: 1, pairs: [{ role: 'text', fg, bg: [page], count, where: [where], whereTotal: 1, minSize: 16, allLarge: false }] });
  const merged = mergePairs([mk('A', 2), mk('B', 3)]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].count, 5);
  assert.deepEqual(merged[0].where, ['A', 'B']);
  const idx = indexByForeground(merged);
  assert.equal(idx.get('k:k-text')?.length, 1);
  assert.equal(idx.get('i:V:text')?.length, 1);
});

test('unbound backgrounds are told apart by colour and opacity', () => {
  const x = pairId({ role: 'text', fg, bg: [{ hex: '#333333', a: 1 }] });
  const y = pairId({ role: 'text', fg, bg: [{ hex: '#333333', a: 0.5 }, page] });
  assert.notEqual(x, y);
});

test('background names match across naming styles', () => {
  assert.equal(normaliseName('colour/bg/page'), normaliseName('color-background-page'));
  assert.equal(normaliseName('Color / Background / Page'), 'colorbackgroundpage');
  const choices = [{ name: 'color/background/page-inverse' }, { name: 'color/background/page', key: 'k1' }, { name: 'semantic/color/background/surface' }];
  assert.equal(findChoice(choices, 'color-background-page')?.key, 'k1', 'exact match wins over a longer name');
  assert.equal(findChoice(choices, 'background-surface')?.name, 'semantic/color/background/surface');
  assert.equal(findChoice(choices, 'nothing-like-this'), null);
});

test('transparent layers get the background chosen for their component', () => {
  const m = new Map<string, UsagePair>();
  const canvas = (where: string) => ({ hex: '#F5F5F5', a: 1, canvas: true, in: where });
  addSighting(m, 'text', fg, [canvas('Link')], 'Link', { size: 14, large: false });
  addSighting(m, 'text', fg, [canvas('Badge')], 'Badge', { size: 14, large: false });
  addSighting(m, 'text', fg, [page], 'Card', { size: 14, large: false });
  assert.equal(m.size, 3, 'transparent layers are kept per component');
  assert.deepEqual(transparentGroups([...m.values()]).map((g) => g.where), ['Badge', 'Link']);
  const out = applyBackgrounds([...m.values()], (w) => (w === 'Badge' ? null : { name: 'bg/page', key: 'k-page' }));
  assert.equal(out.length, 2, 'Link on the chosen page background merges with the Card pair');
  const merged = out.find((p) => !p.bg[0].canvas)!;
  assert.equal(merged.count, 2);
  assert.deepEqual(merged.where, ['Link', 'Card']);
  assert.ok(out.find((p) => p.bg[0].canvas), 'Badge is left unscored');
});

test('exported JSON reads back, and other files are refused', () => {
  const file: UsageFile = { id: 'x', name: 'Components', scannedAt: '2026-12-18T00:00:00.000Z', scope: 'All pages', layers: 3, pairs: [{ role: 'icon', fg, bg: [page], count: 3, where: ['Card'], whereTotal: 1 }] };
  const back = fromJson(JSON.parse(JSON.stringify(toJson(file, { default: 'bg/page', perComponent: {} }))), 'c.json');
  assert.equal(back.id, 'json:Components');
  assert.equal(back.pairs[0].count, 3);
  assert.throws(() => fromJson({ format: 'something' }, 'a.json'), /not a colour combinations file/);
  assert.throws(() => fromJson({ format: 'variables-printer/colour-combinations', version: 1, pairs: [{ role: 'x' }] }, 'b.json'), /no valid pairs/);
});
