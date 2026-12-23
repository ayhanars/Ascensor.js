// Plugin main thread: gathers variables & styles, talks to the UI, and renders the sheet.
import { assignBrands, DEFAULT_BRANDS, DEFAULT_FALLBACK_BRAND, detectBrand, type BrandSpec } from './lib/classify';
import { colorRole, defaultA11y, describeHow, DEFAULT_ROLE_PATTERNS, pairBackgrounds, type RolePatterns } from './lib/roles';
import type { CollectionSummary, Config, MainToUi, PageSummary, PairPreviewItem, ScanLook, ScanPrefs, UiToMain } from './lib/types';
import { created, loadBaseFonts } from './figma/nodes';
import { CancelledError, Progress, withTimeout } from './figma/progress';
import { findPreviousOutputs, placeRow, renderSheet, type CollectionData, type ModeInfo } from './figma/render';
import { Resolver } from './figma/resolve';
import { fileId, scanCounter, scanUsage } from './figma/scan';
import { makeUsageContext, type UsageContext } from './figma/usage-pairs';
import {
  applyBackgrounds, asStore, findChoice, fromJson, mergePairs, summarise, toJson, transparentGroups, USAGE_STORAGE_KEY,
  type BackgroundChoice, type UsageFile, type UsageStore,
} from './lib/usage';

const STORAGE_KEY = 'figma-variables-printer.config.v1';
const LIB_PREFIX = 'lib:';
const NET_TIMEOUT = 30000;

const post = (msg: MainToUi) => figma.ui.postMessage(msg);

const SCAN_PREFS_KEY = 'variables-printer-scan-prefs-v1';
/** pages that are rarely worth scanning: covers, archives, changelogs, playgrounds, dividers */
const SKIP_PAGE = /(^[\s\-–—_=.*•·]*$)|cover|thumbnail|archiv|deprecated|changelog|release ?notes|playground|sandbox|scratch|\bwip\b|\bold\b|graveyard|trash|^-{2,}|^—/i;

function pageList(): PageSummary[] {
  return figma.root.children.map((p) => ({ id: p.id, name: p.name, skipByDefault: SKIP_PAGE.test(p.name) }));
}

async function readScanPrefs(): Promise<Record<string, ScanPrefs>> {
  try { return ((await figma.clientStorage.getAsync(SCAN_PREFS_KEY)) as Record<string, ScanPrefs>) ?? {}; } catch { return {}; }
}

async function readUsage(): Promise<UsageStore> {
  try { return asStore(await figma.clientStorage.getAsync(USAGE_STORAGE_KEY)); } catch { return asStore(null); }
}

/** The run in progress, if any; `stop` messages flag it as cancelled. */
let active: Progress | null = null;
/** library collection key → library (file) name, filled when libraries are listed */
const libraryNames = new Map<string, string>();

/** Shown for a mode used by every brand. */
function allBrands(brands: BrandSpec[]): BrandSpec {
  return { name: brands.map((b) => b.name).join(' + ') || 'All brands', match: [], badgeBg: '#E6E8EB', badgeFg: '#2B2F33' };
}

function modeInfos(collection: VariableCollection, brands: BrandSpec[], fallback: string | null, modeIds?: string[], chosen?: Record<string, string>): ModeInfo[] {
  const assigned = assignBrands(collection.name, collection.modes.map((m) => m.name), brands, fallback);
  const pick = (modeId: string, auto: BrandSpec | null): BrandSpec | null => {
    const c = chosen?.[modeId];
    if (!c) return auto;
    if (c === '*both') return allBrands(brands);
    if (c === '*none') return null;
    return brands.find((b) => b.name === c) ?? auto;
  };
  return collection.modes
    .map((m, i) => ({ modeId: m.modeId, name: m.name, brand: pick(m.modeId, assigned[i]) }))
    .filter((m) => !modeIds || !modeIds.length || modeIds.includes(m.modeId));
}

interface LocalData {
  collections: VariableCollection[];
  byCollection: Map<string, Variable[]>;
}

