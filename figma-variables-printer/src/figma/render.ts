import {
  apcaContrast, apcaLevel, composite, parseHex, readableTextOn, requiredContrastFor,
  toHex, wcagContrast, wcagLevel, wcagLevelLabel, WHITE, type RGBA01,
} from '../lib/color';
import {
  classifyNumber, detectBrand, formatNumber, naturalCompare, numberCategoryLabel, splitPath,
  type BrandSpec, type NumberCategory,
} from '../lib/classify';
import { colorRole, isExempt, pairBackgrounds, requirement, type ColorRole, type Pairing } from '../lib/roles';
import type { Config } from '../lib/types';
import { isColorValue, Resolver, toRGBA01, type Resolved } from './resolve';
import {
  ACCENT, add, BORDER, FAINT, frame, INK, LEVEL_COLORS, MUTED, PAGE_BG, pill, solid, SURFACE, SURFACE_2,
  swatch, text,
} from './nodes';
import { withTimeout, type Progress } from './progress';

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
const MAX_PAIRS_SHOWN = 4;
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
  pairs: Map<T, { bgs: T[]; how: Pairing['how'] }>;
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
  const pairs = new Map<T, { bgs: T[]; how: Pairing['how'] }>();
  const usedBy = new Map<T, number>();
  if (bgs.length || others.length) {
    for (const [fg, p] of pairBackgrounds(fgs, bgs, others)) {
      const list = p.bgs.map((n) => byName.get(n)!).filter(Boolean);
      pairs.set(byName.get(fg)!, { bgs: list, how: p.how });
      for (const b of list) usedBy.set(b, (usedBy.get(b) ?? 0) + 1);
    }
  }
  return { role, pairs, usedBy };
}

function roleLabel(r: ColorRole): string {
  return r === 'text' ? 'Text' : r === 'icon' ? 'Icon' : r === 'bg' ? 'Background' : 'Other';
}
const ROLE_ORDER: ColorRole[] = ['text', 'icon', 'bg', 'other'];

