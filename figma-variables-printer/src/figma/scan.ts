// Finds the colour combinations that are really used: text and icon layers and what is behind them.
import { isLargeText, toHex, type RGBA01 } from '../lib/color';
import { addSighting, MAX_PAIRS_PER_FILE, type UsageFile, type UsagePair, type UsageRef } from '../lib/usage';
import type { Progress } from './progress';
import { PLUGIN_DATA_KEY } from './render';

export type ScanScope = 'pages' | 'selection';
/**
 * components: inside main components and component sets only (fastest; skips every placed copy)
 * instances: also inside instances placed on the pages
 * all: every layer
 */
export type ScanLook = 'components' | 'instances' | 'all';

export interface ScanOptions {
  scope: ScanScope;
  /** pages to scan when scope is 'pages'; empty = the current page */
  pageIds?: string[];
  look: ScanLook;
}

const ICON_TYPES = ['VECTOR', 'BOOLEAN_OPERATION', 'STAR', 'POLYGON', 'ELLIPSE', 'LINE'] as const;
const FG_TYPES = ['TEXT', ...ICON_TYPES] as const;
const FG_TYPE_SET = new Set<string>(FG_TYPES);
/** shapes larger than this are artwork or backgrounds, not icons */
const MAX_ICON_SIZE = 64;
const COMPONENTISH = new Set(['COMPONENT', 'COMPONENT_SET', 'INSTANCE']);

type AnyNode = SceneNode & {
  fills?: ReadonlyArray<Paint> | PluginAPI['mixed'];
  strokes?: ReadonlyArray<Paint>;
  children?: ReadonlyArray<SceneNode>;
  opacity?: number;
};

export interface ScanStats {
  layers: number;
  sightings: number;
  unbound: number;
  noBackground: number;
}

/** Scans and returns one file's usage record. */
export async function scanUsage(opts: ScanOptions, progress: Progress, warnings: string[]): Promise<{ file: UsageFile; stats: ScanStats }> {
  // hidden layers inside instances are never checked; letting Figma skip them makes searches much faster
  const before = figma.skipInvisibleInstanceChildren;
  figma.skipInvisibleInstanceChildren = true;
  try {
    return await scanPages(opts, progress, warnings);
  } finally {
    figma.skipInvisibleInstanceChildren = before;
  }
}

