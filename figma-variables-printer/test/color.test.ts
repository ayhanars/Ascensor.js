import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apcaContrast, apcaLevel, composite, isLargeText, parseHex, readableTextOn, requiredContrastFor, toHex, wcagContrast, wcagLevel, BLACK, WHITE } from '../src/lib/color';

const hex = (h: string) => parseHex(h)!;
const near = (a: number, b: number, eps: number, msg?: string) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} expected ${b} ± ${eps}, got ${a}`);

test('hex round trip', () => {
  assert.equal(toHex(hex('#ffcc33')), '#FFCC33');
  assert.equal(toHex(hex('#abc')), '#AABBCC');
  assert.equal(toHex({ r: 1, g: 0, b: 0, a: 0.5 }, true), '#FF000080');
  assert.equal(parseHex('zzz'), null);
  near(hex('#00000080').a, 128 / 255, 1e-9);
});

test('WCAG contrast reference values', () => {
  near(wcagContrast(BLACK, WHITE), 21, 1e-9);
  near(wcagContrast(WHITE, BLACK), 21, 1e-9, 'symmetric');
  near(wcagContrast(hex('#767676'), WHITE), 4.54, 0.01);
  near(wcagContrast(hex('#777777'), WHITE), 4.48, 0.01);
  near(wcagContrast(hex('#FFCC33'), hex('#002E3C')), 9.6, 0.2, 'commerzbank yellow on petrol');
});

test('WCAG levels', () => {
  assert.equal(wcagLevel(7), 'AAA');
  assert.equal(wcagLevel(4.5), 'AA');
  assert.equal(wcagLevel(3), 'AA18');
  assert.equal(wcagLevel(2.99), 'FAIL');
});

test('alpha is composited over the background before measuring', () => {
  const half = { ...BLACK, a: 0.5 };
  const c = composite(half, WHITE);
  near(c.r, 0.5, 1e-9);
  const ratio = wcagContrast(half, WHITE);
  near(ratio, wcagContrast(hex('#808080'), WHITE), 0.05);
});

test('APCA reference values (APCA-W3 0.0.98G-4g README)', () => {
  near(apcaContrast(hex('#888888'), hex('#ffffff')), 63.056, 0.05);
  near(apcaContrast(hex('#ffffff'), hex('#888888')), -68.541, 0.05);
  near(apcaContrast(hex('#000000'), hex('#aaaaaa')), 58.146, 0.05);
  near(apcaContrast(hex('#aaaaaa'), hex('#000000')), -56.241, 0.05);
  near(apcaContrast(hex('#112233'), hex('#ddeeff')), 91.668, 0.05);
  near(apcaContrast(hex('#ddeeff'), hex('#112233')), -93.068, 0.05);
  assert.equal(apcaLevel(80), 'BODY');
  assert.equal(apcaLevel(-61), 'LARGE');
  assert.equal(apcaLevel(45), 'MIN');
  assert.equal(apcaLevel(20), 'FAIL');
});

test('readable text picks black on light, white on dark', () => {
  assert.deepEqual(readableTextOn(hex('#FFCC33')), BLACK);
  assert.deepEqual(readableTextOn(hex('#1B2A4A')), WHITE);
});

test('large text rule', () => {
  assert.equal(isLargeText(24, false), true);
  assert.equal(isLargeText(23.9, false), false);
  assert.equal(isLargeText(18.66, true), true);
  assert.equal(isLargeText(18.66, false), false);
  assert.deepEqual(requiredContrastFor(14, false), { aa: 4.5, aaa: 7, large: false });
  assert.deepEqual(requiredContrastFor(32, false), { aa: 3, aaa: 4.5, large: true });
});
