import {
  apcaContrast, apcaLevel, composite, parseHex, readableTextOn, requiredContrastFor,
  toHex, wcagContrast, wcagLevel, wcagLevelLabel, WHITE, type RGBA01,
} from '../lib/color';
import {
  assignBrands, classifyNumber, detectBrand, formatNumber, naturalCompare, numberCategoryLabel, splitPath,
  type BrandSpec, type NumberCategory,
} from '../lib/classify';
import { colorRole, describeHow, isExempt, pairBackgrounds, requirement, type ColorRole, type Pairing } from '../lib/roles';
import type { Config } from '../lib/types';
import { isColorValue, Resolver, toRGBA01, type Resolved } from './resolve';
import {
  ACCENT, add, BORDER, FAINT, frame, INK, LEVEL_COLORS, MUTED, PAGE_BG, pill, solid, SURFACE, SURFACE_2,
  swatch, text,
} from './nodes';
import { CancelledError, withTimeout, type Progress } from './progress';
import {
  backgroundColor, pairsFor, scoredPairsFor, stackLabel, usageRequirement, whereLabel, type UsageContext,
} from './usage-pairs';
import type { UsagePair } from '../lib/usage';

export const PLUGIN_DATA_KEY = 'figma-variables-printer';

export interface ModeInfo {
  modeId: string;
  name: string;
  brand: BrandSpec | null;
}

export interface CollectionData {
  collection: VariableCollection;
  variables: Variable[];
  modes: ModeInfo[];
  brand: BrandSpec | null;
  isLibrary: boolean;
  libraryName?: string;
  /** run accessibility checks on this collection's text and icon colours */
  a11y: boolean;
}

export interface RenderInput {
  config: Config;
  fileName: string;
  collections: CollectionData[];
  textStyles: TextStyle[];
  effectStyles: EffectStyle[];
  paintStyles: PaintStyle[];
  resolver: Resolver;
  warnings: string[];
  progress: Progress;
  /** combinations found by scanning layers; null = guess pairs from token names */
  usage: UsageContext | null;
}

export interface RenderResult {
  frames: FrameNode[];
  checks: number;
  failures: number;
}

/** Relative cost of each unit of work, used to make the progress bar move evenly. */
const W = { color: 3, cell: 1, matrixCell: 1, text: 4, effect: 3, paint: 2 };

const NAME_W = 280;
type PrintableType = 'COLOR' | 'FLOAT' | 'STRING' | 'BOOLEAN';
const COL_W: Record<PrintableType, number> = { COLOR: 300, FLOAT: 220, STRING: 240, BOOLEAN: 140 };
const PASS = LEVEL_COLORS.AA;

// ---------------------------------------------------------------------------
// Accessibility model for one collection (or for the colour styles)
// ---------------------------------------------------------------------------
interface Stats {
  checks: number;
  pass: number;
  fail: number;
  exempt: number;
  failByMode: Map<string, number>;
}
const newStats = (): Stats => ({ checks: 0, pass: 0, fail: 0, exempt: 0, failByMode: new Map() });

interface A11yModel<T> {
  role: Map<T, ColorRole>;
  pairs: Map<T, { bgs: T[]; how: Pairing['how']; text: string }>;
  /** how many text/icon tokens are checked against each background */
  usedBy: Map<T, number>;
}

/** Builds roles and pairings from names; works for variables and for paint styles alike. */
function buildModel<T>(items: T[], nameOf: (t: T) => string, config: Config): A11yModel<T> {
  const role = new Map<T, ColorRole>();
  for (const it of items) role.set(it, colorRole(nameOf(it), config.roles));
  const byName = new Map(items.map((it) => [nameOf(it), it]));
  const fgs = items.filter((it) => role.get(it) === 'text' || role.get(it) === 'icon').map(nameOf);
  const bgs = items.filter((it) => role.get(it) === 'bg').map(nameOf);
  const others = items.filter((it) => role.get(it) === 'other').map(nameOf);
  const pairs = new Map<T, { bgs: T[]; how: Pairing['how']; text: string }>();
  const usedBy = new Map<T, number>();
  for (const [fg, p] of pairBackgrounds(fgs, bgs, others, config.roles)) {
    const list = p.bgs.map((n) => byName.get(n)!).filter(Boolean);
    pairs.set(byName.get(fg)!, { bgs: list, how: p.how, text: describeHow(p) });
    for (const b of list) usedBy.set(b, (usedBy.get(b) ?? 0) + 1);
  }
  return { role, pairs, usedBy };
}

function roleLabel(r: ColorRole): string {
  return r === 'text' ? 'Text' : r === 'icon' ? 'Icon' : r === 'bg' ? 'Background' : r === 'border' ? 'Border' : 'Other';
}
const ROLE_ORDER: ColorRole[] = ['text', 'icon', 'bg', 'border', 'other'];

// ---------------------------------------------------------------------------
// Public entry: one frame per section, laid out side by side by the caller
// ---------------------------------------------------------------------------
export async function renderSheet(input: RenderInput): Promise<RenderResult> {
  const { config, collections, warnings, progress } = input;
  topFrames = [];
  const frames: FrameNode[] = [];
  const total = newStats();

  /** Runs one section; a failure becomes a red frame and a warning instead of ending the run. */
  const section = async (label: string, fn: () => Promise<FrameNode | { frame: FrameNode; stats: Stats }>) => {
    const before = topFrames.length;
    try {
      const r = await fn();
      if ('stats' in r) { frames.push(r.frame); mergeStats(total, r.stats); } else frames.push(r);
    } catch (e) {
      if (e instanceof CancelledError) throw e;
      for (const f of topFrames.splice(before)) f.remove();
      const msg = errorText(e);
      console.error(`[Variables Printer] ${label} failed:`, e);
      warnings.push(`${label} could not be printed: ${msg}`);
      frames.push(errorFrame(input, label, `${msg}${e instanceof Error && e.stack ? `\n\n${e.stack.split('\n').slice(0, 6).join('\n')}` : ''}`));
    }
  };

  try {
    let textPlan: TextStylePlan | null = null;
    if (config.sections.textStyles && input.textStyles.length) {
      try {
        textPlan = await planTextStyles(input);
      } catch (e) {
        if (e instanceof CancelledError) throw e;
        console.error('[Variables Printer] preparing text styles failed:', e);
        warnings.push(`Preparing text styles failed (${errorText(e)}); they are shown in their default mode only.`);
        textPlan = { collection: null, modes: [], unavailableFamilies: new Set() };
      }
    }
    progress.setTotal(planUnits(input, textPlan));
    await section('Overview', async () => { await progress.phaseStart('Overview'); return renderOverview(input); });
    for (const data of collections) await section(`Collection "${data.collection.name}"`, () => renderCollection(data, input));
    if (textPlan) { const plan = textPlan; await section('Text styles', () => renderTextStyles(input, plan)); }
    if (config.sections.effectStyles && input.effectStyles.length) await section('Effect styles', () => renderEffectStyles(input));
    if (config.sections.paintStyles && input.paintStyles.length) await section('Colour styles', () => renderPaintStyles(input));
  } catch (e) {
    // Cancelled: never leave half-built frames on the canvas.
    for (const f of topFrames) f.remove();
    topFrames = [];
    throw e;
  }
  if (!collections.length && !input.textStyles.length && !input.effectStyles.length && !input.paintStyles.length) {
    warnings.push('Nothing selected to print.');
  }
  return { frames, checks: total.checks, failures: total.fail };
}

function mergeStats(into: Stats, s: Stats): void {
  into.checks += s.checks; into.pass += s.pass; into.fail += s.fail; into.exempt += s.exempt;
}

/** Total work units of a run, computed up front so the bar shows a true percentage. */
function planUnits(input: RenderInput, textPlan: TextStylePlan | null): number {
  const { sections } = input.config;
  let total = 0;
  for (const data of input.collections) {
    const m = data.modes.length;
    for (const v of data.variables) {
      if (v.resolvedType === 'COLOR' && sections.colors) total += W.color * m;
      else if (v.resolvedType === 'FLOAT' && sections.numbers) total += W.cell * m;
      else if (v.resolvedType === 'STRING' && sections.strings) total += W.cell * m;
      else if (v.resolvedType === 'BOOLEAN' && sections.booleans) total += W.cell * m;
    }
    if (sections.contrastMatrix && data.a11y) {
      const ax = matrixAxes(data.variables.filter((v) => v.resolvedType === 'COLOR'), input.config);
      if (ax.fgs.length && ax.bgs.length) total += ax.fgs.length * ax.bgs.length * m * W.matrixCell;
    }
  }
  if (textPlan) total += input.textStyles.length * W.text * Math.max(1, textPlan.modes.length);
  if (sections.effectStyles) total += input.effectStyles.length * W.effect;
  if (sections.paintStyles) total += input.paintStyles.length * W.paint;
  return total;
}

/** Every top-level frame created in the current run, so failed or cancelled work can be removed. */
let topFrames: FrameNode[] = [];

function topFrame(input: RenderInput, section: string): FrameNode {
  const f = frame(`${input.config.title || 'Tokens'} · ${section}`, { dir: 'VERTICAL', gap: 40, padding: 64, fill: PAGE_BG });
  f.setPluginData(PLUGIN_DATA_KEY, '1');
  topFrames.push(f);
  return f;
}

export function errorText(e: unknown): string {
  if (e instanceof Error) return e.message || e.name;
  if (typeof e === 'string') return e;
  try { return JSON.stringify(e); } catch { return String(e); }
}

/** A red frame standing in for a section that failed, so the rest of the run still lands. */
function errorFrame(input: RenderInput, label: string, message: string): FrameNode {
  const f = topFrame(input, `${label} (failed)`);
  add(f, text(`${label} could not be printed`, { weight: 'Bold', size: 24, color: LEVEL_COLORS.FAIL }));
  add(f, text(message, { size: 13, mono: true }), 640);
  add(f, text('Everything else was printed. Send this message to whoever maintains the plugin.', { size: 12, color: MUTED }), 640);
  return f;
}

