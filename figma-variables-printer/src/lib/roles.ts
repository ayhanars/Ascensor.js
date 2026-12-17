// Decides which colour tokens are text, icons or backgrounds, and which backgrounds each
// text/icon token is meant to sit on. Pure functions of token names, so they are unit-tested.
//
// Pairing rules, in order:
//  1. A token that says what it sits on ("text/on-primary", "icon/onBrand", "text/inverse") is
//     checked against the colours named after that context ("bg/primary", "brand/primary",
//     "bg/inverse").
//  2. Every other text/icon token is checked against the "default" backgrounds: all background
//     tokens that are not the context of some on-*/inverse token. So "text/default" is checked on
//     page and surface backgrounds, but not on "bg/brand", which belongs to "text/on-brand".
//  3. If nothing matches, it falls back to every background so no token goes unchecked.

export type ColorRole = 'text' | 'icon' | 'bg' | 'other';

export interface RolePatterns {
  text: string;
  icon: string;
  bg: string;
}

export const DEFAULT_ROLE_PATTERNS: RolePatterns = {
  text: '^(text|txt|label|labels|content|foreground|fg|ink|heading|headline|link|typography|copy)$',
  icon: '^(icon|icons|glyph|glyphs|pictogram|symbol|symbols)$',
  bg: '^(bg|background|backgrounds|surface|surfaces|canvas|page|fill|fills|container|layer|backdrop)$',
};

/** Words that name a generic background: "on-surface" means plain default text, not a context. */
const GENERIC_BG = new Set(['bg', 'background', 'backgrounds', 'surface', 'surfaces', 'canvas', 'page', 'default', 'base', 'color', 'colour', 'colors', 'colours']);

const COLLECTION_PRIMITIVE = /(global|primitive|core|base|palette|foundation|raw|option|reference|ref|tokens?$)/i;

/** "color/text/onPrimary-Strong" → [["color"], ["text"], ["on","primary","strong"]] */
export function segments(name: string): string[][] {
  return name.split('/').map((seg) =>
    seg
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
      .map((t) => (t === 'inverted' ? 'inverse' : t)),
  ).filter((s) => s.length);
}

const tokensOf = (name: string) => segments(name).flat();

function compile(src: string, fallback: string): RegExp {
  try {
    return new RegExp(src || fallback, 'i');
  } catch {
    return new RegExp(fallback, 'i');
  }
}

/** Role from the first path segment containing a role word; "on-x" without one means text. */
export function colorRole(name: string, patterns: RolePatterns = DEFAULT_ROLE_PATTERNS): ColorRole {
  const icon = compile(patterns.icon, DEFAULT_ROLE_PATTERNS.icon);
  const textRe = compile(patterns.text, DEFAULT_ROLE_PATTERNS.text);
  const bg = compile(patterns.bg, DEFAULT_ROLE_PATTERNS.bg);
  for (const seg of segments(name)) {
    for (const t of seg) {
      if (icon.test(t)) return 'icon';
      if (textRe.test(t)) return 'text';
      if (bg.test(t)) return 'bg';
    }
  }
  if (onContext(name)) return 'text';
  return 'other';
}

/** Context words a text/icon token sits on, or null for "default" text. */
export function onContext(name: string): string[] | null {
  for (const seg of segments(name)) {
    const i = seg.indexOf('on');
    if (i >= 0 && i < seg.length - 1) {
      const ctx = seg.slice(i + 1).filter((t) => !GENERIC_BG.has(t));
      return ctx.length ? ctx : null;
    }
  }
  if (tokensOf(name).includes('inverse')) return ['inverse'];
  return null;
}

/** WCAG treats disabled controls as exempt from contrast requirements. */
export function isExempt(name: string): boolean {
  const t = tokensOf(name);
  return t.includes('disabled') || t.includes('decorative');
}

export interface Pairing {
  bgs: string[];
  how: 'context' | 'default' | 'all';
}

/**
 * For each text/icon name, the background names to check it against.
 * `others` are colours that are neither text/icon nor background (e.g. "brand/primary");
 * they can still be the context of an on-* token.
 */
export function pairBackgrounds(fgNames: string[], bgNames: string[], others: string[] = []): Map<string, Pairing> {
  const bgTokens = new Map([...bgNames, ...others].map((n) => [n, new Set(tokensOf(n))]));
  const matches = (ctx: string[], pool: string[]) => pool.filter((n) => ctx.every((t) => bgTokens.get(n)!.has(t)));
  const contextBgs = new Set<string>();
  const ctxOf = new Map<string, string[] | null>();
  for (const fg of fgNames) {
    const ctx = onContext(fg);
    ctxOf.set(fg, ctx);
    if (!ctx) continue;
    let m = matches(ctx, bgNames);
    if (!m.length) m = matches(ctx, others);
    m.forEach((n) => contextBgs.add(n));
  }
  const defaults = bgNames.filter((n) => !contextBgs.has(n));
  const out = new Map<string, Pairing>();
  for (const fg of fgNames) {
    const ctx = ctxOf.get(fg);
    if (ctx) {
      let m = matches(ctx, bgNames);
      if (!m.length) m = matches(ctx, others);
      if (!m.length && ctx.length > 1) m = bgNames.filter((n) => ctx.some((t) => bgTokens.get(n)!.has(t)));
      if (m.length) { out.set(fg, { bgs: m, how: 'context' }); continue; }
    } else if (defaults.length) {
      out.set(fg, { bgs: defaults, how: 'default' });
      continue;
    }
    out.set(fg, { bgs: bgNames, how: 'all' });
  }
  return out;
}

/**
 * Whether a collection should get accessibility checks by default: semantic collections with
 * text/icon and background tokens do; global / primitive palettes do not.
 */
export function defaultA11y(collectionName: string, colorNames: string[], patterns: RolePatterns = DEFAULT_ROLE_PATTERNS): boolean {
  if (COLLECTION_PRIMITIVE.test(collectionName)) return false;
  const roles = colorNames.map((n) => colorRole(n, patterns));
  return roles.some((r) => r === 'text' || r === 'icon') && roles.includes('bg');
}

/** Pass/fail rule for one pair. Text: WCAG 1.4.3 (4.5:1). Icons: WCAG 1.4.11 non-text (3:1). */
export function requirement(role: 'text' | 'icon'): { min: number; label: string } {
  return role === 'icon' ? { min: 3, label: 'icon ≥ 3:1 (WCAG 1.4.11)' } : { min: 4.5, label: 'text ≥ 4.5:1 AA (WCAG 1.4.3)' };
}
