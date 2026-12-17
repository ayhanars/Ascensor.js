// Small layer-building helpers around the Figma plugin API.
import { parseHex, type RGBA01 } from '../lib/color';

export const INK = parseHex('#111827')!;
export const MUTED = parseHex('#6B7280')!;
export const FAINT = parseHex('#9CA3AF')!;
export const BORDER = parseHex('#E5E7EB')!;
export const SURFACE = parseHex('#F9FAFB')!;
export const SURFACE_2 = parseHex('#F3F4F6')!;
export const PAGE_BG = parseHex('#FFFFFF')!;
export const ACCENT = parseHex('#2563EB')!;
export const TRANSPARENT_STROKE: RGBA01 = { r: 0, g: 0, b: 0, a: 0.1 };

export const LEVEL_COLORS = {
  AAA: parseHex('#15803D')!,
  AA: parseHex('#16A34A')!,
  AA18: parseHex('#D97706')!,
  FAIL: parseHex('#DC2626')!,
  APCA: parseHex('#374151')!,
};

export type Weight = 'Regular' | 'Medium' | 'Semi Bold' | 'Bold';

export const FONTS: Record<Weight, FontName> = {
  Regular: { family: 'Inter', style: 'Regular' },
  Medium: { family: 'Inter', style: 'Medium' },
  'Semi Bold': { family: 'Inter', style: 'Semi Bold' },
  Bold: { family: 'Inter', style: 'Bold' },
};
export let MONO: FontName = { family: 'Roboto Mono', style: 'Regular' };

export async function loadBaseFonts(warnings: string[]): Promise<void> {
  for (const key of Object.keys(FONTS) as Weight[]) {
    try {
      await figma.loadFontAsync(FONTS[key]);
    } catch {
      warnings.push(`Could not load Inter ${key}; falling back to Inter Regular.`);
      FONTS[key] = FONTS.Regular;
      await figma.loadFontAsync(FONTS.Regular);
    }
  }
  try {
    await figma.loadFontAsync(MONO);
  } catch {
    warnings.push('Roboto Mono is not available; using Inter for values.');
    MONO = FONTS.Regular;
  }
}

export function solid(c: RGBA01): SolidPaint {
  return { type: 'SOLID', color: { r: c.r, g: c.g, b: c.b }, opacity: c.a };
}

export interface FrameOpts {
  dir?: 'HORIZONTAL' | 'VERTICAL' | 'NONE';
  gap?: number;
  padding?: number | [number, number] | [number, number, number, number];
  fill?: RGBA01 | null;
  radius?: number;
  stroke?: RGBA01 | null;
  strokeWeight?: number;
  /** main axis alignment */
  align?: 'MIN' | 'CENTER' | 'MAX' | 'SPACE_BETWEEN';
  /** cross axis alignment */
  crossAlign?: 'MIN' | 'CENTER' | 'MAX' | 'BASELINE';
  wrap?: boolean;
  clip?: boolean;
}

/** Number of layers created since the last reset; reported in progress messages. */
export const created = { count: 0 };

export function frame(name: string, o: FrameOpts = {}): FrameNode {
  const f = figma.createFrame();
  created.count++;
  f.name = name;
  const dir = o.dir ?? 'VERTICAL';
  f.layoutMode = dir === 'NONE' ? 'NONE' : dir;
  if (dir !== 'NONE') {
    f.primaryAxisSizingMode = 'AUTO';
    f.counterAxisSizingMode = 'AUTO';
    f.itemSpacing = o.gap ?? 0;
    const p = o.padding ?? 0;
    const [t, r, b, l] = typeof p === 'number' ? [p, p, p, p] : p.length === 2 ? [p[0], p[1], p[0], p[1]] : p;
    f.paddingTop = t; f.paddingRight = r; f.paddingBottom = b; f.paddingLeft = l;
    f.primaryAxisAlignItems = o.align ?? 'MIN';
    f.counterAxisAlignItems = o.crossAlign ?? 'MIN';
    if (o.wrap) f.layoutWrap = 'WRAP';
  }
  f.fills = o.fill ? [solid(o.fill)] : [];
  if (o.radius) f.cornerRadius = o.radius;
  if (o.stroke) {
    f.strokes = [solid(o.stroke)];
    f.strokeWeight = o.strokeWeight ?? 1;
    f.strokeAlign = 'INSIDE';
  }
  f.clipsContent = o.clip ?? false;
  return f;
}

