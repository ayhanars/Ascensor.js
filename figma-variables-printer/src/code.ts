// Plugin main thread: gathers variables & styles, talks to the UI, and renders the sheet.
import { DEFAULT_BRANDS, detectBrand, type BrandSpec } from './lib/classify';
import type { CollectionSummary, Config, MainToUi, ModeSummary, UiToMain } from './lib/types';
import { loadBaseFonts } from './figma/nodes';
import { findPreviousOutputs, placeOnPage, renderSheet, type CollectionData, type ModeInfo } from './figma/render';
import { Resolver } from './figma/resolve';

const STORAGE_KEY = 'figma-variables-printer.config.v1';

interface LoadedCollection {
  collection: VariableCollection;
  variables: Variable[];
  isLibrary: boolean;
  libraryName?: string;
  /** Library collection key (only for library collections) */
  key?: string;
}

const post = (msg: MainToUi) => figma.ui.postMessage(msg);

function modeInfos(collection: VariableCollection, brands: BrandSpec[], modeIds?: string[]): ModeInfo[] {
  return collection.modes
    .filter((m) => !modeIds || modeIds.includes(m.modeId))
    .map((m) => ({ modeId: m.modeId, name: m.name, brand: detectBrand(m.name, brands) }));
}

async function loadLocalCollections(): Promise<LoadedCollection[]> {
  const collections = await figma.variables.getLocalVariableCollectionsAsync();
  const out: LoadedCollection[] = [];
  for (const collection of collections) {
    const variables: Variable[] = [];
    for (const id of collection.variableIds) {
      const v = await figma.variables.getVariableByIdAsync(id);
      if (v) variables.push(v);
    }
    out.push({ collection, variables, isLibrary: false });
  }
  return out;
}

/**
 * Library collections only expose variable keys; each must be imported to read its values.
 * `full` imports every variable; otherwise just one, to learn the collection's modes.
 */
async function loadLibraryCollections(full: boolean, onlyKeys?: Set<string>): Promise<LoadedCollection[]> {
  const out: LoadedCollection[] = [];
  let libs: LibraryVariableCollection[] = [];
  try {
    libs = await figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync();
  } catch {
    return out;
  }
  for (const lib of libs) {
    if (onlyKeys && !onlyKeys.has(lib.key)) continue;
    try {
      const libVars = await figma.teamLibrary.getVariablesInLibraryCollectionAsync(lib.key);
      if (!libVars.length) continue;
      const toImport = full ? libVars : libVars.slice(0, 1);
      const variables: Variable[] = [];
      for (const lv of toImport) {
        try {
          variables.push(await figma.variables.importVariableByKeyAsync(lv.key));
        } catch { /* skip variables that fail to import */ }
      }
      if (!variables.length) continue;
      const collection = await figma.variables.getVariableCollectionByIdAsync(variables[0].variableCollectionId);
      if (!collection) continue;
      out.push({ collection, variables, isLibrary: true, libraryName: lib.libraryName, key: lib.key });
      // Carry the real count when we only imported one variable.
      if (!full) (out[out.length - 1] as LoadedCollection & { count: number }).count = libVars.length;
    } catch { /* library not reachable: ignore */ }
  }
  return out;
}

function summarise(loaded: LoadedCollection[], brands: BrandSpec[]): CollectionSummary[] {
  return loaded.map((l) => {
    const count = (l as LoadedCollection & { count?: number }).count ?? l.variables.length;
    const modes: ModeSummary[] = l.collection.modes.map((m) => ({ modeId: m.modeId, name: m.name, brand: detectBrand(m.name, brands)?.name ?? null }));
    const colorVariables = l.variables.filter((v) => v.resolvedType === 'COLOR').map((v) => ({ id: v.id, name: v.name }));
    return {
      id: l.collection.id,
      key: l.key,
      name: l.collection.name,
      isLibrary: l.isLibrary,
      libraryName: l.libraryName,
      variableCount: count,
      colorCount: l.isLibrary ? colorVariables.length : colorVariables.length,
      modes,
      brand: detectBrand(l.collection.name, brands)?.name ?? null,
      colorVariables,
    };
  });
}

