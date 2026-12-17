import type { BrandSpec } from './classify';

/** Message payloads shared between the plugin main thread and the UI iframe. */

export interface ModeSummary {
  modeId: string;
  name: string;
  brand: string | null; // brand name if detected
}

export interface CollectionSummary {
  id: string;
  /** For library collections this is the library collection key; `id` is filled after import. */
  key?: string;
  name: string;
  isLibrary: boolean;
  libraryName?: string;
  variableCount: number;
  colorCount: number;
  modes: ModeSummary[];
  brand: string | null;
  colorVariables: { id: string; name: string }[];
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

export interface Config {
  title: string;
  collections: { id: string; modeIds: string[] }[];
  sections: Sections;
  contrast: {
    vsWhite: boolean;
    vsBlack: boolean;
    /** id of a COLOR variable to compare against, resolved per mode */
    vsVariableId: string | null;
    showApca: boolean;
  };
  matrix: {
    fgPattern: string;
    bgPattern: string;
    max: number; // max rows/cols per axis
  };
  brands: BrandSpec[];
  bindSwatches: boolean;
  replacePrevious: boolean;
  /** show scopes / code syntax / descriptions in the name column */
  showMeta: boolean;
}

export type UiToMain =
  | { type: 'init' }
  | { type: 'generate'; config: Config }
  | { type: 'cancel' };

export type MainToUi =
  | { type: 'ready'; fileName: string; collections: CollectionSummary[]; styles: StyleCounts; savedConfig: Partial<Config> | null }
  | { type: 'progress'; message: string; pct?: number }
  | { type: 'done'; nodeCount: number; warnings: string[] }
  | { type: 'error'; message: string };