/** Two bulk calls instead of one call per variable: much faster on large files. */
async function loadLocal(): Promise<LocalData> {
  const [collections, variables] = await Promise.all([
    figma.variables.getLocalVariableCollectionsAsync(),
    figma.variables.getLocalVariablesAsync(),
  ]);
  const byCollection = new Map<string, Variable[]>();
  for (const v of variables) {
    const list = byCollection.get(v.variableCollectionId);
    if (list) list.push(v); else byCollection.set(v.variableCollectionId, [v]);
  }
  // Keep the order the collection itself defines.
  for (const c of collections) {
    const order = new Map(c.variableIds.map((id, i) => [id, i]));
    byCollection.get(c.id)?.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  }
  return { collections, byCollection };
}

function roleSummary(collectionName: string, colorNames: string[], patterns: RolePatterns) {
  const roleCounts = { text: 0, icon: 0, bg: 0, border: 0 };
  for (const n of colorNames) {
    const r = colorRole(n, patterns);
    if (r !== 'other') roleCounts[r]++;
  }
  return { roleCounts, a11yDefault: defaultA11y(collectionName, colorNames, patterns) };
}

function summariseLocal(local: LocalData, brands: BrandSpec[], fallback: string | null, patterns: RolePatterns): CollectionSummary[] {
  return local.collections.map((c) => {
    const vars = local.byCollection.get(c.id) ?? [];
    const colorNames = vars.filter((v) => v.resolvedType === 'COLOR').map((v) => v.name);
    return {
      id: c.id,
      name: c.name,
      isLibrary: false,
      variableCount: vars.length,
      colorCount: colorNames.length,
      modes: modeInfos(c, brands, fallback).map((m) => ({ modeId: m.modeId, name: m.name, brand: m.brand?.name ?? null })),
      brand: detectBrand(c.name, brands)?.name ?? null,
      ...roleSummary(c.name, colorNames, patterns),
    };
  });
}

/**
 * Lists library collections WITHOUT importing anything: importing is slow, needs the network
 * and adds variables to the file, so it only happens for collections the user chose to print.
 */
async function listLibraries(brands: BrandSpec[], patterns: RolePatterns): Promise<CollectionSummary[]> {
  const libs = await withTimeout(figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync(), NET_TIMEOUT, 'Listing libraries');
  const results = await Promise.all(libs.map(async (lib): Promise<CollectionSummary | null> => {
    libraryNames.set(lib.key, lib.libraryName);
    try {
      const vars = await withTimeout(figma.teamLibrary.getVariablesInLibraryCollectionAsync(lib.key), NET_TIMEOUT, `Library "${lib.name}"`);
      if (!vars.length) return null;
      const colorNames = vars.filter((v) => v.resolvedType === 'COLOR').map((v) => v.name);
      return {
        id: LIB_PREFIX + lib.key,
        key: lib.key,
        name: lib.name,
        isLibrary: true,
        libraryName: lib.libraryName,
        variableCount: vars.length,
        colorCount: colorNames.length,
        modes: [],
        modesUnknown: true,
        brand: detectBrand(lib.name, brands)?.name ?? null,
        ...roleSummary(lib.name, colorNames, patterns),
      };
    } catch {
      return null;
    }
  }));
  return results.filter((r): r is CollectionSummary => !!r);
}

async function init(): Promise<void> {
  let saved: Partial<Config> | null = null;
  try {
    saved = (await figma.clientStorage.getAsync(STORAGE_KEY)) ?? null;
  } catch { /* ignore */ }
  const brands = saved?.brands?.length ? saved.brands : DEFAULT_BRANDS;
  const patterns = { ...DEFAULT_ROLE_PATTERNS, ...(saved?.roles ?? {}) };
  const fallback = saved && 'fallbackBrand' in saved ? saved.fallbackBrand ?? null : DEFAULT_FALLBACK_BRAND;
  const [local, textStyles, effectStyles, paintStyles] = await Promise.all([
    loadLocal(),
    figma.getLocalTextStylesAsync(),
    figma.getLocalEffectStylesAsync(),
    figma.getLocalPaintStylesAsync(),
  ]);
  post({
    type: 'ready',
    fileName: figma.root.name,
    collections: summariseLocal(local, brands, fallback, patterns),
    styles: { text: textStyles.length, effect: effectStyles.length, paint: paintStyles.length },
    savedConfig: saved,
    defaultRoles: DEFAULT_ROLE_PATTERNS,
    defaultFallbackBrand: DEFAULT_FALLBACK_BRAND,
    usage: summarise(await readUsage()),
    pages: pageList(),
    currentPageId: figma.currentPage.id,
    scanPrefs: (await readScanPrefs())[fileId()] ?? null,
  });
  // Libraries arrive separately so a slow network never blocks the panel.
  try {
    post({ type: 'libraries', collections: await listLibraries(brands, patterns) });
  } catch (e) {
    post({ type: 'libraries', collections: [], error: e instanceof Error ? e.message : String(e) });
  }
}

