import type { RGBA01 } from '../lib/color';

export function isAlias(v: VariableValue | undefined): v is VariableAlias {
  return !!v && typeof v === 'object' && 'type' in v && (v as VariableAlias).type === 'VARIABLE_ALIAS';
}

export function isColorValue(v: unknown): v is RGB | RGBA {
  return !!v && typeof v === 'object' && 'r' in v && 'g' in v && 'b' in v;
}

export function isComposedColor(v: VariableValue | undefined): v is VariableComposedColor {
  return !!v && typeof v === 'object' && 'color' in v && 'opacity' in v;
}

/** Plain, fully resolved value: aliases and composed colours are already collapsed. */
export type PlainValue = boolean | string | number | RGB | RGBA | MotionEasing;

export function toRGBA01(v: RGB | RGBA): RGBA01 {
  return { r: v.r, g: v.g, b: v.b, a: 'a' in v && typeof v.a === 'number' ? v.a : 1 };
}

export interface Resolved {
  /** Final non-alias value, or null when it could not be resolved. */
  value: PlainValue | null;
  /** Names of aliased variables followed, in order. */
  chain: string[];
  /** The variable that holds the final value (last in chain or the variable itself). */
  terminal: Variable | null;
  error?: string;
}

/**
 * Resolves aliases with a cache. For an alias into another collection, uses the mode whose
 * name equals the current mode's name when one exists, otherwise that collection's default mode.
 */
export class Resolver {
  private variables = new Map<string, Variable | null>();
  private collections = new Map<string, VariableCollection | null>();

  async getVariable(id: string): Promise<Variable | null> {
    if (!this.variables.has(id)) {
      try {
        this.variables.set(id, await figma.variables.getVariableByIdAsync(id));
      } catch {
        this.variables.set(id, null);
      }
    }
    return this.variables.get(id) ?? null;
  }

  async getCollection(id: string): Promise<VariableCollection | null> {
    if (!this.collections.has(id)) {
      try {
        this.collections.set(id, await figma.variables.getVariableCollectionByIdAsync(id));
      } catch {
        this.collections.set(id, null);
      }
    }
    return this.collections.get(id) ?? null;
  }

  prime(collection: VariableCollection, variables: Variable[]): void {
    this.collections.set(collection.id, collection);
    for (const v of variables) this.variables.set(v.id, v);
  }

  async resolve(variable: Variable, modeId: string, modeName: string): Promise<Resolved> {
    const chain: string[] = [];
    let current: Variable = variable;
    let currentModeId = modeId;
    for (let depth = 0; depth < 25; depth++) {
      const raw = current.valuesByMode[currentModeId];
      if (raw === undefined) {
        // Variable has no value for this mode (should not happen for same-collection modes).
        const col = await this.getCollection(current.variableCollectionId);
        const fallbackMode = col?.defaultModeId;
        if (fallbackMode && fallbackMode !== currentModeId && current.valuesByMode[fallbackMode] !== undefined) {
          currentModeId = fallbackMode;
          continue;
        }
        return { value: null, chain, terminal: current, error: 'no value for mode' };
      }
      if (isComposedColor(raw)) {
        return this.resolveComposed(raw, chain, current, currentModeId, modeName);
      }
      if (!isAlias(raw)) {
        return { value: raw, chain, terminal: current };
      }
      const target = await this.getVariable(raw.id);
      if (!target) return { value: null, chain, terminal: null, error: 'alias target missing' };
      chain.push(target.name);
      if (target.variableCollectionId !== current.variableCollectionId) {
        const targetCol = await this.getCollection(target.variableCollectionId);
        if (targetCol) {
          const byName = targetCol.modes.find((m) => m.name.toLowerCase() === modeName.toLowerCase());
          currentModeId = byName ? byName.modeId : targetCol.defaultModeId;
        }
      }
      current = target;
    }
    return { value: null, chain, terminal: current, error: 'alias chain too deep' };
  }

  /** A colour whose colour and/or opacity part is an alias; collapse both into one RGBA. */
  private async resolveComposed(raw: VariableComposedColor, chain: string[], owner: Variable, modeId: string, modeName: string): Promise<Resolved> {
    let color: RGB | RGBA | null = null;
    if (isAlias(raw.color)) {
      const target = await this.getVariable(raw.color.id);
      if (!target) return { value: null, chain, terminal: null, error: 'alias target missing' };
      const r = await this.resolve(target, await this.modeFor(target, owner, modeId, modeName), modeName);
      chain.push(target.name, ...r.chain);
      if (!isColorValue(r.value)) return { value: null, chain, terminal: r.terminal, error: r.error ?? 'colour alias did not resolve to a colour' };
      color = r.value;
    } else {
      color = raw.color;
    }
    let opacity = 1;
    if (isAlias(raw.opacity)) {
      const target = await this.getVariable(raw.opacity.id);
      if (!target) return { value: null, chain, terminal: null, error: 'opacity alias target missing' };
      const r = await this.resolve(target, await this.modeFor(target, owner, modeId, modeName), modeName);
      chain.push(`${target.name} (opacity)`, ...r.chain);
      if (typeof r.value !== 'number') return { value: null, chain, terminal: r.terminal, error: r.error ?? 'opacity alias did not resolve to a number' };
      opacity = r.value;
    } else {
      opacity = raw.opacity;
    }
    if (opacity > 1) opacity = opacity / 100; // tolerate percentages
    const base = toRGBA01(color);
    return { value: { r: base.r, g: base.g, b: base.b, a: base.a * Math.min(1, Math.max(0, opacity)) }, chain, terminal: owner };
  }

  /** Mode to read `target` in, given the mode the `owner` variable is being read in. */
  private async modeFor(target: Variable, owner: Variable, modeId: string, modeName: string): Promise<string> {
    return this.modeIn(target, owner.variableCollectionId, modeId, modeName);
  }

  /** Mode to read `target` in while showing mode `modeId` / `modeName` of collection `collectionId`. */
  async modeIn(target: Variable, collectionId: string, modeId: string, modeName: string): Promise<string> {
    if (target.variableCollectionId === collectionId) return modeId;
    const col = await this.getCollection(target.variableCollectionId);
    if (!col) return modeId;
    const byName = col.modes.find((m) => m.name.toLowerCase() === modeName.toLowerCase());
    return byName ? byName.modeId : col.defaultModeId;
  }
}
