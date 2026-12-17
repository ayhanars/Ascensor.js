// Decides which colour tokens are text, icons, backgrounds or borders, and which backgrounds
// each text/icon token is really used on. Pure functions of token names, so they are unit-tested.
//
// A name is reduced to its *qualifiers*: the words left after removing role words (text, icon,
// background, border…), filler (color, colours…), states (hover, pressed, active…) and "inverse".
// Example: "Background Colours/color-background-button-primary-pressed-inverse"
//   role: background · qualifiers: button, primary · state: pressed · inverse: yes
//
// A text or icon colour is checked only on backgrounds that match it:
//  • same inverse flag (inverse text only on inverse backgrounds and vice versa);
//  • same state when the text names one ("…-disabled" on "…-disabled"); otherwise any state
//    except disabled (button text is checked on the button's default, hover and pressed fills);
//  • "on-x" names (text/on-brand): only backgrounds named x;
//  • component names (text-button-primary): only backgrounds of that component and variant
//    (background-button-primary, …-pressed), never other components;
//  • plain text (text-default, text-subtle, text-success): the generic surfaces (surface, page,
//    canvas, default…) plus backgrounds with exactly the same qualifiers (background-success).
// Anything else stays unpaired and is listed, instead of being scored against every background.

export type ColorRole = 'text' | 'icon' | 'bg' | 'border' | 'other';

export interface RolePatterns {
  text: string;
  icon: string;
  bg: string;
  border: string;
}

export const DEFAULT_ROLE_PATTERNS: RolePatterns = {
  text: '^(text|txt|label|labels|content|foreground|fg|ink|heading|headline|link|typography|copy|font)$',
  icon: '^(icon|icons|glyph|glyphs|pictogram|symbol|symbols|iconography)$',
  bg: '^(bg|background|backgrounds|surface|surfaces|canvas|page|fill|fills|container|backdrop)$',
  border: '^(border|borders|stroke|strokes|outline|outlines|divider|dividers|separator|separators|line|lines|ring|focus-ring)$',
};

const FILLER = new Set(['color', 'colour', 'colors', 'colours', 'clr', 'col', 'token', 'tokens', 'semantic', 'sys', 'ref', 'theme', 'on']);
const STATES = new Set(['hover', 'hovered', 'pressed', 'press', 'active', 'inactive', 'focus', 'focused', 'selected', 'unselected',
  'checked', 'unchecked', 'visited', 'enabled', 'rest', 'disabled', 'dragged', 'drag', 'open', 'closed', 'expanded', 'collapsed', 'on-state', 'off']);
/** words a generic surface may carry */
const GENERIC = new Set(['default', 'surface', 'page', 'canvas', 'base', 'app', 'body', 'main', 'neutral', 'level', 'layer', 'elevated',
  'raised', 'sunken', 'plain', 'standard', 'screen', 'primary', 'secondary', 'tertiary', 'quaternary', 'subtle', 'weak', 'strong',
  'low', 'high', 'medium', 'lowest', 'highest', 'dim', 'bright', 'background', 'container', 'overlay', 'scrim', 'backdrop']);
/** intent / emphasis words of text and icons that still sit on generic surfaces */
const EMPHASIS = new Set(['primary', 'secondary', 'tertiary', 'subtle', 'strong', 'muted', 'weak', 'default', 'link', 'placeholder',
  'helper', 'hint', 'caption', 'heading', 'headline', 'title', 'label', 'body', 'success', 'error', 'danger', 'warning', 'info',
  'information', 'positive', 'negative', 'critical', 'brand', 'accent', 'highlight', 'emphasis', 'high', 'low', 'medium', 'bold',
  'attention', 'notice', 'interactive', 'contrast', 'neutral', 'quaternary', 'light', 'regular', 'main', 'base']);

/** what "on-x" may name without meaning a specific background: on-surface = plain text */
const SURFACE_WORDS = new Set(['surface', 'background', 'bg', 'page', 'canvas', 'default', 'base', 'container', 'app', 'body']);

/** Turns "Border Colours/color-borderActive-inverted" into words: border, colour, color, border, active, inverse. */
export function segments(name: string): string[][] {
  return name.split('/').map((seg) =>
    seg
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
      .map(normalise),
  ).filter((s) => s.length);
}