/** Imports one library collection's variables, reporting each import. */
async function importLibrary(key: string, progress: Progress, warnings: string[]): Promise<{ collection: VariableCollection; variables: Variable[] } | null> {
  await progress.phaseStart('Importing library variables', 'Fetching variable list…');
  const libVars = await withTimeout(figma.teamLibrary.getVariablesInLibraryCollectionAsync(key), NET_TIMEOUT, 'Library variable list');
  progress.setTotal(libVars.length);
  const variables: Variable[] = [];
  for (const lv of libVars) {
    try {
      variables.push(await withTimeout(figma.variables.importVariableByKeyAsync(lv.key), NET_TIMEOUT, `Import ${lv.name}`));
    } catch (e) {
      warnings.push(`Library variable ${lv.name} could not be imported: ${e instanceof Error ? e.message : String(e)}`);
    }
    await progress.step(1, `${variables.length} / ${libVars.length} · ${lv.name}`);
  }
  if (!variables.length) return null;
  const collection = await figma.variables.getVariableCollectionByIdAsync(variables[0].variableCollectionId);
  return collection ? { collection, variables } : null;
}

async function generate(config: Config): Promise<void> {
  if (active) return; // a run is already going
  const started = Date.now();
  const seconds = () => Math.round((Date.now() - started) / 100) / 10;
  const warnings: string[] = [];
  created.count = 0;
  const progress = new Progress((s) => post({ type: 'progress', ...s }), () => created.count);
  active = progress;
  try {
    try {
      await figma.clientStorage.setAsync(STORAGE_KEY, config);
    } catch { /* ignore */ }

    await progress.phaseStart('Loading fonts', 'Inter, Roboto Mono');
    await loadBaseFonts(warnings);

    await progress.phaseStart('Reading variables');
    const brands = config.brands?.length ? config.brands : DEFAULT_BRANDS;
    if (config.fallbackBrand === undefined) config = { ...config, fallbackBrand: DEFAULT_FALLBACK_BRAND };
    config = { ...config, roles: { ...DEFAULT_ROLE_PATTERNS, ...(config.roles ?? {}) } };
    const local = await loadLocal();
    const resolver = new Resolver();
    for (const c of local.collections) resolver.prime(c, local.byCollection.get(c.id) ?? []);

    const data: CollectionData[] = [];
    for (const sel of config.collections) {
      if (sel.id.startsWith(LIB_PREFIX)) {
        const key = sel.id.slice(LIB_PREFIX.length);
        const lib = await importLibrary(key, progress, warnings);
        if (!lib) { warnings.push(`Library collection ${sel.id} could not be imported.`); continue; }
        resolver.prime(lib.collection, lib.variables);
        data.push({ collection: lib.collection, variables: lib.variables, modes: modeInfos(lib.collection, brands, config.fallbackBrand), brand: detectBrand(lib.collection.name, brands), isLibrary: true, libraryName: libraryNames.get(key), a11y: !!sel.a11y });
        continue;
      }
      const collection = local.collections.find((c) => c.id === sel.id);
      if (!collection) { warnings.push(`Collection ${sel.id} no longer exists.`); continue; }
      const modes = modeInfos(collection, brands, config.fallbackBrand, sel.modeIds, config.modeBrands?.[collection.id]);
      if (!modes.length) continue;
      data.push({ collection, variables: local.byCollection.get(collection.id) ?? [], modes, brand: detectBrand(collection.name, brands), isLibrary: false, a11y: !!sel.a11y });
    }

    await progress.phaseStart('Reading styles');
    const [textStyles, effectStyles, paintStyles] = await Promise.all([
      config.sections.textStyles ? figma.getLocalTextStylesAsync() : Promise.resolve([] as TextStyle[]),
      config.sections.effectStyles ? figma.getLocalEffectStylesAsync() : Promise.resolve([] as EffectStyle[]),
      config.sections.paintStyles ? figma.getLocalPaintStylesAsync() : Promise.resolve([] as PaintStyle[]),
    ]);

    let usage: UsageContext | null = null;
    if ((config.pairSource ?? 'usage') === 'usage' && data.some((d) => d.a11y)) {
      const store = await readUsage();
      const files = Object.values(store.files);
      if (files.length) {
        const all = [...[...local.byCollection.values()].flat(), ...data.flatMap((d) => d.variables)];
        usage = makeUsageContext(mergePairs(files), summarise(store), all, config.contrast?.skipHexBackgrounds !== false);
      } else {
        warnings.push('No colour combination files loaded, so pairs were guessed from token names. Scan your library files in the "Scan library" tab, export the JSON, and load it here.');
      }
    }

    const page = figma.currentPage;
    const result = await renderSheet({
      config, fileName: figma.root.name, collections: data, textStyles, effectStyles, paintStyles, resolver, warnings, progress, usage,
    });
    if (usage?.missing.size) warnings.push(`${usage.missing.size} variable${usage.missing.size === 1 ? '' : 's'} from the combination files could not be found in this file or its libraries; their colour as scanned was used.`);

    // Only now, with the new sheet complete, take the old one away.
    progress.setTotal(0);
    await progress.phaseStart('Placing on canvas');
    let at: { x: number; y: number } | undefined;
    if (config.replacePrevious) {
      const fresh = new Set<SceneNode>(result.frames);
      const prev = findPreviousOutputs(page).filter((n) => !fresh.has(n));
      if (prev.length) {
        at = { x: Math.min(...prev.map((n) => n.x)), y: Math.min(...prev.map((n) => n.y)) };
        for (const p of prev) p.remove();
      }
    }
    placeRow(page, result.frames, at);
    figma.currentPage.selection = result.frames;
    if (result.frames.length) figma.viewport.scrollAndZoomIntoView(result.frames);

    post({ type: 'done', nodeCount: created.count, frameCount: result.frames.length, warnings: dedupe(warnings), seconds: seconds(), checks: result.checks, failures: result.failures });
    const a11y = result.checks ? ` · ${result.failures} of ${result.checks} contrast pairs fail` : '';
    figma.notify(`Printed ${result.frames.length} frames · ${created.count} layers in ${seconds()} s${a11y}`, { timeout: 5000 });
  } catch (e) {
    if (e instanceof CancelledError) {
      post({ type: 'cancelled', seconds: seconds() });
      figma.notify('Printing stopped. Nothing was changed on the canvas.');
    } else {
      // say where it broke: the step name is what makes a report actionable
      const where = progress.currentPhase;
      console.error(`[Variables Printer] failed during "${where}":`, e);
      const err = e instanceof Error ? e : new Error(String(e));
      const wrapped = new Error(`Failed during "${where}": ${err.message}`);
      wrapped.stack = err.stack;
      throw wrapped;
    }
  } finally {
    active = null;
  }
}

