import {
  apcaContrast, apcaLevel, BLACK, composite, parseHex, readableTextOn, requiredContrastFor,
  toHex, wcagContrast, wcagLevel, wcagLevelLabel, WHITE, type RGBA01,
} from '../lib/color';
import {
  classifyNumber, DEFAULT_BG_PATTERN, DEFAULT_FG_PATTERN, detectBrand, formatNumber, naturalCompare,
  numberCategoryLabel, safeRegex, splitPath, type BrandSpec, type NumberCategory,
} from '../lib/classify';
import type { Config } from '../lib/types';
import { isColorValue, Resolver, toRGBA01, type Resolved } from './resolve';
import {
  ACCENT, add, BORDER, divider, FAINT, frame, INK, LEVEL_COLORS, MUTED, PAGE_BG, pill, solid, SURFACE, SURFACE_2,
  swatch, text, tick,
} from './nodes';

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
  progress: (message: string, pct?: number) => void;
}

const NAME_W = 280;
type PrintableType = 'COLOR' | 'FLOAT' | 'STRING' | 'BOOLEAN';
const COL_W: Record<PrintableType, number> = { COLOR: 272, FLOAT: 220, STRING: 240, BOOLEAN: 140 };

interface ContrastTarget {
  label: string;
  bg: RGBA01;
}

// ---------------------------------------------------------------------------
// Public entry
// ---------------------------------------------------------------------------
export async function renderSheet(input: RenderInput): Promise<FrameNode> {
  const { config, collections, resolver, warnings, progress } = input;
  const root = frame(config.title || 'Variables', { dir: 'VERTICAL', gap: 56, padding: 64, fill: PAGE_BG, radius: 0 });
  root.setPluginData(PLUGIN_DATA_KEY, '1');

  renderHeader(root, input);

  const totalSteps = collections.length + 3;
  let step = 0;
  for (const data of collections) {
    progress(`Rendering collection "${data.collection.name}"…`, (step++ / totalSteps) * 100);
    await renderCollection(root, data, input);
    await tick();
  }
  if (config.sections.textStyles && input.textStyles.length) {
    progress('Rendering text styles…', (step / totalSteps) * 100);
    await renderTextStyles(root, input);
  }
  step++;
  if (config.sections.effectStyles && input.effectStyles.length) {
    progress('Rendering effect styles…', (step / totalSteps) * 100);
    await renderEffectStyles(root, input);
  }
  step++;
  if (config.sections.paintStyles && input.paintStyles.length) {
    progress('Rendering paint styles…', (step / totalSteps) * 100);
    await renderPaintStyles(root, input);
  }
  if (!collections.length && !input.textStyles.length && !input.effectStyles.length && !input.paintStyles.length) {
    warnings.push('Nothing selected to print.');
  }
  void resolver;
  return root;
}

// ---------------------------------------------------------------------------
// Header & legend
// ---------------------------------------------------------------------------
function renderHeader(root: FrameNode, input: RenderInput): void {
  const { config, collections } = input;
  const header = add(root, frame('Header', { gap: 16 }), 'HUG');
  add(header, text(config.title || 'Variables', { weight: 'Bold', size: 32 }));
  const varCount = collections.reduce((n, c) => n + c.variables.length, 0);
  const date = new Date();
  const meta = `${input.fileName} · generated ${date.toISOString().slice(0, 10)} · ${collections.length} collection${collections.length === 1 ? '' : 's'} · ${varCount} variables · ${input.textStyles.length} text styles · ${input.effectStyles.length} effect styles`;
  add(header, text(meta, { size: 13, color: MUTED }));

  // Brand legend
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

  // Accessibility legend
  const legend = add(header, frame('Legend', { dir: 'HORIZONTAL', gap: 24, crossAlign: 'MIN', wrap: true }));
  const wcag = add(legend, frame('WCAG', { gap: 6 }));
  add(wcag, text('WCAG 2.2 contrast ratio', { size: 11, weight: 'Semi Bold', color: MUTED, upper: true }));
  const wrow = add(wcag, frame('levels', { dir: 'HORIZONTAL', gap: 6, crossAlign: 'CENTER' }));
  add(wrow, pill('AAA ≥ 7', LEVEL_COLORS.AAA, WHITE));
  add(wrow, pill('AA ≥ 4.5', LEVEL_COLORS.AA, WHITE));
  add(wrow, pill('AA large ≥ 3', LEVEL_COLORS.AA18, WHITE));
  add(wrow, pill('Fail < 3', LEVEL_COLORS.FAIL, WHITE));
  add(wcag, text('Large text = ≥ 24 px, or ≥ 18.66 px bold. Semi-transparent colours are composited over the compared background first.', { size: 11, color: MUTED }), 420);
  if (config.contrast.showApca) {
    const apca = add(legend, frame('APCA', { gap: 6 }));
    add(apca, text('APCA lightness contrast (Lc)', { size: 11, weight: 'Semi Bold', color: MUTED, upper: true }));
    const arow = add(apca, frame('levels', { dir: 'HORIZONTAL', gap: 6, crossAlign: 'CENTER' }));
    add(arow, pill('|Lc| ≥ 75 body text', LEVEL_COLORS.APCA, WHITE));
    add(arow, pill('≥ 60 large text', LEVEL_COLORS.APCA, WHITE));
    add(arow, pill('≥ 45 non-text / min', LEVEL_COLORS.APCA, WHITE));
    add(apca, text('Positive Lc: dark text on light background. Negative: light text on dark. Informative only; WCAG 2 remains the normative check.', { size: 11, color: MUTED }), 420);
  }
}

