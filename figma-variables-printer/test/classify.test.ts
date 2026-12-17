import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assignBrands, classifyNumber, detectBrand, looksLikeBackground, looksLikeForeground, naturalCompare, splitPath, formatNumber, safeRegex } from '../src/lib/classify';

test('brand detection by mode / collection name', () => {
  assert.equal(detectBrand('Commerzbank')?.name, 'Commerzbank');
  assert.equal(detectBrand('comdirect light')?.name, 'comdirect');
  assert.equal(detectBrand('Theme – CoBa')?.name, 'Commerzbank');
  assert.equal(detectBrand('CB')?.name, 'Commerzbank', 'short matcher as whole token');
  assert.equal(detectBrand('cd-dark')?.name, 'comdirect');
  assert.equal(detectBrand('rounded'), null, 'short matcher must not match inside words');
  assert.equal(detectBrand('Mode 1'), null);
  assert.equal(detectBrand('Light'), null);
});

test('modes without a brand name fall back to Commerzbank', () => {
  const names = (c: string, m: string[], fb?: string | null) => assignBrands(c, m, undefined, fb).map((b) => b?.name ?? null);
  assert.deepEqual(names('COCO Themes', ['Light', 'Dark', 'Comdirect Light', 'Comdirect Dark']), ['Commerzbank', 'Commerzbank', 'comdirect', 'comdirect']);
  assert.deepEqual(names('Dimensions Tokens', ['Value', 'Comdirect']), ['Commerzbank', 'comdirect']);
  assert.deepEqual(names('Typography Tokens', ['Default 100%', 'Large 110%', 'X Large 200%', 'Comdirect']), ['Commerzbank', 'Commerzbank', 'Commerzbank', 'comdirect']);
  assert.deepEqual(names('Primitives', ['Value']), [null], 'single-mode collections stay brand-neutral');
  assert.deepEqual(names('comdirect theme', ['Light', 'Dark']), ['comdirect', 'comdirect'], 'collection named after a brand');
  assert.deepEqual(names('COCO Themes', ['Light', 'Comdirect'], null), [null, 'comdirect'], 'fallback can be switched off');
});

test('number categories', () => {
  assert.equal(classifyNumber('space/4'), 'spacing');
  assert.equal(classifyNumber('spacing-xl'), 'spacing');
  assert.equal(classifyNumber('gap/inline/sm'), 'spacing');
  assert.equal(classifyNumber('radius/md'), 'radius');
  assert.equal(classifyNumber('corner/button'), 'radius');
  assert.equal(classifyNumber('opacity/disabled'), 'opacity');
  assert.equal(classifyNumber('border-width/thin'), 'stroke');
  assert.equal(classifyNumber('font/size/lg'), 'typography');
  assert.equal(classifyNumber('line-height/body'), 'typography');
  assert.equal(classifyNumber('icon/size/sm'), 'size');
  assert.equal(classifyNumber('breakpoint/md'), 'size');
  assert.equal(classifyNumber('elevation/2'), 'elevation');
  assert.equal(classifyNumber('foo'), 'number');
  assert.equal(classifyNumber('letter-spacing/LS-body1'), 'typography', 'letter-spacing is not layout spacing');
  assert.equal(classifyNumber('line-height/LH-h1'), 'typography');
  assert.equal(classifyNumber('Inner Spacing/inner-spacing-2XL'), 'spacing');
});

test('path splitting', () => {
  assert.deepEqual(splitPath('color/brand/primary'), { group: 'color / brand', leaf: 'primary', top: 'color' });
  assert.deepEqual(splitPath('primary'), { group: '', leaf: 'primary', top: '' });
});

test('fg / bg heuristics', () => {
  assert.ok(looksLikeForeground('color/text/default'));
  assert.ok(looksLikeForeground('on-primary'));
  assert.ok(looksLikeForeground('icon/muted'));
  assert.ok(!looksLikeForeground('color/bg/page'));
  assert.ok(looksLikeBackground('color/bg/page'));
  assert.ok(looksLikeBackground('surface/raised'));
  assert.ok(!looksLikeBackground('color/text/default'));
});

test('natural sort and number formatting', () => {
  assert.deepEqual(['space/10', 'space/2', 'space/1'].sort(naturalCompare), ['space/1', 'space/2', 'space/10']);
  assert.equal(formatNumber(4), '4');
  assert.equal(formatNumber(1.005), '1', 'rounds half-even-ish via float');
  assert.equal(formatNumber(0.333333), '0.33');
  assert.equal(safeRegex('[', /x/).source, 'x');
  assert.equal(safeRegex('abc', /x/).flags, 'i');
});
