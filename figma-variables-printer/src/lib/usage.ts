// Colour combinations found in real layers ("usage"), stored across files in clientStorage.
//
// A scan walks text and icon layers, reads the colour variable bound to their fill, and finds what
// is painted behind them (a sibling shape underneath, or the fill of a parent frame). The pair is
// stored by variable *key*, which is the same in the library file and in files that use the
// library, so a scan of a components file can be used when printing the tokens file.

export const USAGE_STORAGE_KEY = 'variables-printer-usage-v1';
export const MAX_PAIRS_PER_FILE = 20000;
export const MAX_WHERE = 6;

/** A colour as seen in a layer: a variable (key / id / name) and the colour it showed at scan time. */
export interface UsageRef {
  key?: string;
  id?: string;
  name?: string;
  /** colour seen in the layer at scan time, #RRGGBB */
  hex: string;
  /** paint opacity × layer opacity */
  a: number;
  /** the page canvas: no shape behind the layer, so the real background is unknown */
  canvas?: boolean;
  /** an image or gradient: contrast cannot be computed */
  complex?: boolean;
}

export interface UsagePair {
  role: 'text' | 'icon';
  fg: UsageRef;
  /** backgrounds from nearest to farthest, ending with the first opaque one */
  bg: UsageRef[];
  count: number;
  /** smallest text size seen with this pair (text only) */
  minSize?: number;
  /** every use of this pair is large text (≥ 24 px, or ≥ 18.66 px bold) */
  allLarge?: boolean;
  /** components (or top-level frames) the pair was found in */
  where: string[];
  whereTotal: number;
}

export interface UsageFile {
  id: string;
  name: string;
  scannedAt: string;
  scope: string;
  layers: number;
  pairs: UsagePair[];
  truncated?: boolean;
}

export interface UsageStore {
  version: 1;
  files: Record<string, UsageFile>;
}

export interface UsageFileSummary {
  id: string;
  name: string;
  scannedAt: string;
  scope: string;
  layers: number;
  pairs: number;
}

export const emptyStore = (): UsageStore => ({ version: 1, files: {} });

export function asStore(raw: unknown): UsageStore {
  if (raw && typeof raw === 'object' && (raw as UsageStore).version === 1 && typeof (raw as UsageStore).files === 'object') return raw as UsageStore;
  return emptyStore();
}

export function summarise(store: UsageStore): UsageFileSummary[] {
  return Object.values(store.files)
    .map((f) => ({ id: f.id, name: f.name, scannedAt: f.scannedAt, scope: f.scope, layers: f.layers, pairs: f.pairs.length }))
    .sort((a, b) => b.scannedAt.localeCompare(a.scannedAt));
}

export const refId = (r: UsageRef): string =>
  r.canvas ? 'canvas' : r.complex ? 'complex' : r.key ? `k:${r.key}` : r.id ? `i:${r.id}` : `#${r.hex}@${Math.round(r.a * 100)}`;

export function pairId(p: Pick<UsagePair, 'role' | 'fg' | 'bg'>): string {
  const fgA = p.fg.a < 0.995 ? `@${Math.round(p.fg.a * 100)}` : '';
  return `${p.role}|${refId(p.fg)}${fgA}|${p.bg.map(refId).join('>')}`;
}

/** Adds one sighting of a pair to a map of pairs. */
export function addSighting(
  into: Map<string, UsagePair>, role: 'text' | 'icon', fg: UsageRef, bg: UsageRef[], where: string, text?: { size: number; large: boolean },
): void {
  const id = pairId({ role, fg, bg });
  let p = into.get(id);
  if (!p) {
    p = { role, fg, bg, count: 0, where: [], whereTotal: 0 };
    if (role === 'text') p.allLarge = true;
    into.set(id, p);
  }
  p.count++;
  if (role === 'text' && text) {
    p.minSize = p.minSize === undefined ? text.size : Math.min(p.minSize, text.size);
    p.allLarge = !!p.allLarge && text.large;
  } else if (role === 'text') {
    p.allLarge = false;
  }
  if (where && !p.where.includes(where)) {
    p.whereTotal++;
    if (p.where.length < MAX_WHERE) p.where.push(where);
  }
}

/** Merges pairs from several files into one list (same pair in two files → counts add up). */
export function mergePairs(files: UsageFile[]): UsagePair[] {
  const out = new Map<string, UsagePair>();
  for (const f of files) {
    for (const p of f.pairs) {
      const id = pairId(p);
      const cur = out.get(id);
      if (!cur) { out.set(id, { ...p, where: [...p.where] }); continue; }
      cur.count += p.count;
      if (p.minSize !== undefined) cur.minSize = cur.minSize === undefined ? p.minSize : Math.min(cur.minSize, p.minSize);
      if (cur.role === 'text') cur.allLarge = !!cur.allLarge && !!p.allLarge;
      for (const w of p.where) {
        if (cur.where.includes(w)) continue;
        cur.whereTotal++;
        if (cur.where.length < MAX_WHERE) cur.where.push(w);
      }
      cur.whereTotal = Math.max(cur.whereTotal, cur.where.length);
    }
  }
  return [...out.values()];
}

/** Index of pairs by the foreground variable (key and id both point at the same list). */
export function indexByForeground(pairs: UsagePair[]): Map<string, UsagePair[]> {
  const idx = new Map<string, UsagePair[]>();
  const push = (k: string, p: UsagePair) => { const l = idx.get(k); if (l) { if (!l.includes(p)) l.push(p); } else idx.set(k, [p]); };
  for (const p of pairs) {
    if (p.fg.key) push(`k:${p.fg.key}`, p);
    if (p.fg.id) push(`i:${p.fg.id}`, p);
  }
  return idx;
}

/** WCAG minimum for a found pair: icons and large text 3:1, other text 4.5:1. */
export function usageRequirement(p: Pick<UsagePair, 'role' | 'allLarge'>): { min: number; label: string } {
  if (p.role === 'icon') return { min: 3, label: 'icon ≥ 3:1' };
  return p.allLarge ? { min: 3, label: 'large text ≥ 3:1' } : { min: 4.5, label: 'text ≥ 4.5:1' };
}