async function scanPages(opts: ScanOptions, progress: Progress, warnings: string[]): Promise<{ file: UsageFile; stats: ScanStats }> {
  const pairs = new Map<string, UsagePair>();
  const stats: ScanStats = { layers: 0, sightings: 0, unbound: 0, noBackground: 0 };
  const vars = new Map<string, Promise<{ key?: string; name?: string }>>();
  const varInfo = (id: string) => {
    let p = vars.get(id);
    if (!p) {
      p = figma.variables.getVariableByIdAsync(id).then((v) => (v ? { key: v.key, name: v.name } : {}), () => ({}));
      vars.set(id, p);
    }
    return p;
  };

  // Step 1: load pages (only needed for "All pages"; each load is async and reported).
  const wanted = new Set(opts.pageIds ?? []);
  const pages: PageNode[] = opts.scope === 'pages' && wanted.size ? figma.root.children.filter((p) => wanted.has(p.id)) : [figma.currentPage];
  const loaded: PageNode[] = [];
  progress.setSpan(0, 10, pages.length);
  for (const [k, page] of pages.entries()) {
    await progress.phaseStart(`Step 1 of 4 · Loading pages`, `Page ${k + 1} / ${pages.length} · "${page.name}"`);
    if (page !== figma.currentPage) {
      try { await page.loadAsync(); } catch (e) { warnings.push(`Page "${page.name}" could not be loaded: ${e instanceof Error ? e.message : String(e)}`); continue; }
    }
    loaded.push(page);
    await progress.step(1);
  }

  // Step 2: find text and vector layers, one frame / component at a time so Figma never blocks for long.
  const units: { page: PageNode; node: SceneNode; path: string }[] = [];
  for (const page of loaded) {
    if (opts.scope === 'pages' && opts.look === 'components') {
      // only main components: one fast native search per page, then each component on its own
      await progress.phaseStart('Step 2 of 4 · Finding components', `"${page.name}"`);
      for (const c of page.findAllWithCriteria({ types: ['COMPONENT_SET', 'COMPONENT'] })) {
        if (c.type === 'COMPONENT' && c.parent?.type === 'COMPONENT_SET') continue; // searched with its set
        if (topOf(c)?.getPluginData(PLUGIN_DATA_KEY) === '1') continue;
        units.push({ page, node: c, path: `"${page.name}" › "${c.name}"` });
      }
      continue;
    }
    const roots = opts.scope === 'selection' ? [...page.selection] : [...page.children];
    for (const n of roots) if (n.getPluginData(PLUGIN_DATA_KEY) !== '1') splitUnits(n, page, `"${page.name}"`, units, 0);
  }
  const batches: { page: PageNode; nodes: SceneNode[] }[] = [];
  progress.setSpan(10, 25, units.length);
  await progress.phaseStart('Step 2 of 4 · Finding text and icon layers', `${units.length.toLocaleString()} frames and components`);
  let found = 0;
  for (const [k, u] of units.entries()) {
    // say what is next before the (synchronous) search, so a slow frame shows by name
    await progress.step(0, `${k + 1} / ${units.length} · ${u.path} · ${found.toLocaleString()} layers so far`);
    const nodes: SceneNode[] = FG_TYPE_SET.has(u.node.type) ? [u.node] : [];
    if ('findAllWithCriteria' in u.node) nodes.push(...(u.node as ChildrenMixin).findAllWithCriteria({ types: [...FG_TYPES] }));
    found += nodes.length;
    const last = batches[batches.length - 1];
    if (last && last.page === u.page) last.nodes.push(...nodes); else batches.push({ page: u.page, nodes });
    await progress.step(1);
  }
  const total = found;
  if (opts.scope === 'selection' && !total) warnings.push('Nothing selected: select components or frames to scan, or scan the page.');

  // Step 3: read colours and backgrounds.
  progress.setSpan(25, 95, total);
  await progress.phaseStart('Step 3 of 4 · Reading colours and backgrounds', `${total.toLocaleString()} text and vector layers`);
  const cache = new ScanCache();
  let truncated = false;
  let i = 0;
  for (const { page, nodes } of batches) {
    const canvas = canvasRef(page);
    for (const node of nodes) {
      i++;
      try {
        await scanNode(node as AnyNode, canvas, opts, pairs, stats, varInfo, cache);
      } catch (e) {
        // one odd layer must not stop the scan
        if (stats.layers < 3) warnings.push(`Layer "${node.name}" skipped: ${e instanceof Error ? e.message : String(e)}`);
      }
      scanCounter.layers = i;
      if (pairs.size >= MAX_PAIRS_PER_FILE) { truncated = true; break; }
      await progress.step(1, `${i.toLocaleString()} / ${total.toLocaleString()} layers · ${pairs.size.toLocaleString()} combinations · ${cache.where(node)}`);
    }
    if (truncated) break;
  }
  if (truncated) warnings.push(`Stopped at ${MAX_PAIRS_PER_FILE} combinations; scan pages one at a time for the rest.`);

  const file: UsageFile = {
    id: fileId(),
    name: figma.root.name,
    scannedAt: new Date().toISOString(),
    scope: `${scopeLabel(opts, loaded)} · ${opts.look === 'components' ? 'main components' : opts.look === 'instances' ? 'components and instances' : 'all layers'}`,
    layers: stats.layers,
    pairs: [...pairs.values()],
    truncated: truncated || undefined,
  };
  return { file, stats };
}

/** Layers checked so far, shown in the panel while scanning. */
export const scanCounter = { layers: 0 };