/** The last scan in this session, waiting to be exported. */
let lastScan: { file: UsageFile; choices: BackgroundChoice[] } | null = null;

/** Colour variables that can be chosen as background: seen in the scan, local, and from enabled libraries. */
async function backgroundChoices(file: UsageFile, progress: Progress): Promise<BackgroundChoice[]> {
  const out: BackgroundChoice[] = [];
  const seen = new Set<string>();
  const push = (c: BackgroundChoice) => {
    const id = c.key ? `k:${c.key}` : `n:${c.name}`;
    if (seen.has(id) || !c.name) return;
    seen.add(id); out.push(c);
  };
  for (const p of file.pairs) for (const r of p.bg) if (r.name && !r.canvas && !r.complex && (r.key || r.id)) push({ name: r.name, key: r.key, id: r.id, hex: r.hex });
  try {
    for (const v of await figma.variables.getLocalVariablesAsync('COLOR')) push({ name: v.name, key: v.key, id: v.id });
  } catch { /* ignore */ }
  try {
    const libs = await withTimeout(figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync(), 15000, 'Listing libraries');
    progress.setSpan(95, 100, libs.length);
    let done = 0;
    // all libraries at once: they are network calls, so waiting for each in turn only adds up
    const lists = await Promise.all(libs.map((lib) =>
      withTimeout(figma.teamLibrary.getVariablesInLibraryCollectionAsync(lib.key), 15000, 'Listing library variables')
        .catch(() => [] as LibraryVariable[])
        .then(async (vars) => {
          done++;
          await progress.step(1, `${done} / ${libs.length} collections · ${lib.libraryName} · ${lib.name}`);
          return vars;
        })));
    for (const vars of lists) for (const v of vars) if (v.resolvedType === 'COLOR') push({ name: v.name, key: v.key });
  } catch (e) {
    if (e instanceof CancelledError) throw e;
    /* offline: local and seen backgrounds only */
  }
  return out;
}