// ---------------------------------------------------------------------------
// Overview frame: title, brands, how to read the accessibility results
// ---------------------------------------------------------------------------
function renderOverview(input: RenderInput): FrameNode {
  const { config, collections } = input;
  const root = topFrame(input, 'Overview');
  const header = add(root, frame('Header', { gap: 16 }), 'HUG');
  add(header, text(config.title || 'Variables', { weight: 'Bold', size: 32 }));
  const varCount = collections.reduce((n, c) => n + c.variables.length, 0);
  const meta = `${input.fileName} · generated ${new Date().toISOString().slice(0, 10)} · ${collections.length} collection${collections.length === 1 ? '' : 's'} · ${varCount} variables · ${input.textStyles.length} text styles · ${input.effectStyles.length} effect styles`;
  add(header, text(meta, { size: 13, color: MUTED }), 640);

  const brandsSeen = new Map<string, BrandSpec>();
  for (const c of collections) {
    if (c.brand) brandsSeen.set(c.brand.name, c.brand);
    for (const m of c.modes) if (m.brand) brandsSeen.set(m.brand.name, m.brand);
  }
  if (brandsSeen.size) {
    const row = add(header, frame('Brands', { dir: 'HORIZONTAL', gap: 8, crossAlign: 'CENTER' }));
    add(row, text('Brands', { size: 11, weight: 'Semi Bold', color: MUTED, upper: true }));
    for (const b of brandsSeen.values()) add(row, brandPill(b, 12));
  }

  const toc = add(root, frame('Contents', { gap: 6 }), 'HUG');
  add(toc, text('Frames on this page', { size: 11, weight: 'Semi Bold', color: MUTED, upper: true }));
  for (const c of collections) {
    const line = add(toc, frame(c.collection.name, { dir: 'HORIZONTAL', gap: 8, crossAlign: 'CENTER' }));
    add(line, text(c.collection.name, { size: 13, weight: 'Medium' }));
    add(line, text(`${c.variables.length} variables · ${c.modes.map((m) => m.name).join(', ')}`, { size: 12, color: MUTED }));
    add(line, pill(c.a11y ? 'accessibility checked' : 'no accessibility check', c.a11y ? PASS : SURFACE_2, c.a11y ? WHITE : MUTED));
  }

  const W_TEXT = 760;
  const sectionTitle = (parent: FrameNode, title: string, intro?: string) => {
    add(parent, text(title, { size: 18, weight: 'Semi Bold' }));
    if (intro) add(parent, text(intro, { size: 12, color: MUTED, lineHeight: 18 }), 'FILL');
  };

  // 1 · How to read the sheet
  const read = add(root, frame('How to read this sheet', { gap: 10 }), W_TEXT);
  sectionTitle(read, 'How to read this sheet');
  const steps = [
    'Every variable collection has its own frame, to the right of this one. Text styles, effect styles and colour styles follow.',
    'In a collection, each row is a token and each column is a mode. The coloured band above the columns shows which brand a mode belongs to.',
    'A colour cell shows, from top to bottom: the swatch, the token it links to (↳), the hex value, and then the contrast checks.',
    'Each contrast check is one line: a preview of the real combination, the background it was found on, where it is used, the result and the APCA Lc value.',
    'Checks are sorted with failures first, then from the lowest contrast to the highest.',
  ];
  steps.forEach((t, k) => add(read, text(`${k + 1}.  ${t}`, { size: 12, color: INK, lineHeight: 18 }), 'FILL'));

  // 2 · Rules
  const rules = add(root, frame('Accessibility rules', { gap: 10 }), W_TEXT);
  sectionTitle(rules, 'Accessibility rules (WCAG 2.2)', 'The contrast ratio compares the lightness of two colours. It runs from 1:1 (the same colour) to 21:1 (black on white).');
  const rt = add(rules, frame('Rules table', { gap: 0, stroke: BORDER, radius: 8, clip: true }), 'FILL');
  const ruleRows: [string, string, string, string][] = [
    ['What', 'Needs at least', 'Better', 'Rule'],
    ['Text', '4.5 : 1 (AA)', '7 : 1 (AAA)', 'WCAG 1.4.3 and 1.4.6'],
    ['Large text: 24 px and up, or 18.66 px and up in bold', '3 : 1 (AA)', '4.5 : 1 (AAA)', 'WCAG 1.4.3 and 1.4.6'],
    ['Icons and other non-text graphics', '3 : 1', '', 'WCAG 1.4.11'],
    ['Disabled and decorative tokens', 'no minimum', '', 'exempt in WCAG, shown for reference'],
  ];
  ruleRows.forEach((r, k) => {
    const row = tableRow(rt, { header: k === 0 });
    [300, 150, 130, 180].forEach((w, j) => add(cell(row, w, r[j] || '—'), text(r[j], { size: 12, weight: k === 0 ? 'Semi Bold' : 'Regular', color: k === 0 ? MUTED : INK }), 'FILL'));
  });

  // 3 · Where the pairs come from
  const src = add(root, frame('Where the pairs come from', { gap: 8 }), W_TEXT);
  const bullets = input.usage ? [
    `From real layers: ${input.usage.files.length} combination file${input.usage.files.length === 1 ? '' : 's'} (${input.usage.files.map((f) => f.name).join(', ')}), ${input.usage.pairCount} text / icon on background combinations.`,
    'The scan read, for every text and icon layer, the colour variable on it and what is painted behind it: a shape underneath, or the fill of a parent frame.',
    'Each combination is checked in every mode of the collection, so a pair that works in Light but fails in Dark shows up.',
    input.usage.skipRaw ? 'Backgrounds that are only a hex value (no variable) are skipped. A see-through hex layer over a real background is checked on that background.' : 'Backgrounds that are only a hex value (no variable) are checked too; they do not change between modes.',
    'Text and icon colours that no scanned layer uses are listed under "Not checked" at the end of the collection.',
  ] : [
    'Guessed from token names: "text/on-brand" is checked on "bg/brand", "text/inverse" on "bg/inverse", plain text such as "text/default" on the general backgrounds.',
    'For checks based on how the colours are really used, scan the library files in the plugin (Scan library tab) and load the JSON files when printing.',
    'Only semantic collections are checked. Global and primitive tokens have no fixed background, so they are printed without scores.',
  ];
  sectionTitle(src, 'Where the pairs come from');
  for (const t of bullets) add(src, text(`•  ${t}`, { size: 12, color: INK, lineHeight: 18 }), 'FILL');

  // 4 · Glossary: every mark used on the sheet, shown as it appears
  const glo = add(root, frame('What the labels mean', { gap: 10 }), W_TEXT);
  sectionTitle(glo, 'What the labels mean', 'Each label is shown the way it appears on the sheet.');
  const gt = add(glo, frame('Glossary', { gap: 0, stroke: BORDER, radius: 8, clip: true }), 'FILL');
  const SAMPLE_W = 220, EXPLAIN_W = W_TEXT - SAMPLE_W;
  const group = (title: string) => {
    const r = tableRow(gt, { header: true });
    const c = cell(r, W_TEXT, title);
    c.paddingTop = 10; c.paddingBottom = 6;
    add(c, text(title, { size: 10, weight: 'Semi Bold', color: MUTED, upper: true }));
  };
  const entry = (sample: () => SceneNode | SceneNode[], term: string, meaning: string) => {
    const r = tableRow(gt);
    const sc = cell(r, SAMPLE_W, `sample · ${term}`);
    sc.layoutMode = 'HORIZONTAL'; sc.counterAxisAlignItems = 'CENTER'; sc.itemSpacing = 6; sc.layoutWrap = 'WRAP';
    const s = sample();
    for (const n of Array.isArray(s) ? s : [s]) add(sc, n);
    const ec = cell(r, EXPLAIN_W, `meaning · ${term}`);
    add(ec, text(term, { size: 12, weight: 'Semi Bold' }), 'FILL');
    add(ec, text(meaning, { size: 12, color: MUTED, lineHeight: 17 }), 'FILL');
  };
  const lvl = (label: string, c: RGBA01) => pill(label, c, c === SURFACE_2 ? MUTED : WHITE);
  const dark = { r: 0.07, g: 0.07, b: 0.07, a: 1 };
  const light = { r: 1, g: 1, b: 1, a: 1 };

  group('Results for text');
  entry(() => lvl('8.20 · AAA', LEVEL_COLORS.AAA), 'AAA', 'Contrast 7:1 or more. The highest WCAG level for normal text.');
  entry(() => lvl('5.10 · AA', LEVEL_COLORS.AA), 'AA', 'Contrast 4.5:1 or more. The level most guidelines require for normal text.');
  entry(() => lvl('3.54 · AA large', LEVEL_COLORS.AA18), 'AA large', 'Contrast between 3:1 and 4.5:1. Enough for large text only (24 px, or 18.66 px bold), not for normal text.');
  entry(() => [lvl('7.40 · Pass large', PASS), lvl('1.13 · Fail large', LEVEL_COLORS.FAIL)], 'Pass large / Fail large', 'Every use of this pair was large text, so it needs 3:1.');
  entry(() => lvl('2.10 · Fail', LEVEL_COLORS.FAIL), 'Fail', 'Below the minimum for this use: 4.5:1 for normal text, 3:1 for large text and icons.');
  entry(() => lvl('1.60 · exempt', SURFACE_2), 'exempt', 'Disabled or decorative token. WCAG sets no minimum, so it never counts as a failure; the ratio is shown for reference.');
  group('Results for icons');
  entry(() => [lvl('4.20 · Pass', PASS), lvl('2.40 · Fail', LEVEL_COLORS.FAIL)], 'Pass / Fail', 'Icons and other non-text graphics need 3:1 (WCAG 1.4.11). They have no AA / AAA levels.');
  group('Numbers');
  entry(() => text('4.52', { size: 13, weight: 'Semi Bold' }), 'Contrast ratio', 'The WCAG contrast ratio, from 1 (no contrast) to 21 (black on white). Higher is easier to read.');
  entry(() => [text('Lc 76', { size: 10, mono: true, color: MUTED }), text('Lc -83', { size: 10, mono: true, color: MUTED })],
    'Lc (APCA lightness contrast)',
    'A newer way to measure contrast (APCA, planned for WCAG 3). It is informative only and never decides pass or fail here. Positive: dark text on a light background; negative: light text on a dark one. Read the number without its sign: 90 is ideal for body text, 75 the minimum for body text, 60 for large or bold text, 45 for headlines and icons, 30 the minimum for any text. Shown faint when under 45.');
  group('The contrast line');
  entry(() => [pairChip(dark, light, 'text'), pairChip(light, dark, 'text')], 'Aa preview', 'The text colour on its background, as it really looks.');
  entry(() => pairChip(dark, light, 'icon'), 'Dot preview', 'An icon colour on its background.');
  entry(() => text('text 14 px · Card, Button +3', { size: 9, color: FAINT }), 'Where it is used', 'Text or icon, the smallest text size found, and the components the combination was found in. "+3" means three more components.');
  entry(() => text('page (assumed)', { size: 10, color: MUTED }), '(assumed)', 'The layer had nothing painted behind it in its component, so the background chosen in the plugin when scanning (for example color-background-page) was used.');
  entry(() => text('#FFFFFF 15% (no variable) over brand', { size: 10, color: MUTED }), '(no variable) / over', 'A background that is a plain hex value instead of a token. "over" means a see-through layer on top of another background; both are combined for the check.');
  group('Colour cells');
  entry(() => [text('↳ Light / color', { size: 10, color: MUTED }), text('inverse-01', { size: 12, weight: 'Semi Bold' })], '↳ linked token', 'The token this colour links to in this mode (its folder path in grey, its name in bold). Its hex value follows below.');
  entry(() => text('→ opacity/50 (opacity)', { size: 10, color: MUTED }), '→ further links', 'Tokens followed after the first link, up to the final value.');
  entry(() => text('Found 182× · text on 5, icon on 3 backgrounds', { size: 10, color: MUTED }), 'Found …×', 'How often the colour was found in the scanned layers, and on how many different backgrounds as text and as icon.');
  entry(() => text('not found in the scanned files', { size: 10, color: LEVEL_COLORS.AA18 }), 'not found', 'No scanned layer uses this text or icon colour, so it has no checks.');
  entry(() => text('2 on hex-only backgrounds, skipped', { size: 10, color: FAINT }), 'skipped', 'Found only on a plain hex background (often a fill added to make a component visible on the page), so not checked.');
  entry(() => pill('hidden', SURFACE_2, MUTED), 'hidden', 'The token is hidden from publishing in the library.');
  group('Brands and modes');
  entry(() => {
    const out: SceneNode[] = [];
    for (const b of brandsSeen.values()) out.push(brandPill(b, 11));
    if (!out.length) out.push(text('—', { size: 11, color: MUTED }));
    return out;
  }, 'Brand band', 'The band above the mode columns groups the modes by brand. A mode without a brand word in its name gets the fallback brand, unless another brand, both brands or no brand is chosen for it in the plugin.');
  group('Other tokens');
  entry(() => { const bar = frame('bar', { dir: 'NONE', fill: { ...ACCENT, a: 0.85 }, radius: 2 }); bar.resize(64, 8); return bar; }, 'Bar', 'Spacing and size tokens, drawn to scale in pixels.');
  entry(() => { const sq = frame('radius', { dir: 'NONE', fill: SURFACE_2, stroke: { r: 0, g: 0, b: 0, a: 0.25 } }); sq.resize(28, 28); sq.cornerRadius = 8; return sq; }, 'Rounded square', 'Corner radius tokens.');
  entry(() => opacityPreview(0.4), 'Opacity preview', 'A layer at the token\u2019s opacity over a checkerboard and a dark circle, so you can see how much shows through.');

  // 5 · Colour legend
  const legend = add(root, frame('Legend', { dir: 'HORIZONTAL', gap: 24, wrap: true }), W_TEXT);
  const wcag = add(legend, frame('WCAG', { gap: 6 }));
  add(wcag, text('Text (WCAG 2.2 ratio)', { size: 11, weight: 'Semi Bold', color: MUTED, upper: true }));
  const wrow = add(wcag, frame('levels', { dir: 'HORIZONTAL', gap: 6, crossAlign: 'CENTER' }));
  add(wrow, pill('AAA ≥ 7', LEVEL_COLORS.AAA, WHITE));
  add(wrow, pill('AA ≥ 4.5', LEVEL_COLORS.AA, WHITE));
  add(wrow, pill('AA large ≥ 3', LEVEL_COLORS.AA18, WHITE));
  add(wrow, pill('Fail', LEVEL_COLORS.FAIL, WHITE));
  const icon = add(legend, frame('Icons', { gap: 6 }));
  add(icon, text('Icons (non-text)', { size: 11, weight: 'Semi Bold', color: MUTED, upper: true }));
  const irow = add(icon, frame('levels', { dir: 'HORIZONTAL', gap: 6, crossAlign: 'CENTER' }));
  add(irow, pill('Pass ≥ 3', PASS, WHITE));
  add(irow, pill('Fail < 3', LEVEL_COLORS.FAIL, WHITE));
  if (config.contrast.showApca) {
    const apca = add(legend, frame('APCA', { gap: 6 }));
    add(apca, text('APCA Lc (informative)', { size: 11, weight: 'Semi Bold', color: MUTED, upper: true }));
    add(apca, text('|Lc| 90 ideal · 75 body · 60 large · 45 icons', { size: 11, color: MUTED }));
  }
  return root;
}