const CONTAINERS = new Set(['SECTION', 'FRAME', 'GROUP']);
/** frames with more children than this are split so one search never takes long */
const SPLIT_OVER = 8;

/** Breaks sections and big layout frames into their children; components and instances stay whole. */
function splitUnits(n: SceneNode, page: PageNode, path: string, out: { page: PageNode; node: SceneNode; path: string }[], depth: number): void {
  const kids = 'children' in n ? (n as ChildrenMixin).children : null;
  if (kids && depth < 4 && CONTAINERS.has(n.type) && (n.type === 'SECTION' || kids.length > SPLIT_OVER)) {
    if (n.visible === false) return;
    const here = `${path} › "${n.name}"`;
    // the container's own fill matters only as a background; its children are searched one by one
    for (const c of kids) splitUnits(c, page, here, out, depth + 1);
    return;
  }
  out.push({ page, node: n, path: `${path} › "${n.name}"` });
}

interface Ancestry {
  hidden: boolean;
  /** inside a printout made by this plugin */
  ours: boolean;
  /** outermost component set / component above */
  component: string | null;
  /** outermost instance above */
  instance: string | null;
  /** top-level frame on the page */
  top: string | null;
}

/**
 * Remembers what was read about parents and siblings: many layers share them, and reading a
 * parent's children again for every layer makes big component sets very slow.
 */
class ScanCache {
  private kids = new Map<string, { list: ReadonlyArray<SceneNode>; index: Map<string, number> }>();
  private fill = new Map<string, RawRef | null>();
  private boxes = new Map<string, Rect | null>();
  private names = new Map<string, string>();
  private anc = new Map<string, Ancestry>();

  /** Facts about a node and everything above it, computed once per node. */
  ancestry(n: BaseNode): Ancestry {
    const hit = this.anc.get(n.id);
    if (hit) return hit;
    let a: Ancestry;
    if (n.type === 'PAGE' || n.type === 'DOCUMENT' || !n.parent) {
      a = { hidden: false, ours: false, component: null, instance: null, top: null };
    } else {
      const up = this.ancestry(n.parent);
      const atTop = n.parent.type === 'PAGE';
      const isComponent = n.type === 'COMPONENT_SET' || (n.type === 'COMPONENT' && n.parent.type !== 'COMPONENT_SET');
      a = {
        hidden: up.hidden || (n as SceneNode).visible === false,
        ours: up.ours || (atTop && n.getPluginData(PLUGIN_DATA_KEY) === '1'),
        component: up.component ?? (isComponent ? n.name : null),
        instance: up.instance ?? (n.type === 'INSTANCE' ? n.name : null),
        top: up.top ?? (atTop ? n.name : null),
      };
    }
    this.anc.set(n.id, a);
    return a;
  }

  children(p: BaseNode & ChildrenMixin): { list: ReadonlyArray<SceneNode>; index: Map<string, number> } {
    let c = this.kids.get(p.id);
    if (!c) {
      const list = p.children;
      c = { list, index: new Map(list.map((n, k) => [n.id, k])) };
      this.kids.set(p.id, c);
    }
    return c;
  }

  box(n: SceneNode): Rect | null {
    if (!this.boxes.has(n.id)) this.boxes.set(n.id, n.absoluteBoundingBox);
    return this.boxes.get(n.id) ?? null;
  }

  /** The top visible fill as a background layer; null when the node paints nothing. */
  topFill(n: AnyNode): RawRef | null {
    if (this.fill.has(n.id)) return this.fill.get(n.id)!;
    let r: RawRef | null = null;
    const fills = n.fills;
    if (fills && fills !== figma.mixed) {
      const visible = fills.filter((p) => p.visible !== false && (p.opacity ?? 1) > 0);
      if (visible.length) {
        const top = visible[visible.length - 1];
        const layerOpacity = n.opacity ?? 1;
        r = top.type === 'SOLID' ? { paint: top, opacity: layerOpacity } : { paint: null, opacity: 1 };
      }
    }
    this.fill.set(n.id, r);
    return r;
  }

