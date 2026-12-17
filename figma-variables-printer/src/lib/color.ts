// Pure colour math: no Figma API usage so it can be unit-tested in Node.

export interface RGBA01 {
  r: number; // 0..1
  g: number;
  b: number;
  a: number;
}

export const WHITE: RGBA01 = { r: 1, g: 1, b: 1, a: 1 };
export const BLACK: RGBA01 = { r: 0, g: 0, b: 0, a: 1 };

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export function toHex(c: RGBA01, includeAlpha = false): string {
  const h = (v: number) => Math.round(clamp01(v) * 255).toString(16).padStart(2, '0').toUpperCase();
  const base = `#${h(c.r)}${h(c.g)}${h(c.b)}`;
  return includeAlpha && c.a < 1 ? `${base}${h(c.a)}` : base;
}

export function parseHex(hex: string): RGBA01 | null {
  const m = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{3,8}$/.test(m)) return null;
  let r: string, g: string, b: string, a = 'ff';
  if (m.length === 3 || m.length === 4) {
    r = m[0] + m[0]; g = m[1] + m[1]; b = m[2] + m[2];
    if (m.length === 4) a = m[3] + m[3];
  } else if (m.length === 6 || m.length === 8) {
    r = m.slice(0, 2); g = m.slice(2, 4); b = m.slice(4, 6);
    if (m.length === 8) a = m.slice(6, 8);
  } else return null;
  return { r: parseInt(r, 16) / 255, g: parseInt(g, 16) / 255, b: parseInt(b, 16) / 255, a: parseInt(a, 16) / 255 };
}

/** Composite `fg` (with alpha) over an opaque `bg`. Result is opaque. */
export function composite(fg: RGBA01, bg: RGBA01): RGBA01 {
  const a = clamp01(fg.a);
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

function srgbToLinear(v: number): number {
  v = clamp01(v);
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

/** WCAG 2.x relative luminance of an opaque colour. */
export function relativeLuminance(c: RGBA01): number {
  return 0.2126 * srgbToLinear(c.r) + 0.7152 * srgbToLinear(c.g) + 0.0722 * srgbToLinear(c.b);
}

/** WCAG 2.x contrast ratio (1..21). Alpha in `fg` is composited over `bg` first. */
export function wcagContrast(fg: RGBA01, bg: RGBA01): number {
  const opaqueBg = bg.a < 1 ? composite(bg, WHITE) : bg;
  const f = composite(fg, opaqueBg);
  const l1 = relativeLuminance(f);
  const l2 = relativeLuminance(opaqueBg);
  const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

export type WcagLevel = 'AAA' | 'AA' | 'AA18' | 'FAIL';

/** Rating for normal body text. AA18 = passes only for large text (>=24px, or >=18.66px bold). */
export function wcagLevel(ratio: number): WcagLevel {
  if (ratio >= 7) return 'AAA';
  if (ratio >= 4.5) return 'AA';
  if (ratio >= 3) return 'AA18';
  return 'FAIL';
}

export function wcagLevelLabel(level: WcagLevel): string {
  switch (level) {
    case 'AAA': return 'AAA';
    case 'AA': return 'AA';
    case 'AA18': return 'AA large';
    case 'FAIL': return 'Fail';
  }
}

// ---------------------------------------------------------------------------
// APCA (SAPC-APCA 0.0.98G-4g constants, W3 licensed algorithm). Positive Lc
// means dark text on light background, negative means light text on dark.
// ---------------------------------------------------------------------------
const APCA = {
  mainTRC: 2.4,
  sRco: 0.2126729, sGco: 0.7151522, sBco: 0.0721750,
  normBG: 0.56, normTXT: 0.57, revTXT: 0.62, revBG: 0.65,
  blkThrs: 0.022, blkClmp: 1.414, scaleBoW: 1.14, scaleWoB: 1.14,
  loBoWoffset: 0.027, loWoBoffset: 0.027, loClip: 0.1, deltaYmin: 0.0005,
};

function apcaY(c: RGBA01): number {
  const lin = (v: number) => Math.pow(clamp01(v), APCA.mainTRC);
  return APCA.sRco * lin(c.r) + APCA.sGco * lin(c.g) + APCA.sBco * lin(c.b);
}

/** APCA lightness contrast Lc, roughly -108..106. Alpha in `fg` is composited over `bg`. */
export function apcaContrast(fg: RGBA01, bg: RGBA01): number {
  const opaqueBg = bg.a < 1 ? composite(bg, WHITE) : bg;
  const f = composite(fg, opaqueBg);
  let txtY = apcaY(f);
  let bgY = apcaY(opaqueBg);
  const clampBlack = (y: number) => (y > APCA.blkThrs ? y : y + Math.pow(APCA.blkThrs - y, APCA.blkClmp));
  txtY = clampBlack(txtY);
  bgY = clampBlack(bgY);
  if (Math.abs(bgY - txtY) < APCA.deltaYmin) return 0;
  let sapc: number;
  let out: number;
  if (bgY > txtY) {
    sapc = (Math.pow(bgY, APCA.normBG) - Math.pow(txtY, APCA.normTXT)) * APCA.scaleBoW;
    out = sapc < APCA.loClip ? 0 : sapc - APCA.loBoWoffset;
  } else {
    sapc = (Math.pow(bgY, APCA.revBG) - Math.pow(txtY, APCA.revTXT)) * APCA.scaleWoB;
    out = sapc > -APCA.loClip ? 0 : sapc + APCA.loWoBoffset;
  }
  return out * 100;
}

export type ApcaLevel = 'BODY' | 'LARGE' | 'MIN' | 'FAIL';

/** Coarse APCA rating: 75+ body text, 60+ large/headline, 45+ non-text/placeholder, else fail. */
export function apcaLevel(lc: number): ApcaLevel {
  const a = Math.abs(lc);
  if (a >= 75) return 'BODY';
  if (a >= 60) return 'LARGE';
  if (a >= 45) return 'MIN';
  return 'FAIL';
}

export function apcaLevelLabel(level: ApcaLevel): string {
  switch (level) {
    case 'BODY': return 'Lc body';
    case 'LARGE': return 'Lc large';
    case 'MIN': return 'Lc min';
    case 'FAIL': return 'Lc fail';
  }
}

/** Choose black or white text that reads best on `bg`. */
export function readableTextOn(bg: RGBA01): RGBA01 {
  return wcagContrast(BLACK, bg) >= wcagContrast(WHITE, bg) ? BLACK : WHITE;
}

/**
 * WCAG "large text" rule for a text style: >= 18pt (24px) regular, or >= 14pt (18.66px) bold.
 * Bold = weight >= 700 or a style name containing "Bold"/"Black"/"Heavy".
 */
export function isLargeText(fontSizePx: number, isBold: boolean): boolean {
  return fontSizePx >= 24 || (isBold && fontSizePx >= 18.66);
}

export function requiredContrastFor(fontSizePx: number, isBold: boolean): { aa: number; aaa: number; large: boolean } {
  const large = isLargeText(fontSizePx, isBold);
  return large ? { aa: 3, aaa: 4.5, large } : { aa: 4.5, aaa: 7, large };
}