function brandPill(b: BrandSpec, size = 10): FrameNode {
  const bg = parseHex(b.badgeBg) ?? INK;
  const fg = parseHex(b.badgeFg) ?? readableTextOn(bg);
  return pill(b.name, bg, fg, { size, weight: 'Semi Bold' });
}

// ---------------------------------------------------------------------------
// Collections: one top-level frame each
// ---------------------------------------------------------------------------
async function renderCollection(data: CollectionData, input: RenderInput): Promise<{ frame: FrameNode; stats: Stats }> {
  const { config } = input;
  const section = topFrame(input, data.collection.name);
  const stats = newStats();

  const head = add(section, frame('Collection header', { gap: 6 }));
  const titleRow = add(head, frame('title', { dir: 'HORIZONTAL', gap: 12, crossAlign: 'CENTER' }));
  add(titleRow, text(data.collection.name, { weight: 'Bold', size: 28 }));
  if (data.brand) add(titleRow, brandPill(data.brand, 12));
  if (data.isLibrary) add(titleRow, pill(`Library · ${data.libraryName ?? 'remote'}`, SURFACE_2, MUTED));
  const modeNames = data.modes.map((m) => m.name).join(', ');
  add(head, text(`${data.variables.length} variables · ${data.modes.length} mode${data.modes.length === 1 ? '' : 's'}: ${modeNames}`, { size: 13, color: MUTED }));
  const hasColors = data.variables.some((v) => v.resolvedType === 'COLOR');
  const summary = add(head, text(data.a11y ? 'Accessibility: …' : hasColors ? 'No accessibility check: global / primitive tokens have no fixed background.' : ' ', { size: 13, color: MUTED }));
  if (!data.a11y && !hasColors) summary.visible = false;

  const byType = groupBy(data.variables, (v) => v.resolvedType);
  const order: PrintableType[] = ['COLOR', 'FLOAT', 'STRING', 'BOOLEAN'];
  const motion = (byType.get('EASING')?.length ?? 0) + (byType.get('TIMING')?.length ?? 0);
  if (motion) add(head, text(`${motion} motion (easing / timing) variable${motion === 1 ? '' : 's'} not printed.`, { size: 11, color: FAINT }));
  const enabled: Record<PrintableType, boolean> = {
    COLOR: config.sections.colors, FLOAT: config.sections.numbers, STRING: config.sections.strings, BOOLEAN: config.sections.booleans,
  };
  const colors = byType.get('COLOR') ?? [];
  const model = data.a11y ? buildModel(colors, (v) => v.name, config) : null;
  const usage = data.a11y && input.usage ? input.usage : undefined;

  for (const type of order) {
    const vars = byType.get(type);
    if (!vars || !vars.length || !enabled[type]) continue;
    vars.sort((a, b) => naturalCompare(a.name, b.name));
    if (type === 'FLOAT') {
      const cats = groupBy(vars, (v) => classifyNumber(v.name));
      const catOrder: NumberCategory[] = ['spacing', 'radius', 'size', 'stroke', 'typography', 'opacity', 'elevation', 'number'];
      for (const cat of catOrder) {
        const list = cats.get(cat);
        if (!list || !list.length) continue;
        await renderTable(section, data, list, type, `${numberCategoryLabel(cat)} · ${list.length}`, input, { category: cat });
      }
    } else if (type === 'COLOR' && model) {
      // Semantic colours: one table per role so text, icons and backgrounds read as groups.
      const byRole = groupBy(vars, (v) => model.role.get(v)!);
      for (const r of ROLE_ORDER) {
        const list = byRole.get(r);
        if (!list || !list.length) continue;
        const title = r === 'other' ? `Other colours · ${list.length}` : r === 'border' ? `Border colours · ${list.length} · not checked` : `${roleLabel(r)} colours · ${list.length}`;
        await renderTable(section, data, list, type, title, input, { model, stats, usage });
      }
    } else {
      const label = type === 'COLOR' ? 'Colours' : type === 'STRING' ? 'Strings' : 'Booleans';
      await renderTable(section, data, vars, type, `${label} · ${vars.length}`, input, {});
    }
  }

  if (config.sections.contrastMatrix && model && colors.length) {
    await renderContrastMatrices(section, data, colors, model, input);
  }

  if (usage && model) {
    renderUsageNotes(section, data, colors, model, usage, stats, summary, config.sections.colors);
    return { frame: section, stats };
  }

  const unpaired = model ? colors.filter((v) => model.pairs.get(v)?.how === 'none').sort((a, b) => naturalCompare(a.name, b.name)) : [];
  if (unpaired.length && config.sections.colors) {
    const block = add(section, frame('Not checked', { gap: 8 }), 760);
    add(block, text(`Not checked · ${unpaired.length} text / icon colour${unpaired.length === 1 ? '' : 's'} without a matching background`, { weight: 'Semi Bold', size: 18 }));
    add(block, text('No background token shares their component words (e.g. text-tooltip needs a background-tooltip), so they are listed here instead of being scored against backgrounds they are never used on.', { size: 12, color: MUTED }), 'FILL');
    add(block, text(unpaired.map((v) => v.name).join('\n'), { size: 11, mono: true, color: INK, lineHeight: 17 }), 'FILL');
  }

  if (data.a11y) {
    const fgCount = colors.filter((v) => { const r = model!.role.get(v); return r === 'text' || r === 'icon'; }).length;
    if (!stats.checks) {
      summary.characters = fgCount
        ? 'Accessibility: no backgrounds recognised, nothing to pair. Adjust the background pattern in the plugin.'
        : 'Accessibility: no text or icon colours recognised in this collection.';
    } else {
      const perMode = data.modes.filter((m) => stats.failByMode.get(m.modeId)).map((m) => `${m.name} ${stats.failByMode.get(m.modeId)}`).join(', ');
      summary.characters = `Accessibility: ${stats.checks} pairs checked · ${stats.pass} pass · ${stats.fail} fail${perMode ? ` (${perMode})` : ''}${stats.exempt ? ` · ${stats.exempt} exempt` : ''}${unpaired.length ? ` · ${unpaired.length} colours not paired` : ''}`;
      summary.fills = [solid(stats.fail ? LEVEL_COLORS.FAIL : PASS)];
    }
  }
  return { frame: section, stats };
}

function groupBy<T, K>(items: readonly T[], key: (t: T) => K): Map<K, T[]> {
  const m = new Map<K, T[]>();
  for (const it of items) {
    const k = key(it);
    const arr = m.get(k);
    if (arr) arr.push(it); else m.set(k, [it]);
  }
  return m;
}

function tableRow(parent: FrameNode, opts: { header?: boolean } = {}): FrameNode {
  const r = frame(opts.header ? 'Header row' : 'Row', { dir: 'HORIZONTAL', gap: 0, fill: opts.header ? SURFACE_2 : null });
  r.strokes = [solid(BORDER)];
  r.strokeAlign = 'INSIDE';
  r.strokeTopWeight = 0; r.strokeLeftWeight = 0; r.strokeRightWeight = 0; r.strokeBottomWeight = 1;
  add(parent, r, 'HUG');
  return r;
}

function cell(row: FrameNode, w: number, name = 'Cell'): FrameNode {
  const c = frame(name, { gap: 6, padding: [10, 12] });
  add(row, c, w, 'FILL');
  return c;
}

function brandTint(b: BrandSpec | null, a: number): RGBA01 | null {
  const bg = b ? parseHex(b.badgeBg) : null;
  return bg ? { ...bg, a } : null;
}

function modeHeaderCell(row: FrameNode, mode: ModeInfo, w: number): void {
  const c = cell(row, w, `Mode · ${mode.name}`);
  const tint = brandTint(mode.brand, 0.1);
  if (tint) c.fills = [solid(tint)];
  add(c, text(mode.name, { weight: 'Semi Bold', size: 13 }), 'FILL');
}

