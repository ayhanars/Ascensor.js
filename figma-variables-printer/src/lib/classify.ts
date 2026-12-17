// Name based heuristics: brand detection, number-variable categories, grouping.

export interface BrandSpec {
  name: string;
  /** lowercase substrings matched against mode/collection/variable names */
  match: string[];
  badgeBg: string; // hex
  badgeFg: string; // hex
}

export const DEFAULT_BRANDS: BrandSpec[] = [
  { name: 'Commerzbank', match: ['commerzbank', 'coba', 'cb'], badgeBg: '#FFCC33', badgeFg: '#002E3C' },
  { name: 'comdirect', match: ['comdirect', 'codi', 'cd'], badgeBg: '#1B2A4A', badgeFg: '#FFF100' },
];

/** Default brand for modes whose name has no brand word (Commerzbank in the COCO files). */
export const DEFAULT_FALLBACK_BRAND = 'Commerzbank';

/**
 * Brand of every mode of a collection. A mode named after a brand gets that brand. Otherwise,
 * in a collection named after a brand, the mode gets the collection's brand; in any other
 * collection with two or more modes (Light / Dark / Comdirect Light…), the fallback brand.
 */
export function assignBrands(collectionName: string, modeNames: string[], brands: BrandSpec[] = DEFAULT_BRANDS, fallbackName: string | null = DEFAULT_FALLBACK_BRAND): (BrandSpec | null)[] {
  const own = detectBrand(collectionName, brands);
  const fallback = fallbackName ? brands.find((b) => b.name === fallbackName) ?? null : null;
  return modeNames.map((m) => detectBrand(m, brands) ?? own ?? (modeNames.length >= 2 ? fallback : null));
}

const tokenise = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/**
 * Detect a brand from a name. Long matchers (>= 4 chars) match as substrings; short ones
 * (e.g. "cb", "cd") only match as a whole token so "cd" does not hit "rounded".
 */
export function detectBrand(name: string, brands: BrandSpec[] = DEFAULT_BRANDS): BrandSpec | null {
  const lower = name.toLowerCase();
  const tokens = tokenise(name);
  for (const b of brands) {
    for (const m of b.match) {
      const ml = m.toLowerCase();
      if (!ml) continue;
      if (ml.length >= 4 ? lower.includes(ml) : tokens.includes(ml)) return b;
    }
  }
  return null;
}

export type NumberCategory = 'spacing' | 'radius' | 'size' | 'stroke' | 'typography' | 'opacity' | 'elevation' | 'number';

export function classifyNumber(name: string): NumberCategory {
  const n = name.toLowerCase();
  // typography first: "letter-spacing" and "line-height" are not layout spacing
  if (/font|line[\/\-_. ]?height|letter|leading|tracking|text[\/\-_. ]?size|type[\/\-_. ]?scale|weight|(^|[\/\-_. ])(ls|lh|fs|fw)([\/\-_. ]|$)/.test(n)) return 'typography';
  if (/(^|[\/\-_. ])(space|spacing|gap|padding|margin|inset|stack|inline)([\/\-_. ]|$)/.test(n) || /\bspac/.test(n)) return 'spacing';
  if (/radius|radii|corner|rounded/.test(n)) return 'radius';
  if (/opacity|alpha/.test(n)) return 'opacity';
  if (/stroke|border[\/\-_. ]?width|outline/.test(n)) return 'stroke';
  if (/elevation|z[\/\-_. ]?index|layer|shadow/.test(n)) return 'elevation';
  if (/size|width|height|icon|dimension|breakpoint|container/.test(n)) return 'size';
  return 'number';
}

export function numberCategoryLabel(c: NumberCategory): string {
  switch (c) {
    case 'spacing': return 'Spacing';
    case 'radius': return 'Radius';
    case 'size': return 'Sizes';
    case 'stroke': return 'Stroke widths';
    case 'typography': return 'Typography numbers';
    case 'opacity': return 'Opacity';
    case 'elevation': return 'Elevation / z-index';
    case 'number': return 'Other numbers';
  }
}

/** Split "color/brand/primary" into group path and leaf. */
export function splitPath(name: string): { group: string; leaf: string; top: string } {
  const parts = name.split('/').map((p) => p.trim()).filter(Boolean);
  if (parts.length <= 1) return { group: '', leaf: name.trim(), top: '' };
  return { group: parts.slice(0, -1).join(' / '), leaf: parts[parts.length - 1], top: parts[0] };
}

const FG_DEFAULT = /(^|[\/\-_. ])(text|fg|foreground|on[\-_]?[a-z]*|content|label|icon|ink)([\/\-_. ]|$)/i;
const BG_DEFAULT = /(^|[\/\-_. ])(bg|background|surface|fill|canvas|container|page|base)([\/\-_. ]|$)/i;

export function looksLikeForeground(name: string, re: RegExp = FG_DEFAULT): boolean {
  return re.test(name);
}
export function looksLikeBackground(name: string, re: RegExp = BG_DEFAULT): boolean {
  return re.test(name);
}

export const DEFAULT_FG_PATTERN = FG_DEFAULT.source;
export const DEFAULT_BG_PATTERN = BG_DEFAULT.source;

export function safeRegex(src: string, fallback: RegExp): RegExp {
  if (!src || !src.trim()) return fallback;
  try {
    return new RegExp(src, 'i');
  } catch {
    return fallback;
  }
}

/** Natural sort that keeps "space/2" before "space/10". */
export function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

export function formatNumber(v: number): string {
  if (!isFinite(v)) return String(v);
  const r = Math.round(v * 100) / 100;
  return Number.isInteger(r) ? String(r) : String(r);
}