// ---------------------------------------------------------------------------
// Public entry: one frame per section, laid out side by side by the caller
// ---------------------------------------------------------------------------
export async function renderSheet(input: RenderInput): Promise<RenderResult> {
  const { config, collections, warnings, progress } = input;
  progress.setTotal(planUnits(input));
  const frames: FrameNode[] = [];
  const total = newStats();
  try {
    await progress.phaseStart('Overview');
    frames.push(renderOverview(input));
    for (const data of collections) {
      const { frame: f, stats } = await renderCollection(data, input);
      frames.push(f);
      mergeStats(total, stats);
    }
    if (config.sections.textStyles && input.textStyles.length) frames.push(await renderTextStyles(input));
    if (config.sections.effectStyles && input.effectStyles.length) frames.push(await renderEffectStyles(input));
    if (config.sections.paintStyles && input.paintStyles.length) {
      const { frame: f, stats } = await renderPaintStyles(input);
      frames.push(f);
      mergeStats(total, stats);
    }
  } catch (e) {
    // Cancelled or failed: never leave half-built frames on the canvas.
    for (const f of frames) f.remove();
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
function planUnits(input: RenderInput): number {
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
  if (sections.textStyles) total += input.textStyles.length * W.text;
  if (sections.effectStyles) total += input.effectStyles.length * W.effect;
  if (sections.paintStyles) total += input.paintStyles.length * W.paint;
  return total;
}

function topFrame(input: RenderInput, section: string): FrameNode {
  const f = frame(`${input.config.title || 'Tokens'} · ${section}`, { dir: 'VERTICAL', gap: 40, padding: 64, fill: PAGE_BG });
  f.setPluginData(PLUGIN_DATA_KEY, '1');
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

  const a11y = add(root, frame('How to read the accessibility results', { gap: 10 }), 640);
  add(a11y, text('How the accessibility check works', { size: 11, weight: 'Semi Bold', color: MUTED, upper: true }));
  const rules = [
    'Only semantic collections are checked. Global and primitive tokens are printed without scores, because a raw palette colour has no fixed background.',
    'Each colour is recognised as text, icon or background from its name (e.g. text/…, icon/…, bg/…, surface/…).',
    'Text and icons are checked against the backgrounds they are meant for, in the same brand mode: "text/on-brand" is checked on "bg/brand", "text/inverse" on "bg/inverse", and plain text such as "text/default" on all other backgrounds.',
    'Text needs 4.5:1 (WCAG 1.4.3, AA). Icons need 3:1 (WCAG 1.4.11, non-text). Disabled tokens are shown but exempt.',
    'Each cell shows the worst pairs first. The chip previews the real combination.',
  ];
  for (const r of rules) add(a11y, text(`•  ${r}`, { size: 12, color: INK, lineHeight: 18 }), 'FILL');

  const legend = add(root, frame('Legend', { dir: 'HORIZONTAL', gap: 24, wrap: true }), 640);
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
    add(apca, text('|Lc| 75 body · 60 large · 45 non-text', { size: 11, color: MUTED }));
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
  const summary = add(head, text(data.a11y ? 'Accessibility: …' : 'No accessibility check: global / primitive tokens have no fixed background.', { size: 13, color: MUTED }));

  const byType = groupBy(data.variables, (v) => v.resolvedType);
  const order: PrintableType[] = ['COLOR', 'FLOAT', 'STRING', 'BOOLEAN'];
  const motion = (byType.get('EASING')?.length ?? 0) + (byType.get('TIMING')?.length ?? 0);
  if (motion) add(head, text(`${motion} motion (easing / timing) variable${motion === 1 ? '' : 's'} not printed.`, { size: 11, color: FAINT }));
  const enabled: Record<PrintableType, boolean> = {
    COLOR: config.sections.colors, FLOAT: config.sections.numbers, STRING: config.sections.strings, BOOLEAN: config.sections.booleans,
  };
  const colors = byType.get('COLOR') ?? [];
  const model = data.a11y ? buildModel(colors, (v) => v.name, config) : null;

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
        const title = r === 'other' ? `Other colours · ${list.length}` : `${roleLabel(r)} colours · ${list.length}`;
        await renderTable(section, data, list, type, title, input, { model, stats });
      }
    } else {
      const label = type === 'COLOR' ? 'Colours' : type === 'STRING' ? 'Strings' : 'Booleans';
      await renderTable(section, data, vars, type, `${label} · ${vars.length}`, input, {});
    }
  }

  if (config.sections.contrastMatrix && model && colors.length) {
    await renderContrastMatrices(section, data, colors, model, input);
  }

  if (data.a11y) {
    const fgCount = colors.filter((v) => { const r = model!.role.get(v); return r === 'text' || r === 'icon'; }).length;
    if (!stats.checks) {
      summary.characters = fgCount
        ? 'Accessibility: no backgrounds recognised, nothing to pair. Adjust the background pattern in the plugin.'
        : 'Accessibility: no text or icon colours recognised in this collection.';
    } else {
      const perMode = data.modes.filter((m) => stats.failByMode.get(m.modeId)).map((m) => `${m.name} ${stats.failByMode.get(m.modeId)}`).join(', ');
      summary.characters = `Accessibility: ${stats.checks} pairs checked · ${stats.pass} pass · ${stats.fail} fail${perMode ? ` (${perMode})` : ''}${stats.exempt ? ` · ${stats.exempt} exempt` : ''}`;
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

function modeHeaderCell(row: FrameNode, mode: ModeInfo, w: number): void {
  const c = cell(row, w, `Mode · ${mode.name}`);
  if (mode.brand) {
    const bg = parseHex(mode.brand.badgeBg);
    if (bg) c.fills = [solid({ ...bg, a: 0.12 })];
  }
  add(c, text(mode.name, { weight: 'Semi Bold', size: 13 }), 'FILL');
  if (mode.brand) add(c, brandPill(mode.brand));
}

interface TableOpts {
  category?: NumberCategory;
  model?: A11yModel<Variable>;
  stats?: Stats;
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
    renderNameCell(row, v, path, config.showMeta, opts.model);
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

function renderNameCell(row: FrameNode, v: Variable, path: ReturnType<typeof splitPath>, showMeta: boolean, model?: A11yModel<Variable>): void {
  const c = cell(row, NAME_W, v.name);
  if (path.group) add(c, text(path.group, { size: 10, color: FAINT }), 'FILL');
  const nameRow = add(c, frame('name', { dir: 'HORIZONTAL', gap: 6, crossAlign: 'CENTER', wrap: true }), 'FILL');
  add(nameRow, text(path.leaf, { weight: 'Semi Bold', size: 13 }));
  if (v.hiddenFromPublishing) add(nameRow, pill('hidden', SURFACE_2, MUTED));
  if (model) {
    const r = model.role.get(v);
    if (r === 'text' || r === 'icon') {
      const p = model.pairs.get(v);
      const req = requirement(r);
      add(c, text(isExempt(v.name) ? `${roleLabel(r)} · disabled, exempt from WCAG` : `${roleLabel(r)} · needs ${req.label}`, { size: 10, color: MUTED }), 'FILL');
      if (p) {
        const how = p.how === 'context' ? 'its own background' : p.how === 'default' ? 'default backgrounds' : 'all backgrounds (no name match)';
        add(c, text(`checked on ${p.bgs.length} · ${how}`, { size: 10, color: p.how === 'all' ? LEVEL_COLORS.AA18 : MUTED }), 'FILL');
      }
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
  for (const r of results.slice(0, MAX_PAIRS_SHOWN)) {
    const line = add(list, frame(`on ${r.name}`, { dir: 'HORIZONTAL', gap: 6, crossAlign: 'CENTER' }), 'FILL');
    add(line, pairChip(fg, r.bg, role));
    add(line, text(splitPath(r.name).leaf, { size: 10, color: MUTED }), 'FILL');
    add(line, pill(r.label, r.color, r.color === SURFACE_2 ? MUTED : WHITE));
    if (showApca) add(line, text(`Lc ${Math.round(r.lc)}`, { size: 9, mono: true, color: apcaLevel(r.lc) === 'FAIL' ? FAINT : MUTED }));
  }
  if (results.length > MAX_PAIRS_SHOWN) add(list, text(`+ ${results.length - MAX_PAIRS_SHOWN} more, all ${results.every((r) => r.pass) ? 'passing' : 'listed worst first'}`, { size: 10, color: FAINT }));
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
  const valueRow = add(c, frame('value', { dir: 'HORIZONTAL', gap: 8, crossAlign: 'CENTER' }), 'FILL');
  if (color) {
    add(valueRow, text(toHex(color), { mono: true, size: 12 }));
    if (color.a < 1) add(valueRow, text(`${Math.round(color.a * 100)}%`, { mono: true, size: 11, color: MUTED }));
  } else {
    add(valueRow, text('—', { mono: true, size: 12, color: MUTED }));
  }
  aliasLine(c, resolved);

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
      const sq = frame('opacity', { dir: 'NONE', fill: INK, stroke: { r: 0, g: 0, b: 0, a: 0.25 }, radius: 4 });
      sq.resize(40, 40);
      sq.opacity = Math.min(1, Math.max(0, n <= 1 ? n : n / 100));
      add(c, sq);
    }
  }
  aliasLine(c, resolved);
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
    add(block, text(`Rows: text and icon colours (${fgs.length}). Columns: backgrounds (${bgs.length}). Solid cells are the intended pairs; faded cells are combinations the tokens are not meant for.${clipped ? ` Clipped to ${max} per axis.` : ''}`, { size: 11, color: MUTED }), 720);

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
      const intended = new Set(model.pairs.get(fgVar)?.bgs ?? []);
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

async function renderTextStyles(input: RenderInput): Promise<FrameNode> {
  const { textStyles, resolver, warnings, progress } = input;
  await progress.phaseStart(`Text styles · ${textStyles.length}`);
  const section = topFrame(input, 'Text styles');
  add(section, text(`Text styles · ${textStyles.length}`, { weight: 'Bold', size: 28 }));
  add(section, text('Text styles carry no colour. The last line states the contrast the style needs from its text colour: 3:1 for large text (≥ 24 px, or ≥ 18.66 px bold), otherwise 4.5:1 for AA.', { size: 12, color: MUTED }), 860);
  const table = add(section, frame('Table', { gap: 0, stroke: BORDER, radius: 8, clip: true }), 'HUG');
  const SAMPLE_W = 560, SPEC_W = 320;
  const sorted = [...textStyles].sort((a, b) => naturalCompare(a.name, b.name));
  let lastTop: string | null = null;
  const hasGroups = sorted.some((s) => s.name.includes('/'));
  let i = 0;
  for (const style of sorted) {
    const path = splitPath(style.name);
    if (hasGroups && path.top !== lastTop) {
      lastTop = path.top;
      const gr = tableRow(table);
      gr.fills = [solid(SURFACE)];
      const gc = cell(gr, SAMPLE_W + SPEC_W, 'Group');
      gc.paddingTop = 8; gc.paddingBottom = 6;
      add(gc, text(path.top || 'Ungrouped', { size: 10, weight: 'Semi Bold', color: MUTED, upper: true }));
    }
    const row = tableRow(table);
    const sampleCell = cell(row, SAMPLE_W, 'Sample');
    sampleCell.paddingTop = 16; sampleCell.paddingBottom = 16;
    const sample = text('Ag — The quick brown fox jumps over the lazy dog 0123456789', { size: 16 });
    let fontOk = true;
    try {
      progress.emit();
      await withTimeout(figma.loadFontAsync(style.fontName), 15000, `Font ${style.fontName.family} ${style.fontName.style}`);
      await sample.setTextStyleIdAsync(style.id);
    } catch (e) {
      fontOk = false;
      warnings.push(`Text style "${style.name}": font ${style.fontName.family} ${style.fontName.style} could not be loaded (${e instanceof Error ? e.message : String(e)}); sample uses Inter.`);
    }
    add(sampleCell, sample, 'FILL');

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
    if (!fontOk) add(spec, text('⚠ font unavailable in this file', { size: 10, color: LEVEL_COLORS.FAIL }), 'FILL');
    for (const line of await boundVariableLines(resolver, style.boundVariables as Record<string, VariableAlias | undefined> | undefined)) {
      add(spec, text(`↳ ${line}`, { size: 10, color: MUTED }), 'FILL');
    }
    if (style.description) add(spec, text(style.description, { size: 11, color: MUTED }), 'FILL');

    const weight = fontOk && typeof sample.fontWeight === 'number' ? sample.fontWeight : null;
    const styleName = style.fontName.style;
    const isBold = weight !== null ? weight >= 700 : /bold|black|heavy|ultra/i.test(styleName) && !/semi|demi/i.test(styleName);
    const req = requiredContrastFor(style.fontSize, isBold);
    const a11y = add(spec, frame('a11y', { dir: 'HORIZONTAL', gap: 6, crossAlign: 'CENTER', wrap: true }), 'FILL');
    add(a11y, pill(req.large ? 'Large text' : 'Body text', req.large ? LEVEL_COLORS.AA18 : LEVEL_COLORS.APCA, WHITE));
    add(a11y, text(`needs ≥ ${req.aa}:1 for AA · ≥ ${req.aaa}:1 for AAA${isBold ? ' · bold' : ''}`, { size: 10, color: MUTED }));
    i++;
    await progress.step(W.text, `${i} / ${sorted.length} · ${style.name}`);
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