export type Size = number | 'FILL' | 'HUG';

/**
 * Appends `child` to `parent` and then applies auto-layout sizing. Sizing must be set after
 * appending because FILL is only valid inside an auto-layout parent.
 */
export function add<T extends SceneNode>(parent: FrameNode, child: T, w?: Size, h?: Size): T {
  parent.appendChild(child);
  const c = child as unknown as FrameNode; // layoutSizing* exist on auto-layout children
  if (typeof w === 'number') {
    c.resize(w, Math.max(0.01, c.height));
    c.layoutSizingHorizontal = 'FIXED';
  } else if (w) {
    c.layoutSizingHorizontal = w;
  }
  if (typeof h === 'number') {
    c.resize(Math.max(0.01, c.width), h);
    c.layoutSizingVertical = 'FIXED';
  } else if (h) {
    c.layoutSizingVertical = h;
  }
  if (child.type === 'TEXT') {
    const t = child as TextNode;
    if (w !== undefined && w !== 'HUG') t.textAutoResize = 'HEIGHT';
  }
  return child;
}

export interface TextOpts {
  weight?: Weight;
  mono?: boolean;
  size?: number;
  color?: RGBA01;
  lineHeight?: number;
  align?: 'LEFT' | 'CENTER' | 'RIGHT';
  upper?: boolean;
  opacity?: number;
}

export function text(str: string, o: TextOpts = {}): TextNode {
  const t = figma.createText();
  created.count++;
  t.fontName = o.mono ? MONO : FONTS[o.weight ?? 'Regular'];
  t.characters = str.length ? str : ' ';
  t.fontSize = o.size ?? 12;
  t.fills = [solid(o.color ?? INK)];
  t.textAutoResize = 'WIDTH_AND_HEIGHT';
  if (o.lineHeight) t.lineHeight = { value: o.lineHeight, unit: 'PIXELS' };
  if (o.align) t.textAlignHorizontal = o.align;
  if (o.upper) t.textCase = 'UPPER';
  if (o.opacity !== undefined) t.opacity = o.opacity;
  t.name = str.slice(0, 40) || 'text';
  return t;
}

/** Small rounded label, e.g. a WCAG badge or a brand tag. */
export function pill(label: string, bg: RGBA01, fg: RGBA01, o: { size?: number; weight?: Weight; mono?: boolean } = {}): FrameNode {
  const p = frame(label, { dir: 'HORIZONTAL', padding: [2, 6], radius: 4, fill: bg, crossAlign: 'CENTER', gap: 4 });
  add(p, text(label, { size: o.size ?? 10, weight: o.weight ?? 'Medium', color: fg, mono: o.mono }));
  return p;
}

export function divider(parent: FrameNode, color: RGBA01 = BORDER): FrameNode {
  const d = frame('divider', { fill: color });
  add(parent, d, 'FILL', 1);
  return d;
}

export function swatch(name: string, color: RGBA01 | null, w: Size, h: number, radius = 6): FrameNode {
  const s = frame(name, { dir: 'NONE', radius, stroke: TRANSPARENT_STROKE });
  // A null colour (unresolvable alias) renders as a faint red hatch stand-in.
  s.fills = [solid(color ?? { r: 0.99, g: 0.9, b: 0.9, a: 1 })];
  s.resize(typeof w === 'number' ? w : h, h);
  return s;
}

/** Yields to the event loop so the UI can repaint progress. */
export const tick = () => new Promise<void>((r) => setTimeout(r, 0));