/** Scans layers for text / icon on background combinations; the result is exported as JSON. */
async function scan(scope: 'pages' | 'selection', pageIds: string[], look: ScanLook): Promise<void> {
  if (active) return;
  try {
    const prefs = await readScanPrefs();
    prefs[fileId()] = { pageIds, look };
    await figma.clientStorage.setAsync(SCAN_PREFS_KEY, prefs);
  } catch { /* remembering the choice is optional */ }
  const started = Date.now();
  const warnings: string[] = [];
  created.count = 0;
  scanCounter.layers = 0;
  const progress = new Progress((s) => post({ type: 'progress', ...s }), () => scanCounter.layers, 50);
  active = progress;
  try {
    const { file, stats } = await scanUsage({ scope, pageIds, look }, progress, warnings);
    progress.setSpan(95, 100, 1);
    await progress.phaseStart('Step 4 of 4 · Listing colour variables for transparent layers', 'this file and its libraries');
    const choices = await backgroundChoices(file, progress);
    lastScan = { file, choices };
    const seconds = Math.round((Date.now() - started) / 100) / 10;
    post({
      type: 'scan-done',
      file: { id: file.id, name: file.name, scannedAt: file.scannedAt, scope: file.scope, layers: file.layers, pairs: file.pairs.length },
      layers: stats.layers, sightings: stats.sightings, unbound: stats.unbound, noBackground: stats.noBackground, warnings: dedupe(warnings), seconds,
      transparent: transparentGroups(file.pairs), choices: choices.map((c) => c.name),
    });
    figma.notify(`Found ${file.pairs.length} colour combinations in ${stats.layers.toLocaleString()} layers`, { timeout: 4000 });
  } catch (e) {
    if (e instanceof CancelledError) {
      post({ type: 'cancelled', seconds: Math.round((Date.now() - started) / 100) / 10 });
      return;
    }
    const err = e instanceof Error ? e : new Error(String(e));
    const wrapped = new Error(`Scan failed during "${progress.currentPhase}": ${err.message}`);
    wrapped.stack = err.stack;
    throw wrapped;
  } finally {
    active = null;
  }
}

/** Applies the chosen backgrounds for transparent layers and hands the JSON to the panel for download. */
function exportUsage(background: string, perComponent: Record<string, string>): void {
  if (!lastScan) throw new Error('Scan first, then export.');
  const { file, choices } = lastScan;
  const resolved: { typed: string; name: string | null }[] = [];
  const pick = (typed: string): BackgroundChoice | null => {
    const t = typed.trim();
    if (!t || t.toLowerCase() === 'none') return null;
    const c = findChoice(choices, t) ?? { name: t };
    if (!resolved.some((r) => r.typed === t)) resolved.push({ typed: t, name: c.key || c.id ? c.name : null });
    return c;
  };
  const per: Record<string, string | null> = {};
  for (const [w, v] of Object.entries(perComponent)) if (v && v.trim()) per[w] = v.trim();
  const pairs = applyBackgrounds(file.pairs, (where) => pick(per[where] ?? background));
  const unscored = pairs.filter((p) => p.bg.some((r) => r.canvas)).length;
  const json = toJson({ ...file, pairs }, { default: background.trim() || null, perComponent: per });
  const safe = file.name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'figma-file';
  post({ type: 'export-ready', fileName: `${safe}.colour-combinations.json`, json: JSON.stringify(json, null, 1), pairs: pairs.length, unscored, resolved });
}

