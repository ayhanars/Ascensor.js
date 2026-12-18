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
  /** transparent: nothing painted behind the layer (only the page canvas) */
  canvas?: boolean;
  /** transparent layers: the component they were found in */
  in?: string;
  /** background chosen in the plugin for transparent layers, not found in the layer itself */
  assumed?: boolean;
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

/** A colour variable that can be chosen as the background of transparent layers. */
export interface BackgroundChoice {
  name: string;
  key?: string;
  id?: string;
  hex?: string;
}

/** "colour/bg/page", "color-background-page" and "Color / Background / Page" compare equal. */
export function normaliseName(name: string): string {
  return name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
    .map((w) => (w === 'colour' || w === 'colors' || w === 'colours' ? 'color' : w === 'bg' || w === 'backgrounds' ? 'background' : w))
    .join('');
}

/** Finds the choice matching a typed name: exact (normalised) first, then by ending, then by contents. */
export function findChoice(choices: BackgroundChoice[], typed: string): BackgroundChoice | null {
  const t = normaliseName(typed);
  if (!t) return null;
  return choices.find((c) => normaliseName(c.name) === t)
    ?? choices.find((c) => normaliseName(c.name).endsWith(t) || t.endsWith(normaliseName(c.name)))
    ?? choices.find((c) => normaliseName(c.name).includes(t))
    ?? null;
}

/** Components with transparent text / icon layers, for choosing their background. */
export function transparentGroups(pairs: UsagePair[]): { where: string; layers: number; colours: number }[] {
  const by = new Map<string, { where: string; layers: number; colours: Set<string> }>();
  for (const p of pairs) {
    const c = p.bg.find((r) => r.canvas);
    if (!c) continue;
    const w = c.in ?? '';
    const g = by.get(w) ?? { where: w, layers: 0, colours: new Set<string>() };
    g.layers += p.count;
    g.colours.add(refId(p.fg));
    by.set(w, g);
  }
  return [...by.values()].map((g) => ({ where: g.where, layers: g.layers, colours: g.colours.size })).sort((a, b) => a.where.localeCompare(b.where));
}

/**
 * Replaces the transparent end of each background stack by the chosen background.
 * `choose(component)` returns the background, or null to leave those layers unscored.
 */
export function applyBackgrounds(pairs: UsagePair[], choose: (where: string) => BackgroundChoice | null): UsagePair[] {
  const out: UsagePair[] = pairs.map((p) => {
    const k = p.bg.findIndex((r) => r.canvas);
    if (k < 0) return p;
    const choice = choose(p.bg[k].in ?? '');
    if (!choice) return p;
    const ref: UsageRef = { name: choice.name, hex: choice.hex ?? '#FFFFFF', a: 1, assumed: true };
    if (choice.key) ref.key = choice.key;
    if (choice.id) ref.id = choice.id;
    return { ...p, bg: [...p.bg.slice(0, k), ref] };
  });
  return mergePairs([{ id: '', name: '', scannedAt: '', scope: '', layers: 0, pairs: out }]);
}

// ---------------------------------------------------------------------------
// JSON export / import
// ---------------------------------------------------------------------------
export const JSON_FORMAT = 'variables-printer/colour-combinations';

export interface CombinationsJson {
  format: typeof JSON_FORMAT;
  version: 1;
  file: string;
  scannedAt: string;
  scope: string;
  layers: number;
  /** background used for transparent layers, and per-component choices */
  transparent: { default: string | null; perComponent: Record<string, string | null> };
  pairs: UsagePair[];
}

export function toJson(file: UsageFile, transparent: CombinationsJson['transparent']): CombinationsJson {
  return { format: JSON_FORMAT, version: 1, file: file.name, scannedAt: file.scannedAt, scope: file.scope, layers: file.layers, transparent, pairs: file.pairs };
}

const isRef = (r: unknown): r is UsageRef => !!r && typeof r === 'object' && typeof (r as UsageRef).hex === 'string' && typeof (r as UsageRef).a === 'number';

/** Reads an exported file; throws with a readable message when it is not one. */
export function fromJson(raw: unknown, fileName: string): UsageFile {
  const j = raw as Partial<CombinationsJson>;
  if (!j || typeof j !== 'object' || j.format !== JSON_FORMAT) throw new Error(`${fileName} is not a colour combinations file exported by this plugin`);
  if (j.version !== 1) throw new Error(`${fileName}: unsupported version ${String(j.version)}`);
  if (!Array.isArray(j.pairs)) throw new Error(`${fileName}: no pairs`);
  const pairs: UsagePair[] = [];
  for (const p of j.pairs) {
    if (!p || (p.role !== 'text' && p.role !== 'icon') || !isRef(p.fg) || !Array.isArray(p.bg) || !p.bg.length || !p.bg.every(isRef)) continue;
    pairs.push({
      role: p.role, fg: p.fg, bg: p.bg, count: Math.max(1, Number(p.count) || 1),
      minSize: typeof p.minSize === 'number' ? p.minSize : undefined,
      allLarge: p.role === 'text' ? !!p.allLarge : undefined,
      where: Array.isArray(p.where) ? p.where.filter((w) => typeof w === 'string').slice(0, MAX_WHERE) : [],
      whereTotal: Number(p.whereTotal) || 0,
    });
  }
  if (!pairs.length) throw new Error(`${fileName}: no valid pairs`);
  const name = typeof j.file === 'string' && j.file ? j.file : fileName;
  const scannedAt = typeof j.scannedAt === 'string' ? j.scannedAt : new Date().toISOString();
  return { id: `json:${name}`, name, scannedAt, scope: typeof j.scope === 'string' ? j.scope : '', layers: Number(j.layers) || 0, pairs };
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
  r.canvas ? `canvas:${r.in ?? ''}` : r.complex ? 'complex' : r.key ? `k:${r.key}` : r.id ? `i:${r.id}` : `#${r.hex}@${Math.round(r.a * 100)}`;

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