async function init(): Promise<void> {
  let saved: Partial<Config> | null = null;
  try {
    saved = (await figma.clientStorage.getAsync(STORAGE_KEY)) ?? null;
  } catch { /* ignore */ }
  const brands = saved?.brands?.length ? saved.brands : DEFAULT_BRANDS;
  const local = await loadLocalCollections();
  const libs = await loadLibraryCollections(false);
  const [textStyles, effectStyles, paintStyles] = await Promise.all([
    figma.getLocalTextStylesAsync(),
    figma.getLocalEffectStylesAsync(),
    figma.getLocalPaintStylesAsync(),
  ]);
  post({
    type: 'ready',
    fileName: figma.root.name,
    collections: summarise([...local, ...libs], brands),
    styles: { text: textStyles.length, effect: effectStyles.length, paint: paintStyles.length },
    savedConfig: saved,
  });
}

async function generate(config: Config): Promise<void> {
  const warnings: string[] = [];
  const progress = (message: string, pct?: number) => post({ type: 'progress', message, pct });
  try {
    await figma.clientStorage.setAsync(STORAGE_KEY, config);
  } catch { /* ignore */ }

  progress('Loading fonts…', 0);
  await loadBaseFonts(warnings);

  progress('Reading variables…', 2);
  const brands = config.brands?.length ? config.brands : DEFAULT_BRANDS;
  const wanted = new Map(config.collections.map((c) => [c.id, c.modeIds]));
  const local = (await loadLocalCollections()).filter((l) => wanted.has(l.collection.id));
  // Library collections were listed by key→id at init; re-import fully the ones selected.
  const libAll = await loadLibraryCollections(false);
  const libKeys = new Set(libAll.filter((l) => wanted.has(l.collection.id)).map((l) => l.key!));
  const libs = libKeys.size ? await loadLibraryCollections(true, libKeys) : [];

  const resolver = new Resolver();
  const data: CollectionData[] = [];
  for (const l of [...local, ...libs]) {
    resolver.prime(l.collection, l.variables);
    const modeIds = wanted.get(l.collection.id);
    const modes = modeInfos(l.collection, brands, modeIds && modeIds.length ? modeIds : undefined);
    if (!modes.length) continue;
    data.push({ collection: l.collection, variables: l.variables, modes, brand: detectBrand(l.collection.name, brands), isLibrary: l.isLibrary, libraryName: l.libraryName });
  }
  // Keep the order the user saw in the UI.
  const orderIndex = new Map(config.collections.map((c, i) => [c.id, i]));
  data.sort((a, b) => (orderIndex.get(a.collection.id) ?? 0) - (orderIndex.get(b.collection.id) ?? 0));

  const [textStyles, effectStyles, paintStyles] = await Promise.all([
    config.sections.textStyles ? figma.getLocalTextStylesAsync() : Promise.resolve([] as TextStyle[]),
    config.sections.effectStyles ? figma.getLocalEffectStylesAsync() : Promise.resolve([] as EffectStyle[]),
    config.sections.paintStyles ? figma.getLocalPaintStylesAsync() : Promise.resolve([] as PaintStyle[]),
  ]);

  const page = figma.currentPage;
  let at: { x: number; y: number } | undefined;
  if (config.replacePrevious) {
    const prev = findPreviousOutputs(page);
    if (prev.length) {
      at = { x: prev[0].x, y: prev[0].y };
      for (const p of prev) p.remove();
    }
  }

  const root = await renderSheet({
    config, fileName: figma.root.name, collections: data, textStyles, effectStyles, paintStyles, resolver, warnings, progress,
  });
  placeOnPage(page, root, at);
  figma.currentPage.selection = [root];
  figma.viewport.scrollAndZoomIntoView([root]);

  const nodeCount = 1 + root.findAll().length;
  post({ type: 'done', nodeCount, warnings: dedupe(warnings) });
  figma.notify(`Printed ${data.length} collection${data.length === 1 ? '' : 's'} · ${nodeCount} layers`, { timeout: 4000 });
}

function dedupe(list: string[]): string[] {
  return Array.from(new Set(list)).slice(0, 200);
}

figma.showUI(__html__, { width: 440, height: 720, themeColors: true });

figma.ui.onmessage = async (msg: UiToMain) => {
  try {
    if (msg.type === 'init') await init();
    else if (msg.type === 'generate') await generate(msg.config);
    else if (msg.type === 'cancel') figma.closePlugin();
  } catch (e) {
    const message = e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e);
    post({ type: 'error', message });
    figma.notify('Variables printer failed, see the plugin window for details.', { error: true });
  }
};