/** Loads exported JSON files; they are kept with the plugin until removed. */
async function importUsage(files: { name: string; text: string }[]): Promise<void> {
  const store = await readUsage();
  const errors: string[] = [];
  for (const f of files) {
    try {
      const u = fromJson(JSON.parse(f.text), f.name);
      store.files[u.id] = u;
    } catch (e) {
      errors.push(e instanceof SyntaxError ? `${f.name} is not valid JSON` : e instanceof Error ? e.message : String(e));
    }
  }
  try {
    await figma.clientStorage.setAsync(USAGE_STORAGE_KEY, store);
  } catch (e) {
    errors.push(`Could not keep the files for next time: ${e instanceof Error ? e.message : String(e)}`);
  }
  post({ type: 'usage', files: summarise(store), errors });
}

async function clearUsage(id?: string): Promise<void> {
  const store = await readUsage();
  if (id) delete store.files[id]; else store.files = {};
  await figma.clientStorage.setAsync(USAGE_STORAGE_KEY, store);
  post({ type: 'usage', files: summarise(store) });
}

/** Pairing of one local collection, for the panel's preview. */
async function previewPairs(id: string, roles: RolePatterns): Promise<void> {
  const patterns = { ...DEFAULT_ROLE_PATTERNS, ...roles };
  const local = await loadLocal();
  const names = (local.byCollection.get(id) ?? []).filter((v) => v.resolvedType === 'COLOR').map((v) => v.name);
  const role = new Map(names.map((n) => [n, colorRole(n, patterns)]));
  const roleCounts = { text: 0, icon: 0, bg: 0, border: 0 };
  for (const r of role.values()) if (r !== 'other') roleCounts[r]++;
  const fgs = names.filter((n) => role.get(n) === 'text' || role.get(n) === 'icon');
  const pairs = pairBackgrounds(fgs, names.filter((n) => role.get(n) === 'bg'), names.filter((n) => role.get(n) === 'other'), patterns);
  const items: PairPreviewItem[] = fgs.map((n) => {
    const p = pairs.get(n)!;
    return { name: n, role: role.get(n) as 'text' | 'icon', bgs: p.bgs, how: describeHow(p), paired: p.how !== 'none' };
  });
  post({ type: 'pairs', id, items, roleCounts });
}

function dedupe(list: string[]): string[] {
  return Array.from(new Set(list)).slice(0, 200);
}

figma.showUI(__html__, { width: 440, height: 760, themeColors: true });

figma.ui.onmessage = async (msg: UiToMain) => {
  try {
    if (msg.type === 'init') await init();
    else if (msg.type === 'generate') await generate(msg.config);
    else if (msg.type === 'stop') { if (active) active.cancelled = true; }
    else if (msg.type === 'preview-pairs') await previewPairs(msg.id, msg.roles);
    else if (msg.type === 'scan-usage') await scan(msg.scope, msg.pageIds ?? [], msg.look ?? 'components');
    else if (msg.type === 'export-usage') exportUsage(msg.background, msg.perComponent);
    else if (msg.type === 'import-usage') await importUsage(msg.files);
    else if (msg.type === 'clear-usage') await clearUsage(msg.id);
    else if (msg.type === 'cancel') { if (active) active.cancelled = true; figma.closePlugin(); }
  } catch (e) {
    console.error('[Variables Printer]', e);
    const message = e instanceof Error ? `${e.message}\n\n${e.stack ?? ''}` : String(e);
    post({ type: 'error', message });
    figma.notify('Variables printer failed, see the plugin window for details.', { error: true });
  }
};