function brandPill(b: BrandSpec, size = 10): FrameNode {
  const bg = parseHex(b.badgeBg) ?? INK;
  const fg = parseHex(b.badgeFg) ?? readableTextOn(bg);
  return pill(b.name, bg, fg, { size, weight: 'Semi Bold' });
}

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------
async function renderCollection(root: FrameNode, data: CollectionData, input: RenderInput): Promise<void> {
  const { config } = input;
  const section = add(root, frame(`Collection · ${data.collection.name}`, { gap: 24 }), 'HUG');

  const head = add(section, frame('Collection header', { gap: 6 }));
  const titleRow = add(head, frame('title', { dir: 'HORIZONTAL', gap: 12, crossAlign: 'CENTER' }));
  add(titleRow, text(data.collection.name, { weight: 'Bold', size: 24 }));
  if (data.brand) add(titleRow, brandPill(data.brand, 12));
  if (data.isLibrary) add(titleRow, pill(`Library · ${data.libraryName ?? 'remote'}`, SURFACE_2, MUTED));
  const modeNames = data.modes.map((m) => m.name).join(', ');
  add(head, text(`${data.variables.length} variables · ${data.modes.length} mode${data.modes.length === 1 ? '' : 's'}: ${modeNames}`, { size: 13, color: MUTED }));

  const byType = groupBy(data.variables, (v) => v.resolvedType);
  const order: PrintableType[] = ['COLOR', 'FLOAT', 'STRING', 'BOOLEAN'];
  const motion = (byType.get('EASING')?.length ?? 0) + (byType.get('TIMING')?.length ?? 0);
  if (motion) add(head, text(`${motion} motion (easing / timing) variable${motion === 1 ? '' : 's'} not printed.`, { size: 11, color: FAINT }));
  const enabled: Record<PrintableType, boolean> = {
    COLOR: config.sections.colors, FLOAT: config.sections.numbers, STRING: config.sections.strings, BOOLEAN: config.sections.booleans,
  };

  for (const type of order) {
    const vars = byType.get(type);
    if (!vars || !vars.length || !enabled[type]) continue;
    vars.sort((a, b) => naturalCompare(a.name, b.name));
    if (type === 'FLOAT') {
      // Numbers are split by category so spacing, radii and sizes each get their own table.
      const cats = groupBy(vars, (v) => classifyNumber(v.name));
      const catOrder: NumberCategory[] = ['spacing', 'radius', 'size', 'stroke', 'typography', 'opacity', 'elevation', 'number'];
      for (const cat of catOrder) {
        const list = cats.get(cat);
        if (!list || !list.length) continue;
        await renderTable(section, data, list, type, `${numberCategoryLabel(cat)} · ${list.length}`, input, cat);
      }
    } else {
      const label = type === 'COLOR' ? 'Colours' : type === 'STRING' ? 'Strings' : 'Booleans';
      await renderTable(section, data, vars, type, `${label} · ${vars.length}`, input);
    }
  }

  if (config.sections.contrastMatrix && byType.get('COLOR')?.length) {
    await renderContrastMatrices(section, data, byType.get('COLOR')!, input);
  }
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

/** Resolves a variable in the context of a (possibly different) collection's mode. */
async function resolveInContext(resolver: Resolver, v: Variable, contextCollectionId: string, modeId: string, modeName: string): Promise<Resolved> {
  if (v.variableCollectionId === contextCollectionId) return resolver.resolve(v, modeId, modeName);
  const col = await resolver.getCollection(v.variableCollectionId);
  if (!col) return { value: null, chain: [], terminal: null, error: 'collection missing' };
  const byName = col.modes.find((m) => m.name.toLowerCase() === modeName.toLowerCase());
  const mid = byName ? byName.modeId : col.defaultModeId;
  return resolver.resolve(v, mid, modeName);
}

async function contrastTargets(data: CollectionData, mode: ModeInfo, input: RenderInput): Promise<ContrastTarget[]> {
  const { config, resolver } = input;
  const targets: ContrastTarget[] = [];
  if (config.contrast.vsWhite) targets.push({ label: 'on white', bg: WHITE });
  if (config.contrast.vsBlack) targets.push({ label: 'on black', bg: BLACK });
  if (config.contrast.vsVariableId) {
    const v = await resolver.getVariable(config.contrast.vsVariableId);
    if (v) {
      const r = await resolveInContext(resolver, v, data.collection.id, mode.modeId, mode.name);
      if (isColorValue(r.value)) {
        const bg = toRGBA01(r.value);
        targets.push({ label: `on ${splitPath(v.name).leaf}`, bg: bg.a < 1 ? composite(bg, WHITE) : bg });
      }
    }
  }
  return targets;
}

async function renderTable(
  section: FrameNode, data: CollectionData, vars: Variable[], type: PrintableType, title: string,
  input: RenderInput, category?: NumberCategory,
): Promise<void> {
  const { config, resolver, warnings } = input;
  const block = add(section, frame(title, { gap: 12 }), 'HUG');
  add(block, text(title, { weight: 'Semi Bold', size: 16 }));
  const table = add(block, frame('Table', { gap: 0, stroke: BORDER, radius: 8, clip: true }), 'HUG');
  const colW = COL_W[type];

  // header row
  const hr = tableRow(table, { header: true });
  const nameHead = cell(hr, NAME_W, 'Name');
  add(nameHead, text('Variable', { weight: 'Semi Bold', size: 13, color: MUTED }));
  for (const mode of data.modes) modeHeaderCell(hr, mode, colW);

  // contrast targets per mode (colors only)
  const targetsByMode = new Map<string, ContrastTarget[]>();
  if (type === 'COLOR') {
    for (const mode of data.modes) targetsByMode.set(mode.modeId, await contrastTargets(data, mode, input));
  }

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
    renderNameCell(row, v, path, config.showMeta);
    for (const mode of data.modes) {
      const c = cell(row, colW, `${v.name} · ${mode.name}`);
      let resolved: Resolved;
      try {
        resolved = await resolver.resolve(v, mode.modeId, mode.name);
      } catch (e) {
        resolved = { value: null, chain: [], terminal: null, error: String(e) };
      }
      if (type === 'COLOR') await renderColorCell(c, v, mode, data, resolved, targetsByMode.get(mode.modeId) ?? [], input);
      else if (type === 'FLOAT') renderNumberCell(c, resolved, category ?? 'number', colW);
      else if (type === 'STRING') renderStringCell(c, resolved);
      else renderBooleanCell(c, resolved);
      if (resolved.error) warnings.push(`${v.name} (${mode.name}): ${resolved.error}`);
    }
    if (++i % 12 === 0) await tick();
  }
}