function normalise(t: string): string {
  if (t === 'inverted' || t === 'invert') return 'inverse';
  if (t === 'colours' || t === 'colors') return t;
  // simple singular so "surfaces"/"surface" and "controls"/"control" match each other
  if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss') && !/^\d+s$/.test(t)) return t.slice(0, -1);
  return t;
}

const words = (name: string) => segments(name).flat();

function compile(src: string, fallback: string): RegExp {
  try {
    return new RegExp(src || fallback, 'i');
  } catch {
    return new RegExp(fallback, 'i');
  }
}

interface Compiled { text: RegExp; icon: RegExp; bg: RegExp; border: RegExp }
const cache = new Map<string, Compiled>();
function compiled(p: RolePatterns): Compiled {
  const key = JSON.stringify(p);
  let c = cache.get(key);
  if (!c) {
    const d = DEFAULT_ROLE_PATTERNS;
    c = { text: compile(p.text, d.text), icon: compile(p.icon, d.icon), bg: compile(p.bg, d.bg), border: compile(p.border ?? d.border, d.border) };
    cache.set(key, c);
  }
  return c;
}

/** Tests the word as written and in singular/plural form, so patterns may use either. */
const hit = (re: RegExp, t: string) => re.test(t) || re.test(`${t}s`);

/**
 * Role from the first role word, reading the path from its first segment: "color/icon/surface"
 * is an icon colour, "Border Colours/color-border-active-inverse" a border. A name containing
 * "inverse" is not text unless it says so. "on-x" without a role word counts as text.
 */
export function colorRole(name: string, patterns: RolePatterns = DEFAULT_ROLE_PATTERNS): ColorRole {
  const c = compiled(patterns);
  const segs = segments(name);
  for (const seg of segs) {
    for (const t of seg) {
      if (hit(c.icon, t)) return 'icon';
      if (hit(c.border, t)) return 'border';
      if (hit(c.text, t)) return 'text';
      if (hit(c.bg, t)) return 'bg';
    }
  }
  if (onContext(name)) return 'text';
  return 'other';
}

/** Words after "on" ("text/on-brand-strong" → brand, strong), or null. */
export function onContext(name: string): string[] | null {
  for (const seg of segments(name)) {
    const i = seg.indexOf('on');
    if (i >= 0 && i < seg.length - 1) {
      const ctx = seg.slice(i + 1).filter((t) => !SURFACE_WORDS.has(t) && !FILLER.has(t) && t !== 'inverse');
      return ctx.length ? ctx : null;
    }
  }
  return null;
}

export interface Parsed {
  qualifiers: Set<string>;
  states: Set<string>;
  inverse: boolean;
  context: string[] | null;
}

export function parseName(name: string, patterns: RolePatterns = DEFAULT_ROLE_PATTERNS): Parsed {
  const c = compiled(patterns);
  const qualifiers = new Set<string>();
  const states = new Set<string>();
  let inverse = false;
  for (const t of words(name)) {
    if (t === 'inverse') { inverse = true; continue; }
    if (FILLER.has(t)) continue;
    if (STATES.has(t)) { states.add(t); continue; }
    if (hit(c.text, t) || hit(c.icon, t) || hit(c.bg, t) || hit(c.border, t)) continue;
    if (/^\d+$/.test(t)) continue; // surface-01, level 2
    qualifiers.add(t);
  }
  return { qualifiers, states, inverse, context: onContext(name) };
}

/** WCAG treats disabled controls and pure decoration as exempt from contrast requirements. */
export function isExempt(name: string): boolean {
  const t = words(name);
  return t.includes('disabled') || t.includes('decorative');
}

export type PairHow = 'context' | 'component' | 'generic' | 'none';

export interface Pairing {
  bgs: string[];
  how: PairHow;
  /** the qualifiers that drove the match, for explaining it on the canvas */
  matchedOn: string[];
}

const subset = (a: Set<string>, b: Set<string>) => [...a].every((x) => b.has(x));
const setEq = (a: Set<string>, b: Set<string>) => a.size === b.size && subset(a, b);

/**
 * For each text/icon name, the background names it is really used on.
 * `others` are colours that are neither role (e.g. Material-style "primary"); they can only be
 * the target of an "on-x" token.
 */
