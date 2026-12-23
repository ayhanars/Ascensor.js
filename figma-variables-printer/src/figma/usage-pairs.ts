// Scores colour variables against the backgrounds they were found on in real layers.
import { composite, parseHex, WHITE, type RGBA01 } from '../lib/color';
import { splitPath } from '../lib/classify';
import { indexByForeground, mergePairs, usageRequirement, type UsageFileSummary, type UsagePair, type UsageRef } from '../lib/usage';
import { withTimeout } from './progress';
import { isColorValue, toRGBA01, type Resolver } from './resolve';

export interface UsageContext {
  index: Map<string, UsagePair[]>;
  files: UsageFileSummary[];
  pairCount: number;
  /** variables by key: local ones and those of printed library collections */
  varByKey: Map<string, Variable>;
  /** keys that could not be found or imported (their colour as scanned is used) */
  missing: Set<string>;
  /** leave out backgrounds that are only a hex value (no variable), e.g. showcase fills */
  skipRaw: boolean;
  scored: Map<Variable, ScoredPairs>;
}

export interface ScoredPairs {
  /** pairs to score, with hex-only layers taken out of the background when skipRaw is on */
  scored: UsagePair[];
  /** found only on a hex-only background (skipped) */
  raw: UsagePair[];
  /** transparent layers without a chosen background */
  canvas: UsagePair[];
  /** on an image or gradient */
  complex: UsagePair[];
}

/** A background layer that is only a hex value: no variable and not chosen in the plugin. */
export const isRawRef = (r: UsageRef) => !r.key && !r.id && !r.canvas && !r.complex && !r.assumed;

/** Sorts the pairs of one colour into scored and skipped, merging pairs that become the same. */
export function scoredPairsFor(ctx: UsageContext, v: Variable): ScoredPairs {
  const hit = ctx.scored.get(v);
  if (hit) return hit;
  const out: ScoredPairs = { scored: [], raw: [], canvas: [], complex: [] };
  const keep: UsagePair[] = [];
  for (const p of pairsFor(ctx, v)) {
    if (p.bg.some((r) => r.complex)) { out.complex.push(p); continue; }
    if (p.bg.some((r) => r.canvas)) { out.canvas.push(p); continue; }
    if (!ctx.skipRaw || !p.bg.some(isRawRef)) { keep.push(p); continue; }
    // the opaque bottom layer is a hex-only fill: what is really behind is unknown, so skip
    if (isRawRef(p.bg[p.bg.length - 1])) { out.raw.push(p); continue; }
    // a translucent hex-only layer over a real background: check the real background
    keep.push({ ...p, bg: p.bg.filter((r) => !isRawRef(r)) });
  }
  out.scored = mergePairs([{ id: '', name: '', scannedAt: '', scope: '', layers: 0, pairs: keep }]);
  ctx.scored.set(v, out);
  return out;
}

export function makeUsageContext(pairs: UsagePair[], files: UsageFileSummary[], variables: Variable[], skipRaw = true): UsageContext {
  const varByKey = new Map<string, Variable>();
  for (const v of variables) if (v.key) varByKey.set(v.key, v);
  return { index: indexByForeground(pairs), files, pairCount: pairs.length, varByKey, missing: new Set(), skipRaw, scored: new Map() };
}

/** All found pairs whose foreground is this variable. */
export function pairsFor(ctx: UsageContext, v: Variable): UsagePair[] {
  const a = (v.key && ctx.index.get(`k:${v.key}`)) || [];
  const b = ctx.index.get(`i:${v.id}`) || [];
  if (!b.length) return a;
  return [...new Set([...a, ...b])];
}

const importCache = new Map<string, Promise<Variable | null>>();

async function variableOf(ctx: UsageContext, resolver: Resolver, ref: UsageRef): Promise<Variable | null> {
  if (ref.key) {
    const known = ctx.varByKey.get(ref.key);
    if (known) return known;
  }
  if (ref.id) {
    const v = await resolver.getVariable(ref.id);
    if (v) { if (v.key) ctx.varByKey.set(v.key, v); return v; }
  }
  if (ref.key && !ctx.missing.has(ref.key)) {
    let p = importCache.get(ref.key);
    if (!p) {
      p = withTimeout(figma.variables.importVariableByKeyAsync(ref.key), 8000, 'Importing variable').then((v) => v, () => null);
      importCache.set(ref.key, p);
    }
    const v = await p;
    if (v) { ctx.varByKey.set(ref.key, v); return v; }
    ctx.missing.add(ref.key);
  }
  return null;
}

export interface ShownMode { collectionId: string; modeId: string; name: string }

/** Colour of one found layer in a mode: its variable resolved in that mode, else the colour as scanned. */
export async function refColor(ctx: UsageContext, resolver: Resolver, ref: UsageRef, mode: ShownMode): Promise<{ color: RGBA01; live: boolean } | null> {
  if (ref.complex) return null;
  const v = ref.canvas ? null : await variableOf(ctx, resolver, ref);
  if (v) {
    const modeId = await resolver.modeIn(v, mode.collectionId, mode.modeId, mode.name);
    const r = await resolver.resolve(v, modeId, mode.name);
    if (isColorValue(r.value)) {
      const c = toRGBA01(r.value);
      return { color: { ...c, a: c.a * ref.a }, live: true };
    }
  }
  const c = parseHex(ref.hex);
  return c ? { color: { ...c, a: ref.a }, live: false } : null;
}

/** The background stack flattened to one opaque colour (farthest layer first). */
export async function backgroundColor(ctx: UsageContext, resolver: Resolver, stack: UsageRef[], mode: ShownMode): Promise<RGBA01 | null> {
  let base: RGBA01 = WHITE;
  for (let k = stack.length - 1; k >= 0; k--) {
    const c = await refColor(ctx, resolver, stack[k], mode);
    if (!c) return null;
    base = composite(c.color, base);
  }
  return base;
}

/** Transparent layers whose background was not chosen when exporting: not scored. */
export const onCanvasOnly = (p: UsagePair) => p.bg.some((r) => r.canvas);
export const onComplex = (p: UsagePair) => p.bg.some((r) => r.complex);

export function refLabel(ref: UsageRef): string {
  if (ref.canvas) return 'page canvas';
  if (ref.complex) return 'image / gradient';
  if (ref.name) return `${splitPath(ref.name).leaf}${ref.assumed ? ' (assumed)' : ''}`;
  return `${ref.hex}${ref.a < 0.995 ? ` ${Math.round(ref.a * 100)}%` : ''} (no variable)`;
}

/** "bg/brand" or "bg/overlay over bg/page" */
export function stackLabel(stack: UsageRef[]): string {
  const shown = stack.filter((r) => !r.canvas || stack.length === 1);
  return shown.map(refLabel).join(' over ');
}

export function whereLabel(p: UsagePair): string {
  const more = p.whereTotal - p.where.length;
  const list = p.where.filter(Boolean);
  if (!list.length) return `${p.count}×`;
  const extra = Math.max(0, list.length - 3) + Math.max(0, more);
  return `${list.slice(0, 3).join(', ')}${extra ? ` +${extra}` : ''}`;
}

export { usageRequirement };