/** A row above the mode headers that groups consecutive modes by brand. */
function brandBand(table: FrameNode, modes: ModeInfo[], leadW: number, colW: number): void {
  if (!modes.some((m) => m.brand)) return;
  const row = tableRow(table, { header: true });
  const lead = cell(row, leadW, 'Brand');
  add(lead, text('Brand', { size: 11, weight: 'Semi Bold', color: MUTED, upper: true }));
  let i = 0;
  while (i < modes.length) {
    const b = modes[i].brand;
    let n = 1;
    while (i + n < modes.length && modes[i + n].brand?.name === b?.name) n++;
    const c = cell(row, colW * n, b ? `Brand · ${b.name}` : 'No brand');
    c.layoutMode = 'HORIZONTAL';
    c.counterAxisAlignItems = 'CENTER';
    c.itemSpacing = 8;
    const tint = brandTint(b, 0.22);
    if (tint) c.fills = [solid(tint)];
    if (b) {
      add(c, brandPill(b, 12));
      add(c, text(modes.slice(i, i + n).map((m) => m.name).join(' · '), { size: 11, color: MUTED }));
    } else {
      add(c, text('No brand', { size: 11, color: MUTED }));
    }
    i += n;
  }
}

interface TableOpts {
  category?: NumberCategory;
  model?: A11yModel<Variable>;
  stats?: Stats;
  /** score the combinations found in layers instead of name-based pairs */
  usage?: UsageContext;
}

async function renderTable(
  section: FrameNode, data: CollectionData, vars: Variable[], type: PrintableType, title: string,
  input: RenderInput, opts: TableOpts,
): Promise<void> {
  const { config, resolver, warnings, progress } = input;
  await progress.phaseStart(`${data.collection.name} · ${title}`, `${vars.length} variables × ${data.modes.length} modes`);
  const block = add(section, frame(title, { gap: 12 }), 'HUG');
  add(block, text(title, { weight: 'Semi Bold', size: 18 }));
  const table = add(block, frame('Table', { gap: 0, stroke: BORDER, radius: 8, clip: true }), 'HUG');
  const colW = COL_W[type];

  brandBand(table, data.modes, NAME_W, colW);
  const hr = tableRow(table, { header: true });
  const nameHead = cell(hr, NAME_W, 'Name');
  add(nameHead, text('Variable', { weight: 'Semi Bold', size: 13, color: MUTED }));
  for (const mode of data.modes) modeHeaderCell(hr, mode, colW);

  let lastTop: string | null = null;
  const hasGroups = vars.some((v) => v.name.includes('/'));
  let i = 0;
  for (const v of vars) {
    const path = splitPath(v.name);
    if (hasGroups && path.top !== lastTop) {
      lastTop = path.top;
      const gr = tableRow(table);
      gr.fills = [solid(SURFACE)];
      const gc = cell(gr, NAME_W + colW * data.modes.length, 'Group');
      gc.paddingTop = 8; gc.paddingBottom = 6;
      add(gc, text(path.top || 'Ungrouped', { size: 10, weight: 'Semi Bold', color: MUTED, upper: true }));
    }
    const row = tableRow(table);
    renderNameCell(row, v, path, config.showMeta, opts.model, opts.usage);
    for (const mode of data.modes) {
      const c = cell(row, colW, `${v.name} · ${mode.name}`);
      let resolved: Resolved;
      try {
        resolved = await resolver.resolve(v, mode.modeId, mode.name);
      } catch (e) {
        resolved = { value: null, chain: [], terminal: null, error: String(e) };
      }
      if (type === 'COLOR') await renderColorCell(c, v, mode, data, resolved, input, opts);
      else if (type === 'FLOAT') renderNumberCell(c, resolved, opts.category ?? 'number', colW);
      else if (type === 'STRING') renderStringCell(c, resolved);
      else renderBooleanCell(c, resolved);
      if (resolved.error) warnings.push(`${v.name} (${mode.name}): ${resolved.error}`);
    }
    i++;
    await progress.step((type === 'COLOR' ? W.color : W.cell) * data.modes.length, `${i} / ${vars.length} · ${v.name}`);
  }
}

function renderNameCell(row: FrameNode, v: Variable, path: ReturnType<typeof splitPath>, showMeta: boolean, model?: A11yModel<Variable>, usage?: UsageContext): void {
  const c = cell(row, NAME_W, v.name);
  if (path.group) add(c, text(path.group, { size: 10, color: FAINT }), 'FILL');
  // the name wraps inside the column, so long token names never run into the first mode
  add(c, text(path.leaf, { weight: 'Semi Bold', size: 13 }), 'FILL');
  if (v.hiddenFromPublishing) add(c, pill('hidden', SURFACE_2, MUTED));
  if (model && usage) {
    const all = pairsFor(usage, v);
    const sp = scoredPairsFor(usage, v);
    const found = sp.scored;
    const r = model.role.get(v);
    if (all.length) {
      const asText = found.filter((p) => p.role === 'text').length, asIcon = found.length - asText;
      const uses = all.reduce((n, p) => n + p.count, 0);
      const kinds = [asText ? `text on ${asText}` : '', asIcon ? `icon on ${asIcon}` : ''].filter(Boolean).join(', ');
      add(c, text(`Found ${uses}×${kinds ? ` · ${kinds} background${found.length === 1 ? '' : 's'}` : ''}${isExempt(v.name) ? ' · disabled, exempt' : ''}`, { size: 10, color: MUTED }), 'FILL');
      if (sp.raw.length) add(c, text(`${sp.raw.length} on hex-only backgrounds, skipped`, { size: 10, color: FAINT }), 'FILL');
    } else if (r === 'text' || r === 'icon') {
      add(c, text(`${roleLabel(r)} · not found in the scanned files`, { size: 10, color: LEVEL_COLORS.AA18 }), 'FILL');
    } else if (r === 'border') {
      add(c, text('Border · not checked (only text and icons are)', { size: 10, color: MUTED }), 'FILL');
    } else if (r === 'bg') {
      add(c, text('Background', { size: 10, color: MUTED }), 'FILL');
    }
  } else if (model) {
    const r = model.role.get(v);
    if (r === 'text' || r === 'icon') {
      const p = model.pairs.get(v);
      const req = requirement(r);
      add(c, text(isExempt(v.name) ? `${roleLabel(r)} · disabled, exempt from WCAG` : `${roleLabel(r)} · needs ${req.label}`, { size: 10, color: MUTED }), 'FILL');
      if (p) {
        add(c, text(p.how === 'none' ? `not checked · ${p.text}` : `checked on ${p.bgs.length} · ${p.text}`, { size: 10, color: p.how === 'none' ? LEVEL_COLORS.AA18 : MUTED }), 'FILL');
      }
    } else if (r === 'border') {
      add(c, text('Border · not checked (only text and icons are)', { size: 10, color: MUTED }), 'FILL');
    } else if (r === 'bg') {
      const n = model.usedBy.get(v) ?? 0;
      add(c, text(n ? `Background · ${n} text/icon colour${n === 1 ? '' : 's'} checked on it` : 'Background · no text/icon colour paired', { size: 10, color: MUTED }), 'FILL');
    }
  }
  if (!showMeta) return;
  if (v.description) add(c, text(v.description, { size: 11, color: MUTED }), 'FILL');
  const web = v.codeSyntax?.WEB;
  if (web) add(c, text(web, { size: 10, mono: true, color: MUTED }), 'FILL');
}

/**
 * The token a colour links to comes first (e.g. "Light/color-inverse-01"), then any further links,
 * then the hex value in smaller type. A colour without a link shows its hex value first.
 */
function colorValueLines(c: FrameNode, color: RGBA01 | null, resolved: Resolved): void {
  const hex = color ? `${toHex(color)}${color.a < 1 ? `  ${Math.round(color.a * 100)}%` : ''}` : '—';
  if (resolved.chain.length) {
    // folder path small, token name bold; both wrap inside the column so long names never overlap
    const linked = add(c, frame('linked token', { gap: 1 }), 'FILL');
    const { group, leaf } = splitPath(resolved.chain[0]);
    add(linked, text(group ? `↳ ${group}` : '↳', { size: 10, color: MUTED }), 'FILL');
    add(linked, text(leaf, { size: 12, weight: 'Semi Bold' }), 'FILL');
    if (resolved.chain.length > 1) add(c, text(`→ ${resolved.chain.slice(1).join(' → ')}`, { size: 10, color: MUTED }), 'FILL');
    add(c, text(hex, { mono: true, size: 10, color: MUTED }));
  } else {
    add(c, text(hex, { mono: true, size: 12, color: color ? INK : MUTED }));
  }
  if (resolved.error) add(c, text(`⚠ ${resolved.error}`, { size: 10, color: LEVEL_COLORS.FAIL }), 'FILL');
}

function aliasLine(c: FrameNode, resolved: Resolved): void {
  if (resolved.chain.length) add(c, text(`↳ ${resolved.chain.join(' → ')}`, { size: 10, color: MUTED }), 'FILL');
  if (resolved.error) add(c, text(`⚠ ${resolved.error}`, { size: 10, color: LEVEL_COLORS.FAIL }), 'FILL');
}

/** Resolves a colour variable in a mode, making the result opaque over white if needed. */
async function opaqueColor(resolver: Resolver, v: Variable, mode: ModeInfo): Promise<RGBA01 | null> {
  const r = await resolver.resolve(v, mode.modeId, mode.name);
  if (!isColorValue(r.value)) return null;
  const c = toRGBA01(r.value);
  return c.a < 1 ? composite(c, WHITE) : c;
}

interface PairResult {
  name: string;
  /** second line: where the combination was found */
  sub?: string;
  role?: 'text' | 'icon';
  bg: RGBA01;
  ratio: number;
  lc: number;
  pass: boolean;
  label: string;
  color: RGBA01;
}

/** Scores one foreground against its backgrounds; worst first. */
function scorePairs(fg: RGBA01, role: 'text' | 'icon', bgs: { name: string; color: RGBA01 | null }[], exempt: boolean): PairResult[] {
  const req = requirement(role);
  const out: PairResult[] = [];
  for (const b of bgs) {
    if (!b.color) continue;
    const ratio = wcagContrast(fg, b.color);
    const pass = ratio >= req.min;
    let label: string;
    let color: RGBA01;
    if (exempt) { label = `${ratio.toFixed(2)} · exempt`; color = SURFACE_2; }
    else if (role === 'icon') { label = `${ratio.toFixed(2)} · ${pass ? 'Pass' : 'Fail'}`; color = pass ? PASS : LEVEL_COLORS.FAIL; }
    else { const lvl = wcagLevel(ratio); label = `${ratio.toFixed(2)} · ${wcagLevelLabel(lvl)}`; color = LEVEL_COLORS[lvl]; }
    out.push({ name: b.name, bg: b.color, ratio, lc: apcaContrast(fg, b.color), pass, label, color });
  }
  return out.sort((a, b) => a.ratio - b.ratio);
}