function renderNameCell(row: FrameNode, v: Variable, path: ReturnType<typeof splitPath>, showMeta: boolean): void {
  const c = cell(row, NAME_W, v.name);
  if (path.group) add(c, text(path.group, { size: 10, color: FAINT }), 'FILL');
  const nameRow = add(c, frame('name', { dir: 'HORIZONTAL', gap: 6, crossAlign: 'CENTER', wrap: true }), 'FILL');
  add(nameRow, text(path.leaf, { weight: 'Semi Bold', size: 13 }));
  if (v.hiddenFromPublishing) add(nameRow, pill('hidden', SURFACE_2, MUTED));
  if (!showMeta) return;
  if (v.description) add(c, text(v.description, { size: 11, color: MUTED }), 'FILL');
  const web = v.codeSyntax?.WEB;
  if (web) add(c, text(web, { size: 10, mono: true, color: MUTED }), 'FILL');
}

function aliasLine(c: FrameNode, resolved: Resolved): void {
  if (resolved.chain.length) add(c, text(`↳ ${resolved.chain.join(' → ')}`, { size: 10, color: MUTED }), 'FILL');
  if (resolved.error) add(c, text(`⚠ ${resolved.error}`, { size: 10, color: LEVEL_COLORS.FAIL }), 'FILL');
}

