import type { BrandSpec } from './classify';
import type { RolePatterns } from './roles';
import type { BackgroundChoice, UsageFileSummary } from './usage';

/** Message payloads shared between the plugin main thread and the UI iframe. */

export interface ModeSummary {
  modeId: string;
  name: string;
  brand: string | null; // brand name if detected
}

export interface CollectionSummary {
  /** Local: the collection id. Library: `lib:<library collection key>` (imported only when printed). */
  id: string;
  key?: string;
  name: string;
  isLibrary: boolean;
  libraryName?: string;
  variableCount: number;
  colorCount: number;
  modes: ModeSummary[];
  /** Library collections: modes are only known after import, so all modes are printed. */
  modesUnknown?: boolean;
  brand: string | null;
  /** how the colour tokens were recognised (library collections: from the variable list) */
  roleCounts: { text: number; icon: number; bg: number; border: number };
  /** suggested default for the accessibility check: on for semantic, off for global / primitive */
  a11yDefault: boolean;
}

export interface StyleCounts {
  text: number;
  effect: number;
  paint: number;
}

export interface Sections {
  colors: boolean;
  numbers: boolean;
  strings: boolean;
  booleans: boolean;
  contrastMatrix: boolean;
  textStyles: boolean;
  effectStyles: boolean;
  paintStyles: boolean;
}

export interface CollectionChoice {
  id: string;
  modeIds: string[];
  /** check text and icon colours against their backgrounds (off for global / primitive tokens) */
  a11y: boolean;
}

export interface Config {
  title: string;
  collections: CollectionChoice[];
  sections: Sections;
  contrast: {
    showApca: boolean;
    /** leave out backgrounds that are only a hex value (no variable); default on */
    skipHexBackgrounds?: boolean;
  };
  /** how colour tokens are recognised as text, icon or background (regex per name word) */
  roles: RolePatterns;
  /**
   * where the text / icon on background pairs come from:
   * 'usage' = combinations found by scanning layers (falls back to names when nothing is scanned),
   * 'names' = guessed from token names
   */
  pairSource?: 'usage' | 'names';
  matrix: {
    max: number; // max rows/cols per axis
  };
  brands: BrandSpec[];
  /** brand for modes without a brand word (in collections with 2+ modes); null = none */
  fallbackBrand: string | null;
  /** brand per mode, chosen in the panel: collection id → mode id → brand name, '*both' or '*none' (missing = automatic) */
  modeBrands?: Record<string, Record<string, string>>;
  bindSwatches: boolean;
  replacePrevious: boolean;
  /** show scopes / code syntax / descriptions in the name column */
  showMeta: boolean;
}

export type UiToMain =
  | { type: 'init' }
  | { type: 'generate'; config: Config }
  /** stop a running generation; the partial sheet is removed */
  | { type: 'stop' }
  /** close the plugin */
  | { type: 'cancel' }
  /** show how a local collection's text/icon colours would be paired */
  | { type: 'preview-pairs'; id: string; roles: RolePatterns }
  /** find the colour combinations used in layers and remember them for printing */
  | { type: 'scan-usage'; scope: 'pages' | 'selection'; pageIds: string[]; look: ScanLook }
  /** build the JSON of the last scan; `background` / `perComponent` are typed variable names, 'none' = leave unscored */
  | { type: 'export-usage'; background: string; perComponent: Record<string, string> }
  /** load exported JSON files for printing */
  | { type: 'import-usage'; files: { name: string; text: string }[] }
  /** forget loaded combinations: one file, or all when id is omitted */
  | { type: 'clear-usage'; id?: string };

/** components: main components only (fastest) · instances: also placed copies · all: every layer */
export type ScanLook = 'components' | 'instances' | 'all';

export interface PageSummary {
  id: string;
  name: string;
  /** looks like a cover, archive, changelog or divider page */
  skipByDefault: boolean;
}

export interface ScanPrefs {
  pageIds: string[];
  look: ScanLook;
}

export interface PairPreviewItem {
  name: string;
  role: 'text' | 'icon';
  bgs: string[];
  how: string;
  paired: boolean;
}

export interface ProgressPayload {
  /** current step, e.g. "Brand · Colours · 120" */
  phase: string;
  /** what is being worked on inside the step, e.g. "37 / 120 · colour/text/muted" */
  detail: string;
  done: number;
  total: number;
  /** 0..100, or null while the amount of work is not known yet */
  pct: number | null;
  /** layers created so far */
  nodes: number;
}

export type MainToUi =
  | { type: 'ready'; fileName: string; collections: CollectionSummary[]; styles: StyleCounts; savedConfig: Partial<Config> | null; defaultRoles: RolePatterns; defaultFallbackBrand: string; usage: UsageFileSummary[];
    /** pages of this file, for choosing what to scan; currentPageId is the open page */
    pages: PageSummary[]; currentPageId: string; scanPrefs: ScanPrefs | null }
  | { type: 'usage'; files: UsageFileSummary[]; errors?: string[] }
  | {
    type: 'scan-done'; file: UsageFileSummary; layers: number; sightings: number; unbound: number; noBackground: number; warnings: string[]; seconds: number;
    /** components with transparent text / icon layers */
    transparent: { where: string; layers: number; colours: number }[];
    /** colour variables that can be picked as background (names; backgrounds seen in the scan first) */
    choices: string[];
  }
  | { type: 'export-ready'; fileName: string; json: string; pairs: number; unscored: number; resolved: { typed: string; name: string | null }[] }
  | { type: 'libraries'; collections: CollectionSummary[]; error?: string }
  | ({ type: 'progress' } & ProgressPayload)
  | { type: 'done'; nodeCount: number; frameCount: number; warnings: string[]; seconds: number; failures: number; checks: number }
  | { type: 'cancelled'; seconds: number }
  | { type: 'pairs'; id: string; items: PairPreviewItem[]; roleCounts: { text: number; icon: number; bg: number; border: number } }
  | { type: 'error'; message: string };