export function pairBackgrounds(fgNames: string[], bgNames: string[], others: string[] = [], patterns: RolePatterns = DEFAULT_ROLE_PATTERNS): Map<string, Pairing> {
  const parsedBg = new Map([...bgNames, ...others].map((n) => [n, parseName(n, patterns)]));
  const out = new Map<string, Pairing>();
  for (const fg of fgNames) {
    const f = parseName(fg, patterns);
    const strict = pairOne(fg, f, true);
    // A state with no background of the same state (text-disabled, text-controls-active):
    // fall back to that component's other fills rather than leaving it unchecked.
    out.set(fg, strict.how === 'none' && f.states.size ? pairOne(fg, f, false) : strict);
  }
  return out;

  function pairOne(fg: string, f: Parsed, strictStates: boolean): Pairing {
    const stateOk = (b: Parsed) => (strictStates && f.states.size ? setEq(f.states, b.states) : !b.states.has('disabled') || f.states.has('disabled'));
    const base = (pool: string[]) => pool.filter((n) => {
      const b = parsedBg.get(n)!;
      return b.inverse === f.inverse && stateOk(b);
    });

    if (f.context) {
      const ctx = new Set(f.context);
      let m = base(bgNames).filter((n) => subset(ctx, parsedBg.get(n)!.qualifiers));
      if (!m.length) m = base(others).filter((n) => subset(ctx, parsedBg.get(n)!.qualifiers));
      // inverse "on-x" tokens may target a non-inverse fill of x, e.g. Material "on-primary"
      if (!m.length) m = [...bgNames, ...others].filter((n) => subset(ctx, parsedBg.get(n)!.qualifiers) && stateOk(parsedBg.get(n)!));
      return { bgs: m, how: m.length ? 'context' : 'none', matchedOn: f.context };
    }

    const component = [...f.qualifiers].filter((q) => !EMPHASIS.has(q) && !GENERIC.has(q));
    if (component.length) {
      // same component and variant; the background may only add generic words
      const m = base(bgNames).filter((n) => {
        const b = parsedBg.get(n)!.qualifiers;
        return subset(f.qualifiers, b) && [...b].every((q) => f.qualifiers.has(q) || GENERIC.has(q));
      });
      return { bgs: m, how: m.length ? 'component' : 'none', matchedOn: [...f.qualifiers] };
    }

    // plain text: generic surfaces, plus backgrounds carrying exactly the same intent words
    const intent = new Set([...f.qualifiers].filter((q) => !GENERIC.has(q)));
    const m = base(bgNames).filter((n) => {
      const b = parsedBg.get(n)!.qualifiers;
      const generic = [...b].every((q) => GENERIC.has(q));
      return generic || (intent.size > 0 && setEq(intent, new Set([...b].filter((q) => !GENERIC.has(q)))));
    });
    return { bgs: m, how: m.length ? 'generic' : 'none', matchedOn: [...intent] };
  }
}

/**
 * Whether a collection should get accessibility checks by default: semantic collections with
 * text/icon and background tokens do; global / primitive palettes do not.
 */
const COLLECTION_PRIMITIVE = /(global|primitive|core|palette|foundation|raw|option|reference|^ref\b)/i;
export function defaultA11y(collectionName: string, colorNames: string[], patterns: RolePatterns = DEFAULT_ROLE_PATTERNS): boolean {
  if (COLLECTION_PRIMITIVE.test(collectionName)) return false;
  const roles = colorNames.map((n) => colorRole(n, patterns));
  return roles.some((r) => r === 'text' || r === 'icon') && roles.includes('bg');
}

/** Pass/fail rule for one pair. Text: WCAG 1.4.3 (4.5:1). Icons: WCAG 1.4.11 non-text (3:1). */
export function requirement(role: 'text' | 'icon'): { min: number; label: string } {
  return role === 'icon' ? { min: 3, label: 'icon ≥ 3:1 (WCAG 1.4.11)' } : { min: 4.5, label: 'text ≥ 4.5:1 AA (WCAG 1.4.3)' };
}

export function describeHow(p: Pairing): string {
  switch (p.how) {
    case 'context': return `its own background (on ${p.matchedOn.join(' ')})`;
    case 'component': return `same component (${p.matchedOn.join(' ')})`;
    case 'generic': return p.matchedOn.length ? `surfaces and ${p.matchedOn.join(' ')} backgrounds` : 'generic surfaces';
    case 'none': return 'no background named like it';
  }
}
