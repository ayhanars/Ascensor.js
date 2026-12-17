import type { BrandSpec } from './classify';
import type { RolePatterns } from './roles';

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
  };
  /** how colour tokens are recognised as text, icon or background (regex per name word) */
  roles: RolePatterns;
  matrix: {
    max: number; // max rows/cols per axis
  };
  brands: BrandSpec[];
  /** brand for modes without a brand word (in collections with 2+ modes); null = none */
  fallbackBrand: string | null;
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
  | { type: 'preview-pairs'; id: string; roles: RolePatterns };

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
  | { type: 'ready'; fileName: string; collections: CollectionSummary[]; styles: StyleCounts; savedConfig: Partial<Config> | null; defaultRoles: RolePatterns; defaultFallbackBrand: string }
  | { type: 'libraries'; collections: CollectionSummary[]; error?: string }
  | ({ type: 'progress' } & ProgressPayload)
  | { type: 'done'; nodeCount: number; frameCount: number; warnings: string[]; seconds: number; failures: number; checks: number }
  | { type: 'cancelled'; seconds: number }
  | { type: 'pairs'; id: string; items: PairPreviewItem[]; roleCounts: { text: number; icon: number; bg: number; border: number } }
  | { type: 'error'; message: string };