/** A small preview of the real combination: "Aa" for text, a dot for icons. */
function pairChip(fg: RGBA01, bg: RGBA01, role: 'text' | 'icon'): FrameNode {
  const chip = frame('preview', { dir: 'HORIZONTAL', padding: [3, 8], radius: 4, fill: bg, stroke: { r: 0, g: 0, b: 0, a: 0.12 }, align: 'CENTER', crossAlign: 'CENTER' });
  if (role === 'text') {
    const t = text('Aa', { size: 11, weight: 'Semi Bold', color: { ...fg, a: 1 } });
    if (fg.a < 1) t.opacity = fg.a;
    add(chip, t);
  } else {
    const dot = frame('icon', { dir: 'NONE', fill: fg, radius: 6 });
    dot.resize(12, 12);
    add(chip, dot);
  }
  return chip;
}

function renderPairs(c: FrameNode, fg: RGBA01, role: 'text' | 'icon', results: PairResult[], showApca: boolean): void {
  const list = add(c, frame('Contrast', { gap: 4 }), 'FILL');
  for (const r of results) {
    const line = add(list, frame(`on ${r.name}`, { dir: 'HORIZONTAL', gap: 6, crossAlign: 'CENTER' }), 'FILL');
    add(line, pairChip(fg, r.bg, r.role ?? role));
    if (r.sub) {
      const names = add(line, frame('names', { gap: 0 }), 'FILL');
      add(names, text(r.name, { size: 10, color: MUTED }), 'FILL');
      add(names, text(r.sub, { size: 9, color: FAINT }), 'FILL');
    } else {
      add(line, text(splitPath(r.name).leaf, { size: 10, color: MUTED }), 'FILL');
    }
    add(line, pill(r.label, r.color, r.color === SURFACE_2 ? MUTED : WHITE));
    if (showApca) add(line, text(`Lc ${Math.round(r.lc)}`, { size: 9, mono: true, color: apcaLevel(r.lc) === 'FAIL' ? FAINT : MUTED }));
  }
}

function tally(stats: Stats | undefined, results: PairResult[], exempt: boolean, modeId: string): void {
  if (!stats) return;
  for (const r of results) {
    stats.checks++;
    if (exempt) stats.exempt++;
    else if (r.pass) stats.pass++;
    else { stats.fail++; stats.failByMode.set(modeId, (stats.failByMode.get(modeId) ?? 0) + 1); }
  }
}

async function renderColorCell(
  c: FrameNode, v: Variable, mode: ModeInfo, data: CollectionData, resolved: Resolved, input: RenderInput, opts: TableOpts,
): Promise<void> {
  const color = isColorValue(resolved.value) ? toRGBA01(resolved.value) : null;
  const sw = swatch('Swatch', color, 'FILL', 40);
  add(c, sw, 'FILL', 40);
  if (input.config.bindSwatches && color) {
    // Keep the swatch live: bind the fill to the variable and pin the frame to this mode.
    try {
      sw.fills = [figma.variables.setBoundVariableForPaint(solid({ ...color, a: 1 }), 'color', v)];
      c.setExplicitVariableModeForCollection(data.collection, mode.modeId);
    } catch {
      input.warnings.push(`Could not bind swatch for ${v.name} (${mode.name}); kept a static fill.`);
      sw.fills = [solid(color)];
    }
  }
  colorValueLines(c, color, resolved);

  if (opts.usage && color) {
    await renderUsagePairs(c, v, mode, data, color, input, opts.usage, opts.stats);
    return;
  }
  const model = opts.model;
  const role = model?.role.get(v);
  if (!model || !color || (role !== 'text' && role !== 'icon')) return;
  const pairing = model.pairs.get(v);
  if (!pairing || !pairing.bgs.length) return;
  const bgs: { name: string; color: RGBA01 | null }[] = [];
  for (const b of pairing.bgs) bgs.push({ name: b.name, color: await opaqueColor(input.resolver, b, mode) });
  const exempt = isExempt(v.name);
  const results = scorePairs(color, role, bgs, exempt);
  tally(opts.stats, results, exempt, mode.modeId);
  renderPairs(c, color, role, results, input.config.contrast.showApca);
}

function renderNumberCell(c: FrameNode, resolved: Resolved, category: NumberCategory, colW: number): void {
  const n = typeof resolved.value === 'number' ? resolved.value : null;
  add(c, text(n === null ? '—' : formatNumber(n), { mono: true, size: 14, weight: 'Medium', color: n === null ? MUTED : INK }));
  if (n !== null) {
    const avail = colW - 24;
    if (category === 'spacing' || category === 'size') {
      const bar = frame('bar', { dir: 'NONE', fill: { ...ACCENT, a: category === 'spacing' ? 0.85 : 0.45 }, radius: 2 });
      bar.resize(Math.min(Math.max(n, 1), avail), 8);
      add(c, bar);
      if (n > avail) add(c, text(`bar clipped at ${avail}`, { size: 9, color: FAINT }));
    } else if (category === 'radius') {
      const sq = frame('radius', { dir: 'NONE', fill: SURFACE_2, stroke: { r: 0, g: 0, b: 0, a: 0.25 } });
      sq.resize(40, 40);
      sq.cornerRadius = Math.min(Math.max(n, 0), 20);
      add(c, sq);
    } else if (category === 'stroke') {
      const line = frame('stroke', { dir: 'NONE', fill: INK });
      line.resize(80, Math.min(Math.max(n, 0.5), 16));
      add(c, line);
    } else if (category === 'opacity') {
      const o = Math.min(1, Math.max(0, n <= 1 ? n : n / 100));
      add(c, opacityPreview(o));
      add(c, text(`${formatNumber(Math.round(o * 1000) / 10)}% opaque`, { size: 10, color: MUTED }));
    }
  }
  aliasLine(c, resolved);
}

/** A checkerboard and a dark object behind a layer at the token's opacity, so the level is visible. */
function opacityPreview(o: number): FrameNode {
  const W = 120, H = 44, S = 8;
  const box = frame('opacity preview', { dir: 'NONE', fill: WHITE, radius: 6, clip: true, stroke: { r: 0, g: 0, b: 0, a: 0.15 } });
  box.resize(W, H);
  const checks = frame('checkerboard', { dir: 'NONE' });
  checks.resize(W, H);
  box.appendChild(checks);
  for (let y = 0; y < H; y += S) {
    for (let x = ((y / S) % 2) * S; x < W; x += 2 * S) {
      const sq = frame('check', { dir: 'NONE', fill: { r: 0.85, g: 0.85, b: 0.85, a: 1 } });
      sq.resize(S, S);
      checks.appendChild(sq);
      sq.x = x; sq.y = y;
    }
  }
  const object = frame('object behind', { dir: 'NONE', fill: INK, radius: 14 });
  object.resize(28, 28);
  box.appendChild(object);
  object.x = 14; object.y = (H - 28) / 2;
  const layer = frame('layer at this opacity', { dir: 'NONE', fill: ACCENT, radius: 4 });
  layer.resize(72, H - 12);
  box.appendChild(layer);
  layer.x = 30; layer.y = 6;
  layer.opacity = o;
  return box;
}

function renderStringCell(c: FrameNode, resolved: Resolved): void {
  const s = typeof resolved.value === 'string' ? resolved.value : null;
  add(c, text(s === null ? '—' : s, { size: 12, mono: true, color: s === null ? MUTED : INK }), 'FILL');
  aliasLine(c, resolved);
}

function renderBooleanCell(c: FrameNode, resolved: Resolved): void {
  const b = typeof resolved.value === 'boolean' ? resolved.value : null;
  if (b === null) add(c, text('—', { size: 12, color: MUTED }));
  else add(c, pill(b ? 'true' : 'false', b ? LEVEL_COLORS.AA : SURFACE_2, b ? WHITE : MUTED, { mono: true, size: 11 }));
  aliasLine(c, resolved);
}

// ---------------------------------------------------------------------------
// Contrast matrix: text & icon colours × backgrounds, per mode. Intended pairs are solid,
// pairs that are not meant to be combined are faded so they don't read as real failures.
// ---------------------------------------------------------------------------
function matrixAxes(colors: Variable[], config: Config): { fgs: Variable[]; bgs: Variable[]; clipped: boolean; max: number } {
  const max = Math.max(2, Math.min(60, config.matrix.max || 30));
  const model = buildModel(colors, (v) => v.name, config);
  const byRole = (r: ColorRole) => colors.filter((v) => model.role.get(v) === r).sort((a, b) => naturalCompare(a.name, b.name));
  const fgs = [...byRole('text'), ...byRole('icon')];
  // backgrounds, plus non-background colours that some on-x token is paired with
  const bgSet = new Set(byRole('bg'));
  for (const p of model.pairs.values()) for (const b of p.bgs) bgSet.add(b);
  const bgs = [...bgSet].sort((a, b) => naturalCompare(a.name, b.name));
  const clipped = fgs.length > max || bgs.length > max;
  return { fgs: fgs.slice(0, max), bgs: bgs.slice(0, max), clipped, max };
}

