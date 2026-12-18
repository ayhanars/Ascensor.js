import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addSighting, indexByForeground, mergePairs, pairId, usageRequirement, type UsageFile, type UsagePair } from '../src/lib/usage';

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