  /** "Button" for progress: the nearest component name above, cached. */
  where(n: SceneNode): string {
    const p = n.parent;
    if (!p) return '';
    let w = this.names.get(p.id);
    if (w === undefined) {
      w = '';
      for (let q: BaseNode | null = p; q && q.type !== 'PAGE'; q = q.parent) {
        if (q.type === 'COMPONENT_SET' || q.type === 'COMPONENT' || q.type === 'INSTANCE') w = q.name;
      }
      this.names.set(p.id, w);
    }
    return w;
  }
}

export function fileId(): string {
  const key = (figma as { fileKey?: string }).fileKey;
  return key ? `file:${key}` : `name:${figma.root.name}`;
}

function scopeLabel(opts: ScanOptions, pages: PageNode[]): string {
  if (opts.scope === 'selection') return 'Selection';
  return pages.length === 1 ? `Page "${pages[0].name}"` : `${pages.length} pages`;
}

function topOf(n: BaseNode): BaseNode | null {
  let q: BaseNode | null = n;
  while (q && q.parent && q.parent.type !== 'PAGE') q = q.parent;
  return q;
}

async function scanNode(
  node: AnyNode, canvas: UsageRef, opts: ScanOptions, pairs: Map<string, UsagePair>, stats: ScanStats,
  varInfo: (id: string) => Promise<{ key?: string; name?: string }>, cache: ScanCache,
): Promise<void> {
  if (!node.visible) return;
  const isText = node.type === 'TEXT';
  if (!isText && (node.width > MAX_ICON_SIZE || node.height > MAX_ICON_SIZE)) return;

  // Walk up once: visibility, where it lives, and the background stack.
  const ctx = context(node, canvas, cache);
  if (!ctx) return; // hidden ancestor
  if (opts.look !== 'all' && !ctx.inComponent) return;
  stats.layers++;

  const fgs: { paint: SolidPaint; size?: number; large?: boolean }[] = [];
  if (isText) {
    const t = node as unknown as TextNode;
    if (t.fills === figma.mixed || t.fontSize === figma.mixed || t.fontWeight === figma.mixed) {
      for (const seg of t.getStyledTextSegments(['fills', 'fontSize', 'fontWeight'])) {
        const p = topSolid(seg.fills);
        if (p) fgs.push({ paint: p, size: seg.fontSize, large: isLargeText(seg.fontSize, seg.fontWeight >= 700) });
      }
    } else {
      const p = topSolid(t.fills as ReadonlyArray<Paint>);
      const size = t.fontSize as number;
      if (p) fgs.push({ paint: p, size, large: isLargeText(size, (t.fontWeight as number) >= 700) });
    }
  } else {
    const f = node.fills !== figma.mixed ? topSolid(node.fills) : null;
    const s = node.strokes && node.strokes.length ? topSolid(node.strokes) : null;
    if (f) fgs.push({ paint: f });
    if (s && (!f || s.boundVariables?.color?.id !== f.boundVariables?.color?.id)) fgs.push({ paint: s });
  }
  if (!fgs.length) return;

  const bg = await resolveRefs(ctx.backgrounds, varInfo);
  if (bg.some((r) => r.canvas)) stats.noBackground++;
  for (const f of fgs) {
    const id = f.paint.boundVariables?.color?.id;
    if (!id) { stats.unbound++; continue; }
    const info = await varInfo(id);
    const fg: UsageRef = { id, key: info.key, name: info.name, hex: hexOf(f.paint), a: (f.paint.opacity ?? 1) * (node.opacity ?? 1) };
    addSighting(pairs, isText ? 'text' : 'icon', fg, bg, ctx.where, isText && f.size !== undefined ? { size: f.size, large: !!f.large } : undefined);
    stats.sightings++;
  }
}

interface RawRef { paint: SolidPaint | null; opacity: number; canvas?: UsageRef }