async function renderContrastMatrices(section: FrameNode, data: CollectionData, colors: Variable[], model: A11yModel<Variable>, input: RenderInput): Promise<void> {
  const { resolver, warnings, progress } = input;
  const { fgs, bgs, clipped, max } = matrixAxes(colors, input.config);
  if (!fgs.length || !bgs.length) {
    warnings.push(`Contrast matrix skipped for "${data.collection.name}": ${fgs.length} text/icon and ${bgs.length} background colours recognised.`);
    return;
  }
  const ROW_W = 220, CELL_W = 88, CELL_H = 60;
  for (const mode of data.modes) {
    await progress.phaseStart(`${data.collection.name} · Contrast matrix · ${mode.name}`, `${fgs.length} × ${bgs.length} pairs`);
    const block = add(section, frame(`Contrast matrix · ${mode.name}`, { gap: 12 }), 'HUG');
    const t = add(block, frame('title', { dir: 'HORIZONTAL', gap: 10, crossAlign: 'CENTER' }));
    add(t, text(`Contrast matrix · ${mode.name}`, { weight: 'Semi Bold', size: 18 }));
    if (mode.brand) add(t, brandPill(mode.brand));
    add(block, text(`Rows: text and icon colours (${fgs.length}). Columns: backgrounds (${bgs.length}). Solid cells are ${input.usage && data.a11y ? 'combinations found in the scanned layers' : 'the intended pairs'}; faded cells are combinations ${input.usage && data.a11y ? 'not found in any layer' : 'the tokens are not meant for'}.${clipped ? ` Clipped to ${max} per axis.` : ''}`, { size: 11, color: MUTED }), 720);

    const resolvedBg: { v: Variable; c: RGBA01 | null }[] = [];
    for (const v of bgs) resolvedBg.push({ v, c: await opaqueColor(resolver, v, mode) });

    const grid = add(block, frame('Grid', { gap: 0, stroke: BORDER, radius: 8, clip: true }), 'HUG');
    const hr = tableRow(grid, { header: true });
    const corner = cell(hr, ROW_W, 'corner');
    add(corner, text('text / icon ↓   background →', { size: 10, color: MUTED }), 'FILL');
    for (const { v, c } of resolvedBg) {
      const hc = cell(hr, CELL_W, v.name);
      hc.paddingLeft = 8; hc.paddingRight = 8;
      add(hc, swatch('bg', c, 'FILL', 14, 3), 'FILL', 14);
      add(hc, text(splitPath(v.name).leaf, { size: 10, color: MUTED }), 'FILL');
    }

    let i = 0;
    for (const fgVar of fgs) {
      const role = model.role.get(fgVar) as 'text' | 'icon';
      const req = requirement(role);
      const intended = input.usage && data.a11y ? usedBackgrounds(input.usage, fgVar) : new Set(model.pairs.get(fgVar)?.bgs ?? []);
      const r = await resolver.resolve(fgVar, mode.modeId, mode.name);
      const fg = isColorValue(r.value) ? toRGBA01(r.value) : null;
      const row = tableRow(grid);
      const nameCell = cell(row, ROW_W, fgVar.name);
      const nr = add(nameCell, frame('name', { dir: 'HORIZONTAL', gap: 8, crossAlign: 'CENTER' }), 'FILL');
      add(nr, swatch('fg', fg, 16, 16, role === 'icon' ? 8 : 4));
      add(nr, text(`${splitPath(fgVar.name).leaf}${role === 'icon' ? ' (icon)' : ''}`, { size: 11, weight: 'Medium' }), 'FILL');
      for (const { v: bgVar, c: bg } of resolvedBg) {
        const cc = frame('pair', { gap: 2, padding: [8, 8, 0, 8], align: 'SPACE_BETWEEN', crossAlign: 'CENTER' });
        cc.fills = [solid(bg ?? SURFACE_2)];
        add(row, cc, CELL_W, CELL_H);
        if (fg && bg) {
          const ratio = wcagContrast(fg, bg);
          const pass = ratio >= req.min;
          const label = role === 'icon' ? (pass ? 'Pass' : 'Fail') : wcagLevelLabel(wcagLevel(ratio));
          const levelColor = role === 'icon' ? (pass ? PASS : LEVEL_COLORS.FAIL) : LEVEL_COLORS[wcagLevel(ratio)];
          const inner = add(cc, frame('values', { gap: 0, crossAlign: 'CENTER' }));
          if (role === 'icon') {
            const dot = frame('icon', { dir: 'NONE', fill: fg, radius: 5 });
            dot.resize(10, 10);
            add(inner, dot);
          }
          add(inner, text(ratio.toFixed(2), { size: 13, weight: 'Semi Bold', color: { ...fg, a: 1 } }));
          add(inner, text(label, { size: 9, color: { ...fg, a: 1 } }));
          add(cc, frame('stripe', { fill: levelColor }), 'FILL', 4);
          if (!intended.has(bgVar)) cc.opacity = 0.28;
        } else {
          add(cc, text('—', { size: 12, color: MUTED }));
        }
      }
      i++;
      await progress.step(resolvedBg.length * W.matrixCell, `${i} / ${fgs.length} rows · ${fgVar.name}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Accessibility from scanned layers
// ---------------------------------------------------------------------------
function usedBackgrounds(usage: UsageContext, fg: Variable): Set<Variable> {
  const out = new Set<Variable>();
  for (const p of scoredPairsFor(usage, fg).scored) {
    const near = p.bg[0];
    const v = near?.key ? usage.varByKey.get(near.key) : undefined;
    if (v) out.add(v);
  }
  return out;
}

async function renderUsagePairs(
  c: FrameNode, v: Variable, mode: ModeInfo, data: CollectionData, color: RGBA01, input: RenderInput, usage: UsageContext, stats?: Stats,
): Promise<void> {
  const found = scoredPairsFor(usage, v).scored;
  if (!found.length) return;
  const shown = { collectionId: data.collection.id, modeId: mode.modeId, name: mode.name };
  const exempt = isExempt(v.name);
  const results: PairResult[] = [];
  for (const p of found) {
    const bg = await backgroundColor(usage, input.resolver, p.bg, shown);
    if (!bg) continue;
    const fg = { ...color, a: color.a * p.fg.a };
    const req = usageRequirement(p);
    const ratio = wcagContrast(fg, bg);
    const pass = ratio >= req.min;
    let label: string;
    let lc: RGBA01;
    if (exempt) { label = `${ratio.toFixed(2)} · exempt`; lc = SURFACE_2; }
    else if (p.role === 'icon' || p.allLarge) { label = `${ratio.toFixed(2)} · ${pass ? 'Pass' : 'Fail'}${p.allLarge && p.role === 'text' ? ' large' : ''}`; lc = pass ? PASS : LEVEL_COLORS.FAIL; }
    else { const lvl = wcagLevel(ratio); label = `${ratio.toFixed(2)} · ${wcagLevelLabel(lvl === 'AA18' ? 'FAIL' : lvl)}`; lc = lvl === 'AA18' ? LEVEL_COLORS.FAIL : LEVEL_COLORS[lvl]; }
    results.push({
      name: stackLabel(p.bg), sub: `${p.role === 'icon' ? 'icon' : p.minSize ? `text ${formatNumber(p.minSize)} px` : 'text'} · ${whereLabel(p)}`,
      role: p.role, bg, ratio, lc: apcaContrast(fg, bg), pass, label, color: lc,
    });
  }
  results.sort((a, b) => (a.pass === b.pass ? a.ratio - b.ratio : a.pass ? 1 : -1));
  tally(stats, results, exempt, mode.modeId);
  renderPairs(c, color, results[0]?.role ?? 'text', results, input.config.contrast.showApca);
}

function renderUsageNotes(
  section: FrameNode, data: CollectionData, colors: Variable[], model: A11yModel<Variable>, usage: UsageContext, stats: Stats, summary: TextNode, showLists: boolean,
): void {
  const notFound = colors.filter((v) => { const r = model.role.get(v); return (r === 'text' || r === 'icon') && !pairsFor(usage, v).length; })
    .sort((a, b) => naturalCompare(a.name, b.name));
  const canvasOnly: string[] = [];
  const complex: string[] = [];
  const rawOnly: string[] = [];
  let rawSkipped = 0;
  for (const v of colors) {
    const sp = scoredPairsFor(usage, v);
    rawSkipped += sp.raw.length;
    if (sp.scored.length || !pairsFor(usage, v).length) continue;
    if (sp.raw.length) rawOnly.push(`${v.name}  ·  ${sp.raw.map((p) => `${stackLabel(p.bg)} in ${whereLabel(p)}`).join('; ')}`);
    else if (sp.complex.length) complex.push(`${v.name}  ·  ${sp.complex.map(whereLabel).join('; ')}`);
    else canvasOnly.push(`${v.name}  ·  ${sp.canvas.map(whereLabel).join('; ')}`);
  }
  if (showLists && (notFound.length || canvasOnly.length || complex.length || rawOnly.length)) {
    const block = add(section, frame('Not checked', { gap: 8 }), 760);
    add(block, text('Not checked', { weight: 'Semi Bold', size: 18 }));
    if (notFound.length) {
      add(block, text(`${notFound.length} text / icon colour${notFound.length === 1 ? '' : 's'} not found in any scanned layer`, { weight: 'Semi Bold', size: 13 }), 'FILL');
      add(block, text('No text or icon layer in the scanned files uses them. Scan more files (or all pages) if they are used elsewhere.', { size: 12, color: MUTED }), 'FILL');
      add(block, text(notFound.map((v) => v.name).join('\n'), { size: 11, mono: true, color: INK, lineHeight: 17 }), 'FILL');
    }
    if (canvasOnly.length) {
      add(block, text(`${canvasOnly.length} colour${canvasOnly.length === 1 ? '' : 's'} only found straight on the canvas`, { weight: 'Semi Bold', size: 13 }), 'FILL');
      add(block, text('Nothing is painted behind these layers inside the component, so the real background depends on where it is placed.', { size: 12, color: MUTED }), 'FILL');
      add(block, text(canvasOnly.join('\n'), { size: 11, mono: true, color: INK, lineHeight: 17 }), 'FILL');
    }
    if (rawOnly.length) {
      add(block, text(`${rawOnly.length} colour${rawOnly.length === 1 ? '' : 's'} only found on backgrounds without a variable`, { weight: 'Semi Bold', size: 13 }), 'FILL');
      add(block, text('These backgrounds are plain hex fills, for example added to make a component visible on the page, so they are skipped. Turn off "Skip backgrounds without a variable" in the plugin to check them.', { size: 12, color: MUTED }), 'FILL');
      add(block, text(rawOnly.join('\n'), { size: 11, mono: true, color: INK, lineHeight: 17 }), 'FILL');
    }
    if (complex.length) {
      add(block, text(`${complex.length} colour${complex.length === 1 ? '' : 's'} only found on images or gradients`, { weight: 'Semi Bold', size: 13 }), 'FILL');
      add(block, text(complex.join('\n'), { size: 11, mono: true, color: INK, lineHeight: 17 }), 'FILL');
    }
  }
  const files = usage.files.length;
  if (!stats.checks) {
    summary.characters = `Accessibility (from ${files} scanned file${files === 1 ? '' : 's'}): no colour of this collection was found on a background.${notFound.length ? ` ${notFound.length} text / icon colours not found.` : ''}`;
    return;
  }
  const perMode = data.modes.filter((m) => stats.failByMode.get(m.modeId)).map((m) => `${m.name} ${stats.failByMode.get(m.modeId)}`).join(', ');
  summary.characters = `Accessibility (combinations found in ${files} scanned file${files === 1 ? '' : 's'}): ${stats.checks} checks · ${stats.pass} pass · ${stats.fail} fail${perMode ? ` (${perMode})` : ''}${stats.exempt ? ` · ${stats.exempt} exempt` : ''}${notFound.length ? ` · ${notFound.length} not found` : ''}${rawSkipped ? ` · ${rawSkipped} on hex-only backgrounds skipped` : ''}`;
  summary.fills = [solid(stats.fail ? LEVEL_COLORS.FAIL : PASS)];
}

// ---------------------------------------------------------------------------
// Text styles
// ---------------------------------------------------------------------------
function describeLineHeight(lh: LineHeight): string {
  if (lh.unit === 'AUTO') return 'auto';
  return lh.unit === 'PIXELS' ? `${formatNumber(lh.value)}px` : `${formatNumber(lh.value)}%`;
}
function describeLetterSpacing(ls: LetterSpacing): string {
  return ls.unit === 'PIXELS' ? `${formatNumber(ls.value)}px` : `${formatNumber(ls.value)}%`;
}

async function boundVariableLines(resolver: Resolver, bound: Record<string, VariableAlias | undefined> | undefined): Promise<string[]> {
  const out: string[] = [];
  if (!bound) return out;
  for (const [key, alias] of Object.entries(bound)) {
    if (!alias || typeof alias !== 'object' || !('id' in alias)) continue;
    const v = await resolver.getVariable(alias.id);
    out.push(`${key} ← ${v ? v.name : alias.id}`);
  }
  return out;
}

/** Modes the text styles are shown in: those of the collection most of their variables live in. */
export interface TextStylePlan {
  collection: VariableCollection | null;
  modes: ModeInfo[];
  unavailableFamilies: Set<string>;
}

type TextField = 'fontFamily' | 'fontStyle' | 'fontWeight' | 'fontSize' | 'lineHeight' | 'letterSpacing' | 'paragraphSpacing';
const TEXT_FIELDS: TextField[] = ['fontFamily', 'fontStyle', 'fontWeight', 'fontSize', 'lineHeight', 'letterSpacing', 'paragraphSpacing'];

function textBindings(style: TextStyle): Partial<Record<TextField, VariableAlias>> {
  const b = (style.boundVariables ?? {}) as Partial<Record<string, VariableAlias>>;
  const out: Partial<Record<TextField, VariableAlias>> = {};
  for (const f of TEXT_FIELDS) {
    const a = b[f];
    if (a && typeof a === 'object' && 'id' in a) out[f] = a;
  }
  return out;
}

/** Value of a variable as seen by a node set to `mode` of `collection`. */
async function valueInMode(resolver: Resolver, alias: VariableAlias, collection: VariableCollection | null, mode: ModeInfo | null): Promise<unknown> {
  const v = await resolver.getVariable(alias.id);
  if (!v) return null;
  let modeId: string;
  if (collection && mode && v.variableCollectionId === collection.id) modeId = mode.modeId;
  else {
    const col = await resolver.getCollection(v.variableCollectionId);
    if (!col) return null;
    const byName = mode ? col.modes.find((m) => m.name.toLowerCase() === mode.name.toLowerCase()) : undefined;
    modeId = byName ? byName.modeId : col.defaultModeId;
  }
  return (await resolver.resolve(v, modeId, mode?.name ?? '')).value;
}

export async function planTextStyles(input: RenderInput): Promise<TextStylePlan> {
  const { textStyles, resolver, config, progress, warnings, collections } = input;
  await progress.phaseStart('Loading text style fonts', `${textStyles.length} styles`);
  // collection used by most bindings decides the columns
  const count = new Map<string, number>();
  for (const st of textStyles) {
    try {
      for (const a of Object.values(textBindings(st))) {
        const v = await resolver.getVariable(a!.id);
        if (v) count.set(v.variableCollectionId, (count.get(v.variableCollectionId) ?? 0) + 1);
      }
    } catch (e) {
      warnings.push(`Text style "${safeName(st)}": its variables could not be read (${errorText(e)}).`);
    }
  }
  let collection: VariableCollection | null = null;
  let modes: ModeInfo[] = [];
  const topId = [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (topId) {
    collection = await resolver.getCollection(topId);
    const selected = collections.find((c) => c.collection.id === topId);
    if (selected) modes = selected.modes;
    else if (collection) {
      const brands = assignBrands(collection.name, collection.modes.map((m) => m.name), config.brands, config.fallbackBrand);
      modes = collection.modes.map((m, i) => ({ modeId: m.modeId, name: m.name, brand: brands[i] }));
    }
  }

  // Every family any style can resolve to, in any shown mode. Loading only style.fontName is not
  // enough: with a bound font family, the style uses another font in other modes and Figma refuses
  // to apply it until that font is loaded.
  const families = new Set<string>();
  const explicit: FontName[] = [];
  for (const st of textStyles) {
    try {
      const fn = st.fontName;
      if (fn && typeof fn === 'object' && typeof fn.family === 'string') {
        families.add(fn.family);
        explicit.push(fn);
      }
      const fam = textBindings(st).fontFamily;
      if (fam) for (const m of modes.length ? modes : [null]) {
        const val = await valueInMode(resolver, fam, collection, m);
        if (typeof val === 'string' && val.trim()) families.add(val.trim());
      }
    } catch (e) {
      warnings.push(`Text style "${safeName(st)}": its font could not be worked out (${errorText(e)}).`);
    }
  }
  const unavailableFamilies = new Set<string>();
  let available: Font[] | null = null;
  try {
    available = await withTimeout(figma.listAvailableFontsAsync(), 30000, 'Listing fonts');
  } catch (e) {
    warnings.push(`Could not list fonts (${e instanceof Error ? e.message : String(e)}); loading only the styles' own fonts.`);
  }
  const toLoad: FontName[] = [];
  if (available) {
    const byFamily = new Map<string, FontName[]>();
    for (const f of available) {
      if (!f || !f.fontName || typeof f.fontName.family !== 'string') continue;
      const list = byFamily.get(f.fontName.family) ?? [];
      list.push({ family: f.fontName.family, style: f.fontName.style });
      byFamily.set(f.fontName.family, list);
    }
    for (const fam of families) {
      const list = byFamily.get(fam) ?? [...byFamily.entries()].find(([k]) => k.toLowerCase() === fam.toLowerCase())?.[1];
      if (!list) unavailableFamilies.add(fam);
      else toLoad.push(...list.slice(0, 40));
    }
  } else {
    toLoad.push(...explicit);
  }
  // a few at a time: hundreds of parallel font loads can overwhelm the editor
  let loaded = 0;
  for (let k = 0; k < toLoad.length; k += 8) {
    await Promise.all(toLoad.slice(k, k + 8).map(async (f) => {
      try {
        await withTimeout(figma.loadFontAsync(f), 20000, `Font ${f.family} ${f.style}`);
        loaded++;
      } catch { /* reported per style below */ }
    }));
    await progress.maybeYield();
  }
  await progress.phaseStart('Loading text style fonts', `${loaded} font styles loaded${unavailableFamilies.size ? ` · not available: ${[...unavailableFamilies].join(', ')}` : ''}`);
  for (const fam of unavailableFamilies) warnings.push(`Font family "${fam}" is not available to Figma on this computer, so styles using it cannot be previewed. Install it, or open the file where your organisation's fonts are shared.`);
  return { collection, modes, unavailableFamilies };
}

function safeName(st: BaseStyle): string {
  try { return st.name; } catch { return st.id; }
}

async function renderTextStyles(input: RenderInput, plan: TextStylePlan): Promise<FrameNode> {
  const { textStyles, resolver, warnings, progress } = input;
  await progress.phaseStart(`Text styles · ${textStyles.length}`, plan.collection ? `${plan.modes.length} modes of ${plan.collection.name}` : '');
  const section = topFrame(input, 'Text styles');
  add(section, text(`Text styles · ${textStyles.length}`, { weight: 'Bold', size: 28 }));
  const intro = plan.collection
    ? `Each column shows the style in one mode of "${plan.collection.name}", the collection its variables come from, with the values that mode resolves to.`
    : 'These styles use no variables, so they look the same in every mode.';
  add(section, text(`${intro} The pill says which WCAG contrast the text colour needs: 3:1 for large text (≥ 24 px, or ≥ 18.66 px bold), otherwise 4.5:1.`, { size: 12, color: MUTED }), 860);
  const table = add(section, frame('Table', { gap: 0, stroke: BORDER, radius: 8, clip: true }), 'HUG');
  const SPEC_W = 300, SAMPLE_W = 340;
  const columns: (ModeInfo | null)[] = plan.modes.length ? plan.modes : [null];

  if (plan.modes.length) brandBand(table, plan.modes, SPEC_W, SAMPLE_W);
  const hr = tableRow(table, { header: true });
  add(cell(hr, SPEC_W, 'Style'), text('Style', { weight: 'Semi Bold', size: 13, color: MUTED }));
  for (const m of columns) {
    if (m) modeHeaderCell(hr, m, SAMPLE_W);
    else add(cell(hr, SAMPLE_W, 'Sample'), text('Sample', { weight: 'Semi Bold', size: 13, color: MUTED }));
  }

  const sorted = [...textStyles].sort((a, b) => naturalCompare(a.name, b.name));
  let lastTop: string | null = null;
  const hasGroups = sorted.some((st) => st.name.includes('/'));
  let i = 0;
  for (const style of sorted) {
   try {
    const path = splitPath(style.name);
    if (hasGroups && path.top !== lastTop) {
      lastTop = path.top;
      const gr = tableRow(table);
      gr.fills = [solid(SURFACE)];
      const gc = cell(gr, SPEC_W + SAMPLE_W * columns.length, 'Group');
      gc.paddingTop = 8; gc.paddingBottom = 6;
      add(gc, text(path.top || 'Ungrouped', { size: 10, weight: 'Semi Bold', color: MUTED, upper: true }));
    }
    const row = tableRow(table);
    const bindings = textBindings(style);

    const spec = cell(row, SPEC_W, 'Spec');
    if (path.group) add(spec, text(path.group, { size: 10, color: FAINT }), 'FILL');
    add(spec, text(path.leaf, { weight: 'Semi Bold', size: 13 }), 'FILL');
    const parts = [
      `${style.fontName.family} ${style.fontName.style}`,
      `${formatNumber(style.fontSize)}px / ${describeLineHeight(style.lineHeight)}`,
      `tracking ${describeLetterSpacing(style.letterSpacing)}`,
    ];
    if (style.textCase && style.textCase !== 'ORIGINAL') parts.push(style.textCase.toLowerCase());
    if (style.textDecoration && style.textDecoration !== 'NONE') parts.push(style.textDecoration.toLowerCase());
    if (style.paragraphSpacing) parts.push(`¶ ${formatNumber(style.paragraphSpacing)}px`);
    add(spec, text(parts.join(' · '), { size: 11, mono: true, color: MUTED }), 'FILL');
    for (const line of await boundVariableLines(resolver, bindings as Record<string, VariableAlias | undefined>)) {
      add(spec, text(`↳ ${line}`, { size: 10, color: MUTED }), 'FILL');
    }
    if (style.description) add(spec, text(style.description, { size: 11, color: MUTED }), 'FILL');

    for (const mode of columns) {
      const c = cell(row, SAMPLE_W, mode ? `${style.name} · ${mode.name}` : style.name);
      c.paddingTop = 16; c.paddingBottom = 14;
      const tint = brandTint(mode?.brand ?? null, 0.04);
      if (tint) c.fills = [solid(tint)];
      if (mode && plan.collection) c.setExplicitVariableModeForCollection(plan.collection, mode.modeId);

      // values this mode resolves to
      const val = async (f: TextField) => (bindings[f] ? valueInMode(resolver, bindings[f]!, plan.collection, mode) : undefined);
      const family = (await val('fontFamily')) as string | undefined;
      const fontStyle = (await val('fontStyle')) as string | undefined;
      const weight = (await val('fontWeight')) as number | undefined;
      const size = ((await val('fontSize')) as number | undefined) ?? style.fontSize;
      const lh = (await val('lineHeight')) as number | undefined;
      const ls = (await val('letterSpacing')) as number | undefined;
      const fam = (typeof family === 'string' && family) || style.fontName.family;
      const styleName = (typeof fontStyle === 'string' && fontStyle) || style.fontName.style;

      // Append first, then apply the style, so it resolves in this cell's mode.
      const sample = text('Ag The quick brown fox 0123', { size: 16 });
      add(c, sample, 'FILL');
      let problem: string | null = null;
      try {
        await sample.setTextStyleIdAsync(style.id);
      } catch (e) {
        problem = plan.unavailableFamilies.has(fam)
          ? `font ${fam} is not available to Figma here`
          : `could not apply the style: ${e instanceof Error ? e.message : String(e)}`;
        warnings.push(`Text style "${style.name}"${mode ? ` (${mode.name})` : ''}: ${problem}`);
      }
      const resolvedParts = [
        `${fam} ${typeof weight === 'number' ? `${weight}` : styleName}`,
        `${formatNumber(size)}${lh !== undefined ? ` / ${formatNumber(lh)}` : ''}`,
      ];
      if (ls !== undefined) resolvedParts.push(`ls ${formatNumber(ls)}`);
      add(c, text(resolvedParts.join(' · '), { size: 10, mono: true, color: MUTED }), 'FILL');
      if (problem) add(c, text(`⚠ ${problem}`, { size: 10, color: LEVEL_COLORS.FAIL }), 'FILL');

      const sampleWeight = !problem && typeof sample.fontWeight === 'number' ? sample.fontWeight : null;
      const isBold = typeof weight === 'number' ? weight >= 700
        : sampleWeight !== null ? sampleWeight >= 700
        : /bold|black|heavy|ultra/i.test(styleName) && !/semi|demi/i.test(styleName);
      const req = requiredContrastFor(size, isBold);
      const a11y = add(c, frame('a11y', { dir: 'HORIZONTAL', gap: 6, crossAlign: 'CENTER', wrap: true }), 'FILL');
      add(a11y, pill(req.large ? 'Large text · 3:1' : 'Body text · 4.5:1', req.large ? LEVEL_COLORS.AA18 : LEVEL_COLORS.APCA, WHITE));
    }
   } catch (e) {
    if (e instanceof CancelledError) throw e;
    console.error(`[Variables Printer] text style ${safeName(style)} failed:`, e);
    warnings.push(`Text style "${safeName(style)}" could not be printed: ${errorText(e)}`);
    const row = tableRow(table);
    const c = cell(row, SPEC_W + SAMPLE_W * columns.length, 'Failed');
    add(c, text(`⚠ ${safeName(style)}: ${errorText(e)}`, { size: 11, color: LEVEL_COLORS.FAIL }), 'FILL');
   }
    i++;
    await progress.step(W.text * columns.length, `${i} / ${sorted.length} · ${style.name}`);
  }
  return section;
}

// ---------------------------------------------------------------------------
// Effect styles (shadows, blurs)
// ---------------------------------------------------------------------------
function describeEffect(e: Effect): string {
  const vis = 'visible' in e && e.visible === false ? ' (hidden)' : '';
  switch (e.type) {
    case 'DROP_SHADOW':
    case 'INNER_SHADOW': {
      const c = toRGBA01(e.color);
      const spread = 'spread' in e && typeof e.spread === 'number' ? e.spread : 0;
      return `${e.type === 'DROP_SHADOW' ? 'Drop shadow' : 'Inner shadow'} · x ${formatNumber(e.offset.x)} y ${formatNumber(e.offset.y)} blur ${formatNumber(e.radius)} spread ${formatNumber(spread)} · ${toHex(c)} ${Math.round(c.a * 100)}%${vis}`;
    }
    case 'LAYER_BLUR':
      return `Layer blur · ${formatNumber(e.radius)}${vis}`;
    case 'BACKGROUND_BLUR':
      return `Background blur · ${formatNumber(e.radius)}${vis}`;
    default:
      return `${(e as { type: string }).type}${vis}`;
  }
}

async function renderEffectStyles(input: RenderInput): Promise<FrameNode> {
  const { effectStyles, resolver, warnings, progress } = input;
  await progress.phaseStart(`Effect styles · ${effectStyles.length}`);
  const section = topFrame(input, 'Effect styles');
  add(section, text(`Effect styles · ${effectStyles.length}`, { weight: 'Bold', size: 28 }));
  const grid = add(section, frame('Cards', { dir: 'HORIZONTAL', gap: 24, wrap: true }), 1088);
  grid.counterAxisSpacing = 24;
  const sorted = [...effectStyles].sort((a, b) => naturalCompare(a.name, b.name));
  let i = 0;
  for (const style of sorted) {
    const card = add(grid, frame(style.name, { gap: 12, padding: 16, stroke: BORDER, radius: 12, fill: PAGE_BG }), 320);
    const stage = add(card, frame('Preview', { dir: 'VERTICAL', fill: SURFACE_2, radius: 8, align: 'CENTER', crossAlign: 'CENTER', padding: 28 }), 'FILL', 150);
    const subject = frame('Subject', { dir: 'NONE', fill: PAGE_BG, radius: 10 });
    subject.resize(180, 80);
    add(stage, subject);
    try {
      await subject.setEffectStyleIdAsync(style.id);
    } catch (e) {
      subject.effects = style.effects;
      warnings.push(`Effect style "${style.name}": applied effects directly (${String(e)}).`);
    }
    const path = splitPath(style.name);
    if (path.group) add(card, text(path.group, { size: 10, color: FAINT }), 'FILL');
    add(card, text(path.leaf, { weight: 'Semi Bold', size: 13 }), 'FILL');
    for (const e of style.effects) {
      add(card, text(describeEffect(e), { size: 11, mono: true, color: MUTED }), 'FILL');
      const bound = (e as { boundVariables?: Record<string, VariableAlias | undefined> }).boundVariables;
      for (const line of await boundVariableLines(resolver, bound)) add(card, text(`↳ ${line}`, { size: 10, color: MUTED }), 'FILL');
    }
    if (!style.effects.length) add(card, text('No effects', { size: 11, color: MUTED }));
    if (style.description) add(card, text(style.description, { size: 11, color: MUTED }), 'FILL');
    i++;
    await progress.step(W.effect, `${i} / ${sorted.length} · ${style.name}`);
  }
  return section;
}

// ---------------------------------------------------------------------------
// Colour styles: same role and pairing rules as variables, using style names
// ---------------------------------------------------------------------------
function describePaint(p: Paint): string {
  switch (p.type) {
    case 'SOLID': {
      const c = toRGBA01({ ...p.color, a: p.opacity ?? 1 });
      return `${toHex(c)}${c.a < 1 ? ` ${Math.round(c.a * 100)}%` : ''}`;
    }
    case 'GRADIENT_LINEAR':
    case 'GRADIENT_RADIAL':
    case 'GRADIENT_ANGULAR':
    case 'GRADIENT_DIAMOND':
      return `${p.type.replace('GRADIENT_', '').toLowerCase()} gradient · ${p.gradientStops.map((s) => toHex(toRGBA01(s.color))).join(' → ')}`;
    case 'IMAGE':
      return `image · ${p.scaleMode.toLowerCase()}`;
    default:
      return (p as { type: string }).type.toLowerCase();
  }
}

function solidOf(style: PaintStyle): RGBA01 | null {
  const p = style.paints.find((x): x is SolidPaint => x.type === 'SOLID' && x.visible !== false);
  return p ? toRGBA01({ ...p.color, a: p.opacity ?? 1 }) : null;
}

async function renderPaintStyles(input: RenderInput): Promise<{ frame: FrameNode; stats: Stats }> {
  const { paintStyles, resolver, config, progress } = input;
  await progress.phaseStart(`Colour styles · ${paintStyles.length}`);
  const section = topFrame(input, 'Colour styles');
  const stats = newStats();
  add(section, text(`Colour styles · ${paintStyles.length}`, { weight: 'Bold', size: 28 }));
  const solids = paintStyles.filter((s) => solidOf(s));
  const model = buildModel(solids, (s) => s.name, config);
  const hasPairs = [...model.pairs.values()].some((p) => p.bgs.length);
  const summary = add(section, text(hasPairs ? 'Accessibility: …' : 'No text/icon and background styles recognised, so no contrast pairs are checked.', { size: 13, color: MUTED }));
  const table = add(section, frame('Table', { gap: 0, stroke: BORDER, radius: 8, clip: true }), 'HUG');
  const SW_W = 160, VAL_W = 380;
  const sorted = [...paintStyles].sort((a, b) => naturalCompare(a.name, b.name));
  let i = 0;
  for (const style of sorted) {
    const row = tableRow(table);
    const path = splitPath(style.name);
    const nc = cell(row, NAME_W, style.name);
    if (path.group) add(nc, text(path.group, { size: 10, color: FAINT }), 'FILL');
    add(nc, text(path.leaf, { weight: 'Semi Bold', size: 13 }), 'FILL');
    const role = model.role.get(style);
    if (role && role !== 'other') add(nc, text(roleLabel(role), { size: 10, color: MUTED }), 'FILL');
    if (style.description) add(nc, text(style.description, { size: 11, color: MUTED }), 'FILL');
    const swCell = cell(row, SW_W, 'Swatch');
    const sw = swatch('Swatch', null, 'FILL', 40);
    sw.fills = style.paints.length ? [...style.paints] : [];
    add(swCell, sw, 'FILL', 40);
    const val = cell(row, VAL_W, 'Value');
    for (const p of style.paints) {
      add(val, text(describePaint(p), { size: 11, mono: true }), 'FILL');
      const bound = (p as { boundVariables?: Record<string, VariableAlias | undefined> }).boundVariables;
      for (const line of await boundVariableLines(resolver, bound)) add(val, text(`↳ ${line}`, { size: 10, color: MUTED }), 'FILL');
    }
    const fg = solidOf(style);
    const pairing = model.pairs.get(style);
    if (fg && (role === 'text' || role === 'icon') && pairing?.bgs.length) {
      const bgs = pairing.bgs.map((b) => { const c = solidOf(b); return { name: b.name, color: c ? (c.a < 1 ? composite(c, WHITE) : c) : null }; });
      const exempt = isExempt(style.name);
      const results = scorePairs(fg, role, bgs, exempt);
      tally(stats, results, exempt, 'styles');
      renderPairs(val, fg, role, results, config.contrast.showApca);
    }
    i++;
    await progress.step(W.paint, `${i} / ${sorted.length} · ${style.name}`);
  }
  if (hasPairs) {
    summary.characters = `Accessibility: ${stats.checks} pairs checked · ${stats.pass} pass · ${stats.fail} fail${stats.exempt ? ` · ${stats.exempt} exempt` : ''}`;
    summary.fills = [solid(stats.fail ? LEVEL_COLORS.FAIL : PASS)];
  }
  return { frame: section, stats };
}

// ---------------------------------------------------------------------------
// Placement: frames side by side, top-aligned, to the right of existing content
// ---------------------------------------------------------------------------
export function findPreviousOutputs(page: PageNode): SceneNode[] {
  return page.children.filter((n) => n.getPluginData(PLUGIN_DATA_KEY) === '1');
}

export const FRAME_GAP = 160;

export function placeRow(page: PageNode, frames: FrameNode[], at?: { x: number; y: number }): void {
  const mine = new Set<SceneNode>(frames);
  let x: number;
  let y: number;
  if (at) {
    ({ x, y } = at);
  } else {
    let maxRight = -Infinity;
    let minTop = Infinity;
    for (const n of page.children) {
      if (mine.has(n)) continue;
      maxRight = Math.max(maxRight, n.x + n.width);
      minTop = Math.min(minTop, n.y);
    }
    x = isFinite(maxRight) ? Math.round(maxRight + 400) : 0;
    y = isFinite(minTop) ? Math.round(minTop) : 0;
  }
  for (const f of frames) {
    page.appendChild(f);
    f.x = x;
    f.y = y;
    x += Math.round(f.width) + FRAME_GAP;
  }
}

export { detectBrand };