async function renderColorCell(
  c: FrameNode, v: Variable, mode: ModeInfo, data: CollectionData, resolved: Resolved, targets: ContrastTarget[], input: RenderInput,
): Promise<void> {
  const color = isColorValue(resolved.value) ? toRGBA01(resolved.value) : null;
  const sw = swatch('Swatch', color, 'FILL', 40);
  add(c, sw, 'FILL', 40);
  if (input.config.bindSwatches && color) {
    // Keep the swatch live: bind the fill to the variable and pin the frame to this mode.
    try {
      const paint = figma.variables.setBoundVariableForPaint(solid({ ...color, a: 1 }), 'color', v);
      sw.fills = [paint];
      c.setExplicitVariableModeForCollection(data.collection, mode.modeId);
    } catch (e) {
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
  if (color && targets.length) {
    const list = add(c, frame('Contrast', { gap: 4 }), 'FILL');
    for (const t of targets) {
      const ratio = wcagContrast(color, t.bg);
      const level = wcagLevel(ratio);
      const line = add(list, frame(t.label, { dir: 'HORIZONTAL', gap: 6, crossAlign: 'CENTER' }), 'FILL');
      add(line, text(t.label, { size: 10, color: MUTED }), 64);
      add(line, pill(`${ratio.toFixed(2)} · ${wcagLevelLabel(level)}`, LEVEL_COLORS[level], WHITE));
      if (input.config.contrast.showApca) {
        const lc = apcaContrast(color, t.bg);
        const al = apcaLevel(lc);
        add(line, pill(`Lc ${Math.round(lc)}`, al === 'FAIL' ? SURFACE_2 : LEVEL_COLORS.APCA, al === 'FAIL' ? MUTED : WHITE, { mono: true }));
      }
    }
  }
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
// Contrast matrix (foreground-ish × background-ish colours), one per mode
// ---------------------------------------------------------------------------
async function renderContrastMatrices(section: FrameNode, data: CollectionData, colors: Variable[], input: RenderInput): Promise<void> {
  const { config, resolver, warnings } = input;
  const fgRe = safeRegex(config.matrix.fgPattern, new RegExp(DEFAULT_FG_PATTERN, 'i'));
  const bgRe = safeRegex(config.matrix.bgPattern, new RegExp(DEFAULT_BG_PATTERN, 'i'));
  const max = Math.max(2, Math.min(60, config.matrix.max || 30));
  let fgs = colors.filter((v) => fgRe.test(v.name)).sort((a, b) => naturalCompare(a.name, b.name));
  let bgs = colors.filter((v) => bgRe.test(v.name) && !fgs.includes(v)).sort((a, b) => naturalCompare(a.name, b.name));
  if (!fgs.length || !bgs.length) {
    warnings.push(`Contrast matrix skipped for "${data.collection.name}": ${fgs.length} foreground and ${bgs.length} background colours matched the patterns.`);
    return;
  }
  const clipped = fgs.length > max || bgs.length > max;
  fgs = fgs.slice(0, max);
  bgs = bgs.slice(0, max);

  const ROW_W = 200, CELL_W = 88, CELL_H = 60;
  for (const mode of data.modes) {
    const block = add(section, frame(`Contrast matrix · ${mode.name}`, { gap: 12 }), 'HUG');
    const t = add(block, frame('title', { dir: 'HORIZONTAL', gap: 10, crossAlign: 'CENTER' }));
    add(t, text(`Contrast matrix · ${mode.name}`, { weight: 'Semi Bold', size: 16 }));
    if (mode.brand) add(t, brandPill(mode.brand));
    add(block, text(`Rows: foreground colours (${fgs.length}). Columns: background colours (${bgs.length}). Each cell shows the WCAG ratio set in the actual pair; the stripe shows the level.${clipped ? ` Clipped to ${max} per axis.` : ''}`, { size: 11, color: MUTED }), 720);

    const resolvedBg: { v: Variable; c: RGBA01 | null }[] = [];
    for (const v of bgs) {
      const r = await resolver.resolve(v, mode.modeId, mode.name);
      const c = isColorValue(r.value) ? toRGBA01(r.value) : null;
      resolvedBg.push({ v, c: c ? (c.a < 1 ? composite(c, WHITE) : c) : null });
    }

    const grid = add(block, frame('Grid', { gap: 0, stroke: BORDER, radius: 8, clip: true }), 'HUG');
    const hr = tableRow(grid, { header: true });
    const corner = cell(hr, ROW_W, 'corner');
    add(corner, text('foreground ↓ / background →', { size: 10, color: MUTED }), 'FILL');
    for (const { v, c } of resolvedBg) {
      const hc = cell(hr, CELL_W, v.name);
      hc.paddingLeft = 8; hc.paddingRight = 8;
      add(hc, swatch('bg', c, 'FILL', 14, 3), 'FILL', 14);
      add(hc, text(splitPath(v.name).leaf, { size: 10, color: MUTED }), 'FILL');
    }

    let i = 0;
    for (const fgVar of fgs) {
      const r = await resolver.resolve(fgVar, mode.modeId, mode.name);
      const fg = isColorValue(r.value) ? toRGBA01(r.value) : null;
      const row = tableRow(grid);
      const nameCell = cell(row, ROW_W, fgVar.name);
      const nr = add(nameCell, frame('name', { dir: 'HORIZONTAL', gap: 8, crossAlign: 'CENTER' }), 'FILL');
      add(nr, swatch('fg', fg, 16, 16, 4));
      add(nr, text(splitPath(fgVar.name).leaf, { size: 11, weight: 'Medium' }), 'FILL');
      for (const { c: bg } of resolvedBg) {
        const cc = frame('pair', { gap: 2, padding: [8, 8, 0, 8], align: 'SPACE_BETWEEN', crossAlign: 'CENTER' });
        cc.fills = [solid(bg ?? SURFACE_2)];
        add(row, cc, CELL_W, CELL_H);
        if (fg && bg) {
          const ratio = wcagContrast(fg, bg);
          const level = wcagLevel(ratio);
          const inner = add(cc, frame('values', { gap: 0, crossAlign: 'CENTER' }));
          const ratioText = add(inner, text(ratio.toFixed(2), { size: 13, weight: 'Semi Bold', color: { ...fg, a: 1 } }));
          if (fg.a < 1) ratioText.opacity = fg.a;
          const lvl = add(inner, text(wcagLevelLabel(level), { size: 9, color: { ...fg, a: 1 } }));
          if (fg.a < 1) lvl.opacity = fg.a;
          add(cc, frame('stripe', { fill: LEVEL_COLORS[level] }), 'FILL', 4);
        } else {
          add(cc, text('—', { size: 12, color: MUTED }));
        }
      }
      if (++i % 8 === 0) await tick();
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

async function renderTextStyles(root: FrameNode, input: RenderInput): Promise<void> {
  const { textStyles, resolver, warnings } = input;
  const section = add(root, frame('Text styles', { gap: 16 }), 'HUG');
  add(section, text(`Text styles · ${textStyles.length}`, { weight: 'Bold', size: 24 }));
  add(section, text('Text styles carry no colour, so the accessibility column states the minimum WCAG contrast the style needs against its background (3:1 for large text, otherwise 4.5:1 for AA; 4.5:1 / 7:1 for AAA).', { size: 12, color: MUTED }), 860);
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
      await figma.loadFontAsync(style.fontName);
      await sample.setTextStyleIdAsync(style.id);
    } catch (e) {
      fontOk = false;
      warnings.push(`Text style "${style.name}": font ${style.fontName.family} ${style.fontName.style} could not be loaded; sample uses Inter.`);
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

    // Accessibility: is it "large text" under WCAG, and what contrast does it need?
    const weight = fontOk && typeof sample.fontWeight === 'number' ? sample.fontWeight : null;
    const styleName = style.fontName.style;
    const isBold = weight !== null ? weight >= 700 : /bold|black|heavy|ultra/i.test(styleName) && !/semi|demi/i.test(styleName);
    const req = requiredContrastFor(style.fontSize, isBold);
    const a11y = add(spec, frame('a11y', { dir: 'HORIZONTAL', gap: 6, crossAlign: 'CENTER', wrap: true }), 'FILL');
    add(a11y, pill(req.large ? 'Large text' : 'Body text', req.large ? LEVEL_COLORS.AA18 : LEVEL_COLORS.APCA, WHITE));
    add(a11y, text(`needs ≥ ${req.aa}:1 for AA · ≥ ${req.aaa}:1 for AAA${isBold ? ' · bold' : ''}`, { size: 10, color: MUTED }));
    if (++i % 6 === 0) await tick();
  }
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

async function renderEffectStyles(root: FrameNode, input: RenderInput): Promise<void> {
  const { effectStyles, resolver, warnings } = input;
  const section = add(root, frame('Effect styles', { gap: 16 }), 'HUG');
  add(section, text(`Effect styles · ${effectStyles.length}`, { weight: 'Bold', size: 24 }));
  const grid = add(section, frame('Cards', { dir: 'HORIZONTAL', gap: 24, wrap: true }), 'HUG');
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
    if (++i % 6 === 0) await tick();
  }
}

// ---------------------------------------------------------------------------
// Paint styles (colour styles): single column, with contrast against white/black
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

async function renderPaintStyles(root: FrameNode, input: RenderInput): Promise<void> {
  const { paintStyles, resolver, config } = input;
  const section = add(root, frame('Colour styles', { gap: 16 }), 'HUG');
  add(section, text(`Colour styles · ${paintStyles.length}`, { weight: 'Bold', size: 24 }));
  const table = add(section, frame('Table', { gap: 0, stroke: BORDER, radius: 8, clip: true }), 'HUG');
  const SW_W = 160, VAL_W = 360;
  const sorted = [...paintStyles].sort((a, b) => naturalCompare(a.name, b.name));
  const targets: ContrastTarget[] = [];
  if (config.contrast.vsWhite) targets.push({ label: 'on white', bg: WHITE });
  if (config.contrast.vsBlack) targets.push({ label: 'on black', bg: BLACK });
  let i = 0;
  for (const style of sorted) {
    const row = tableRow(table);
    const path = splitPath(style.name);
    renderStyleNameCell(row, style.name, path, style.description);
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
    const solidPaint = style.paints.find((p): p is SolidPaint => p.type === 'SOLID' && p.visible !== false);
    if (solidPaint && targets.length) {
      const color = toRGBA01({ ...solidPaint.color, a: solidPaint.opacity ?? 1 });
      const list = add(val, frame('Contrast', { dir: 'HORIZONTAL', gap: 6, wrap: true }), 'FILL');
      for (const t of targets) {
        const ratio = wcagContrast(color, t.bg);
        const level = wcagLevel(ratio);
        add(list, pill(`${t.label} ${ratio.toFixed(2)} · ${wcagLevelLabel(level)}`, LEVEL_COLORS[level], WHITE));
        if (config.contrast.showApca) {
          const lc = apcaContrast(color, t.bg);
          const al = apcaLevel(lc);
          add(list, pill(`Lc ${Math.round(lc)}`, al === 'FAIL' ? SURFACE_2 : LEVEL_COLORS.APCA, al === 'FAIL' ? MUTED : WHITE, { mono: true }));
        }
      }
    }
    if (++i % 10 === 0) await tick();
  }
}

function renderStyleNameCell(row: FrameNode, name: string, path: ReturnType<typeof splitPath>, description: string): void {
  const c = cell(row, NAME_W, name);
  if (path.group) add(c, text(path.group, { size: 10, color: FAINT }), 'FILL');
  add(c, text(path.leaf, { weight: 'Semi Bold', size: 13 }), 'FILL');
  if (description) add(c, text(description, { size: 11, color: MUTED }), 'FILL');
}

// ---------------------------------------------------------------------------
// Placement helpers
// ---------------------------------------------------------------------------
export function findPreviousOutputs(page: PageNode): SceneNode[] {
  return page.children.filter((n) => n.getPluginData(PLUGIN_DATA_KEY) === '1');
}

export function placeOnPage(page: PageNode, node: FrameNode, at?: { x: number; y: number }): void {
  page.appendChild(node);
  if (at) {
    node.x = at.x;
    node.y = at.y;
    return;
  }
  let maxRight = -Infinity;
  let minTop = Infinity;
  for (const n of page.children) {
    if (n === node) continue;
    maxRight = Math.max(maxRight, n.x + n.width);
    minTop = Math.min(minTop, n.y);
  }
  node.x = isFinite(maxRight) ? Math.round(maxRight + 200) : 0;
  node.y = isFinite(minTop) ? Math.round(minTop) : 0;
}

export { detectBrand, divider };