/** Background stack (nearest first, until opaque), where the layer lives, and if it is shown at all. */
function context(node: AnyNode, canvas: UsageRef, cache: ScanCache): { backgrounds: RawRef[]; where: string; inComponent: boolean } | null {
  if (!node.parent) return null;
  const anc = cache.ancestry(node.parent);
  if (anc.hidden || anc.ours) return null;
  const box = node.absoluteBoundingBox;
  const backgrounds: RawRef[] = [];
  let opaque = false;
  const push = (n: AnyNode): void => {
    if (opaque) return;
    const r = cache.topFill(n);
    if (!r) return;
    backgrounds.push(r);
    if (!r.paint || (r.paint.opacity ?? 1) * r.opacity >= 0.999) opaque = true;
  };

  // walk up only until something opaque is behind the layer
  let child: BaseNode = node;
  let parent: (BaseNode & ChildrenMixin) | null = node.parent;
  while (!opaque && parent && parent.type !== 'PAGE' && parent.type !== 'DOCUMENT') {
    const p = parent as unknown as AnyNode;
    // shapes painted underneath the layer, inside the same parent
    if ('children' in p && box) {
      const kids = cache.children(p as unknown as BaseNode & ChildrenMixin);
      const idx = kids.index.get(child.id) ?? -1;
      for (let k = idx - 1; k >= 0 && !opaque; k--) {
        const s = kids.list[k] as AnyNode;
        if (!s.visible || s.type === 'TEXT') continue;
        if (!cache.topFill(s)) continue; // paints nothing: cheap skip before reading its bounds
        if (!covers(cache.box(s), box)) continue;
        push(s);
      }
    }
    push(p);
    child = parent;
    parent = parent.parent;
  }
  const where = anc.component ?? anc.instance ?? anc.top ?? '';
  // transparent: nothing painted behind the layer; kept per component so a background can be chosen for it
  if (!opaque) backgrounds.push({ paint: null, opacity: 1, canvas: { ...canvas, in: where } });
  const inComponent = !!(anc.component || anc.instance) || COMPONENTISH.has(node.type);
  return { backgrounds, where, inComponent };
}

function covers(outer: Rect | null, inner: Rect): boolean {
  if (!outer) return false;
  const e = 0.5;
  return outer.x <= inner.x + e && outer.y <= inner.y + e && outer.x + outer.width >= inner.x + inner.width - e && outer.y + outer.height >= inner.y + inner.height - e;
}

async function resolveRefs(raw: RawRef[], varInfo: (id: string) => Promise<{ key?: string; name?: string }>): Promise<UsageRef[]> {
  const out: UsageRef[] = [];
  for (const r of raw) {
    if (r.canvas) { out.push(r.canvas); continue; }
    if (!r.paint) { out.push({ hex: '#000000', a: 1, complex: true }); continue; }
    const id = r.paint.boundVariables?.color?.id;
    const ref: UsageRef = { hex: hexOf(r.paint), a: (r.paint.opacity ?? 1) * r.opacity };
    if (id) { const info = await varInfo(id); ref.id = id; if (info.key) ref.key = info.key; if (info.name) ref.name = info.name; }
    out.push(ref);
  }
  return out;
}

function topSolid(paints: ReadonlyArray<Paint> | undefined): SolidPaint | null {
  if (!paints) return null;
  for (let k = paints.length - 1; k >= 0; k--) {
    const p = paints[k];
    if (p.visible === false || (p.opacity ?? 1) === 0) continue;
    return p.type === 'SOLID' ? p : null;
  }
  return null;
}

function hexOf(p: SolidPaint): string {
  return toHex({ r: p.color.r, g: p.color.g, b: p.color.b, a: 1 } as RGBA01);
}

function canvasRef(page: PageNode): UsageRef {
  const b = page.backgrounds?.find((p): p is SolidPaint => p.type === 'SOLID' && p.visible !== false);
  return { hex: b ? hexOf(b) : '#FFFFFF', a: 1, canvas: true, name: 'page canvas' };
}
