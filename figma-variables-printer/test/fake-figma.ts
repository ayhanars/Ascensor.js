/* eslint-disable @typescript-eslint/no-explicit-any */
// A deliberately strict stand-in for the Figma plugin API. It models the rules that most often
// break plugins at runtime: writing text with an unloaded font, FILL sizing outside auto layout,
// invalid paints, and async-only lookups under documentAccess: dynamic-page.

export interface FakeState {
  posted: any[];
  notifications: string[];
  loadedFonts: Set<string>;
  availableFonts: Set<string>;
  nodes: FakeNode[];
  closed: boolean;
  storage: Record<string, unknown>;
  imported: string[];
}

const fontKey = (f: { family: string; style: string }) => `${f.family}::${f.style}`;

let idCounter = 1;
export class FakeNode {
  id = `node:${idCounter++}`;
  type: string;
  name = '';
  children: FakeNode[] = [];
  parent: FakeNode | null = null;
  x = 0; y = 0; width = 100; height = 100;
  rotation = 0; opacity = 1; visible = true;
  removed = false;
  layoutMode: 'NONE' | 'HORIZONTAL' | 'VERTICAL' = 'NONE';
  layoutWrap = 'NO_WRAP';
  itemSpacing = 0; counterAxisSpacing = 0;
  paddingTop = 0; paddingRight = 0; paddingBottom = 0; paddingLeft = 0;
  primaryAxisSizingMode = 'AUTO'; counterAxisSizingMode = 'AUTO';
  primaryAxisAlignItems = 'MIN'; counterAxisAlignItems = 'MIN';
  clipsContent = false; cornerRadius = 0;
  strokeWeight = 1; strokeAlign = 'INSIDE';
  strokeTopWeight = 1; strokeBottomWeight = 1; strokeLeftWeight = 1; strokeRightWeight = 1;
  effects: any[] = [];
  textStyleId = ''; effectStyleId = '';
  explicitVariableModes: Record<string, string> = {};
  private _fills: any[] = [];
  private _strokes: any[] = [];
  private _lsh: 'FIXED' | 'HUG' | 'FILL' = 'FIXED';
  private _lsv: 'FIXED' | 'HUG' | 'FILL' = 'FIXED';
  private pluginData: Record<string, string> = {};
  private boundVariables: Record<string, any> = {};

  constructor(type: string, private state: FakeState) {
    this.type = type;
    state.nodes.push(this);
  }
  get fills() { return this._fills; }
  set fills(v: any[]) { validatePaints(v); this._fills = v; }
  get strokes() { return this._strokes; }
  set strokes(v: any[]) { validatePaints(v); this._strokes = v; }
  get layoutSizingHorizontal() { return this._lsh; }
  set layoutSizingHorizontal(v) { this.requireAutoLayoutParentFor(v); this._lsh = v; }
  get layoutSizingVertical() { return this._lsv; }
  set layoutSizingVertical(v) { this.requireAutoLayoutParentFor(v); this._lsv = v; }
  private requireAutoLayoutParentFor(v: string) {
    if (v === 'FILL' && (!this.parent || this.parent.layoutMode === 'NONE')) {
      throw new Error(`layoutSizing FILL is only valid for children of an auto-layout frame (node "${this.name}")`);
    }
    if (v === 'HUG' && this.type !== 'TEXT' && this.layoutMode === 'NONE') {
      throw new Error(`layoutSizing HUG is only valid for auto-layout frames or text (node "${this.name}")`);
    }
  }
  appendChild(c: FakeNode) {
    if (c.removed) throw new Error('Cannot append a removed node');
    if (c.parent) c.parent.children.splice(c.parent.children.indexOf(c), 1);
    c.parent = this;
    this.children.push(c);
  }
  resize(w: number, h: number) {
    if (!(w > 0) || !(h > 0) || !isFinite(w) || !isFinite(h)) throw new Error(`resize with invalid size ${w}x${h} on "${this.name}"`);
    this.width = w; this.height = h;
  }
  remove() {
    if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null; this.removed = true;
  }
  get absoluteBoundingBox() {
    let x = this.x, y = this.y;
    for (let n = this.parent; n && n.type !== 'PAGE'; n = n.parent) { x += n.x; y += n.y; }
    return { x, y, width: this.width, height: this.height };
  }
  findAllWithCriteria(c: { types: string[] }): FakeNode[] {
    return this.findAll((n) => c.types.includes(n.type));
  }
  findAll(fn?: (n: FakeNode) => boolean): FakeNode[] {
    const out: FakeNode[] = [];
    const walk = (n: FakeNode) => { for (const c of n.children) { if (!fn || fn(c)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  setPluginData(k: string, v: string) { this.pluginData[k] = v; }
  getPluginData(k: string) { return this.pluginData[k] ?? ''; }
  setExplicitVariableModeForCollection(col: { id: string }, modeId: string) {
    if (!col || typeof col.id !== 'string') throw new Error('collection required');
    this.explicitVariableModes[col.id] = modeId;
  }
  setBoundVariable(field: string, v: any) { this.boundVariables[field] = v; }
  /** mode of a collection as seen by this node: nearest explicit mode up the tree, else default */
  modeFor(collection: FakeCollection): string {
    for (let n: FakeNode | null = this; n; n = n.parent) {
      const m = n.explicitVariableModes[collection.id];
      if (m) return m;
    }
    return collection.defaultModeId;
  }
  async setTextStyleIdAsync(id: string) {
    const st = (globalThis as any).__fakeStyles.text.find((s: any) => s.id === id);
    if (!st) throw new Error(`unknown text style ${id}`);
    // like Figma: the font the style resolves to *in this node's mode* must be loaded
    const resolveBound = (field: string) => {
      const alias = st.boundVariables?.[field];
      if (!alias) return undefined;
      const v = (globalThis as any).__fakeVars.get(alias.id);
      const col = (globalThis as any).__fakeCols.get(v.variableCollectionId);
      return v.valuesByMode[this.modeFor(col)];
    };
    const family = resolveBound('fontFamily') ?? st.fontName.family;
    const font = { family, style: st.fontName.style };
    if (!this.state.loadedFonts.has(fontKey(font))) throw new Error(`The font "${family} ${font.style}" could not be loaded`);
    this._setResolvedFont(font, resolveBound('fontSize') ?? st.fontSize);
    this.textStyleId = id;
  }
  _setResolvedFont(_f: { family: string; style: string }, _size: number) { /* text nodes override */ }
  async setEffectStyleIdAsync(id: string) {
    const st = (globalThis as any).__fakeStyles.effect.find((s: any) => s.id === id);
    if (!st) throw new Error(`unknown effect style ${id}`);
    this.effectStyleId = id;
    this.effects = st.effects;
  }
}

export class FakeText extends FakeNode {
  private _chars = '';
  private _font = { family: 'Inter', style: 'Regular' };
  fontSize = 12; textAutoResize = 'WIDTH_AND_HEIGHT'; lineHeight: any = { unit: 'AUTO' };
  textAlignHorizontal = 'LEFT'; textCase = 'ORIGINAL';
  constructor(state: FakeState) { super('TEXT', state); this.width = 50; this.height = 14; }
  private assertLoaded() {
    if (!(this as any).state.loadedFonts.has(fontKey(this._font))) {
      throw new Error(`Cannot write to node "${this.name}" with unloaded font ${this._font.family} ${this._font.style}`);
    }
  }
  get fontName() { return this._font; }
  set fontName(f: { family: string; style: string }) {
    if (!(this as any).state.loadedFonts.has(fontKey(f))) throw new Error(`Cannot set unloaded font ${f.family} ${f.style}`);
    this._font = f;
  }
  get characters() { return this._chars; }
  set characters(v: string) {
    if (typeof v !== 'string') throw new Error('characters must be a string');
    this.assertLoaded();
    this._chars = v;
    this.width = Math.max(1, v.length * this.fontSize * 0.55);
    this.height = this.fontSize * 1.3;
  }
  _setResolvedFont(f: { family: string; style: string }, size: number) { this._font = f; this.fontSize = size; }
  get fontWeight() {
    const s = this._font.style.toLowerCase();
    if (s.includes('semi')) return 600;
    if (s.includes('bold') || s.includes('black')) return 700;
    if (s.includes('medium')) return 500;
    return 400;
  }
}

function validatePaints(v: any[]) {
  if (!Array.isArray(v)) throw new Error('paints must be an array');
  for (const p of v) {
    if (!p || typeof p.type !== 'string') throw new Error('paint without type');
    if (p.type === 'SOLID') {
      const { r, g, b } = p.color ?? {};
      for (const ch of [r, g, b]) if (typeof ch !== 'number' || ch < 0 || ch > 1 || Number.isNaN(ch)) throw new Error(`solid paint channel out of range: ${JSON.stringify(p.color)}`);
      if (p.opacity !== undefined && (p.opacity < 0 || p.opacity > 1)) throw new Error('opacity out of range');
    }
  }
}

export interface FakeVariable {
  id: string; key: string; name: string; resolvedType: string; variableCollectionId: string;
  valuesByMode: Record<string, any>; description: string; hiddenFromPublishing: boolean; scopes: string[];
  codeSyntax: Record<string, string>; remote: boolean;
}
export interface FakeCollection {
  id: string; key: string; name: string; modes: { modeId: string; name: string }[]; defaultModeId: string;
  variableIds: string[]; remote: boolean; hiddenFromPublishing: boolean;
}

export interface FakeDoc {
  collections: FakeCollection[];
  variables: FakeVariable[];
  libraryCollections?: { key: string; libraryName: string; name: string; variables: FakeVariable[]; collection: FakeCollection }[];
  textStyles: any[];
  effectStyles: any[];
  paintStyles: any[];
  fileName?: string;
}

export function installFakeFigma(doc: FakeDoc): FakeState {
  const state: FakeState = {
    posted: [], notifications: [], loadedFonts: new Set(), nodes: [], closed: false, storage: {}, imported: [],
    availableFonts: new Set(['Inter::Regular', 'Inter::Medium', 'Inter::Semi Bold', 'Inter::Bold', 'Roboto Mono::Regular', 'Roboto::Regular', 'Roboto::Bold']),
  };
  (globalThis as any).__fakeStyles = { text: doc.textStyles, effect: doc.effectStyles };
  const page = new FakeNode('PAGE', state);
  page.name = 'Page 1';
  (page as any).backgrounds = [{ type: 'SOLID', color: { r: 0.96, g: 0.96, b: 0.96 }, visible: true }];
  (page as any).loadAsync = async () => {};
  const existing = new FakeNode('FRAME', state);
  existing.name = 'Existing design'; existing.x = 0; existing.y = 0; existing.resize(800, 600);
  page.appendChild(existing);

  const varById = new Map(doc.variables.map((v) => [v.id, v]));
  const colById = new Map(doc.collections.map((c) => [c.id, c]));
  (globalThis as any).__fakeVars = varById;
  (globalThis as any).__fakeCols = colById;
  for (const lib of doc.libraryCollections ?? []) {
    colById.set(lib.collection.id, lib.collection);
    for (const v of lib.variables) varById.set(v.id, v);
  }

  const figma: any = {
    root: { name: doc.fileName ?? 'Test file', children: [page] },
    mixed: Symbol('mixed'),
    currentPage: Object.assign(page, { selection: [] as FakeNode[] }),
    viewport: { scrollAndZoomIntoView: (nodes: FakeNode[]) => { if (!nodes.length) throw new Error('empty'); } },
    ui: { postMessage: (m: any) => state.posted.push(m), onmessage: null as any },
    showUI: () => {},
    notify: (m: string) => state.notifications.push(m),
    closePlugin: () => { state.closed = true; },
    clientStorage: {
      getAsync: async (k: string) => state.storage[k],
      setAsync: async (k: string, v: unknown) => { state.storage[k] = JSON.parse(JSON.stringify(v)); },
    },
    createFrame: () => new FakeNode('FRAME', state),
    createRectangle: () => new FakeNode('RECTANGLE', state),
    createLine: () => new FakeNode('LINE', state),
    createText: () => new FakeText(state),
    listAvailableFontsAsync: async () => [...state.availableFonts].map((k) => { const [family, style] = k.split('::'); return { fontName: { family, style } }; }),
    loadFontAsync: async (f: { family: string; style: string }) => {
      if (!state.availableFonts.has(fontKey(f))) throw new Error(`Font "${f.family} ${f.style}" is not available`);
      state.loadedFonts.add(fontKey(f));
    },
    getLocalTextStylesAsync: async () => doc.textStyles,
    getLocalEffectStylesAsync: async () => doc.effectStyles,
    getLocalPaintStylesAsync: async () => doc.paintStyles,
    variables: {
      getLocalVariableCollectionsAsync: async () => doc.collections,
      getLocalVariablesAsync: async () => doc.variables,
      getVariableByIdAsync: async (id: string) => varById.get(id) ?? null,
      getVariableCollectionByIdAsync: async (id: string) => colById.get(id) ?? null,
      importVariableByKeyAsync: async (key: string) => {
        state.imported.push(key);
        for (const lib of doc.libraryCollections ?? []) { const v = lib.variables.find((x) => x.key === key); if (v) return v; }
        throw new Error(`no library variable with key ${key}`);
      },
      setBoundVariableForPaint: (paint: any, field: string, variable: any) => {
        if (paint.type !== 'SOLID') throw new Error('only solid paints');
        if (field !== 'color') throw new Error('bad field');
        if (!variable || variable.resolvedType !== 'COLOR') throw new Error('variable must be a COLOR variable');
        return { ...paint, boundVariables: { color: { type: 'VARIABLE_ALIAS', id: variable.id } } };
      },
    },
    teamLibrary: {
      getAvailableLibraryVariableCollectionsAsync: async () => (doc.libraryCollections ?? []).map((l) => ({ key: l.key, libraryName: l.libraryName, name: l.name })),
      getVariablesInLibraryCollectionAsync: async (key: string) => {
        const lib = (doc.libraryCollections ?? []).find((l) => l.key === key);
        if (!lib) throw new Error('unknown library');
        return lib.variables.map((v) => ({ name: v.name, key: v.key, resolvedType: v.resolvedType }));
      },
    },
  };
  (globalThis as any).figma = figma;
  (globalThis as any).__html__ = '<html></html>';
  return state;
}

// ---------------------------------------------------------------------------
// Sample document: two brand modes, aliases into a primitives collection, a composed colour,
// numbers of several categories, strings, booleans, a motion variable, library collection, styles.
// ---------------------------------------------------------------------------
const rgb = (hex: string, a = 1) => {
  const h = hex.replace('#', '');
  return { r: parseInt(h.slice(0, 2), 16) / 255, g: parseInt(h.slice(2, 4), 16) / 255, b: parseInt(h.slice(4, 6), 16) / 255, a };
};
const alias = (id: string) => ({ type: 'VARIABLE_ALIAS', id });

export function sampleDoc(): FakeDoc {
  const PRIM = 'VariableCollectionId:prim';
  const BRAND = 'VariableCollectionId:brand';
  const LIB = 'VariableCollectionId:lib';
  const TYPE = 'VariableCollectionId:type';
  const typeModes = [{ modeId: 't1', name: 'Default 100%' }, { modeId: 't2', name: 'Comdirect' }];
  const primModes = [{ modeId: 'p1', name: 'Value' }];
  const brandModes = [{ modeId: 'coba', name: 'Commerzbank' }, { modeId: 'codi', name: 'comdirect' }];
  const mk = (id: string, name: string, type: string, col: string, values: Record<string, any>, extra: Partial<FakeVariable> = {}): FakeVariable => ({
    id: `VariableID:${id}`, key: `key-${id}`, name, resolvedType: type, variableCollectionId: col, valuesByMode: values,
    description: '', hiddenFromPublishing: false, scopes: ['ALL_SCOPES'], codeSyntax: {}, remote: false, ...extra,
  });
  const prim = [
    mk('yellow500', 'colour/yellow/500', 'COLOR', PRIM, { p1: rgb('#FFCC33') }),
    mk('yellow100', 'colour/yellow/100', 'COLOR', PRIM, { p1: rgb('#FFF100') }),
    mk('petrol', 'colour/petrol/900', 'COLOR', PRIM, { p1: rgb('#002E3C') }),
    mk('navy', 'colour/navy/900', 'COLOR', PRIM, { p1: rgb('#1B2A4A') }),
    mk('grey900', 'colour/grey/900', 'COLOR', PRIM, { p1: rgb('#111111') }),
    mk('grey500', 'colour/grey/500', 'COLOR', PRIM, { p1: rgb('#888888') }),
    mk('grey050', 'colour/grey/050', 'COLOR', PRIM, { p1: rgb('#F5F5F5') }),
    mk('white', 'colour/white', 'COLOR', PRIM, { p1: rgb('#FFFFFF') }),
    mk('op50', 'opacity/50', 'FLOAT', PRIM, { p1: 0.5 }),
    mk('s1', 'space/1', 'FLOAT', PRIM, { p1: 4 }), mk('s2', 'space/2', 'FLOAT', PRIM, { p1: 8 }),
    mk('s3', 'space/3', 'FLOAT', PRIM, { p1: 16 }), mk('s10', 'space/10', 'FLOAT', PRIM, { p1: 320 }),
  ];
  const brand = [
    mk('primary', 'colour/brand/primary', 'COLOR', BRAND, { coba: alias('VariableID:yellow500'), codi: alias('VariableID:yellow100') }, { description: 'Main brand accent', codeSyntax: { WEB: '--color-brand-primary' } }),
    mk('onprimary', 'colour/brand/on-primary', 'COLOR', BRAND, { coba: alias('VariableID:petrol'), codi: alias('VariableID:navy') }),
    mk('textdef', 'colour/text/default', 'COLOR', BRAND, { coba: alias('VariableID:grey900'), codi: alias('VariableID:navy') }),
    mk('textmuted', 'colour/text/muted', 'COLOR', BRAND, { coba: alias('VariableID:grey500'), codi: rgb('#6B7A99') }),
    mk('bgpage', 'colour/bg/page', 'COLOR', BRAND, { coba: alias('VariableID:white'), codi: alias('VariableID:grey050') }),
    mk('bgbrand', 'colour/bg/brand', 'COLOR', BRAND, { coba: alias('VariableID:petrol'), codi: alias('VariableID:navy') }),
    mk('overlay', 'colour/bg/overlay', 'COLOR', BRAND, { coba: { color: alias('VariableID:grey900'), opacity: alias('VariableID:op50') }, codi: { color: rgb('#000000'), opacity: alias('VariableID:op50') } }),
    mk('broken', 'colour/bg/broken', 'COLOR', BRAND, { coba: alias('VariableID:does-not-exist'), codi: rgb('#123456') }),
    mk('onbrand', 'colour/text/on-brand', 'COLOR', BRAND, { coba: alias('VariableID:white'), codi: alias('VariableID:yellow100') }),
    mk('textdis', 'colour/text/disabled', 'COLOR', BRAND, { coba: rgb('#CCCCCC'), codi: rgb('#CCCCCC') }),
    mk('tooltip', 'colour/text/tooltip', 'COLOR', BRAND, { coba: rgb('#FFFFFF'), codi: rgb('#FFFFFF') }),
    mk('borderdef', 'colour/border/default', 'COLOR', BRAND, { coba: rgb('#DDDDDD'), codi: rgb('#DDDDDD') }),
    mk('borderinv', 'colour/border/active-inverse', 'COLOR', BRAND, { coba: rgb('#93C1B4'), codi: rgb('#00FFAF') }),
    mk('icondef', 'colour/icon/default', 'COLOR', BRAND, { coba: alias('VariableID:grey500'), codi: alias('VariableID:navy') }),
    mk('icononbrand', 'colour/icon/on-brand', 'COLOR', BRAND, { coba: alias('VariableID:yellow500'), codi: alias('VariableID:yellow100') }),
    mk('hidden', 'colour/internal/hidden', 'COLOR', BRAND, { coba: rgb('#FF00FF'), codi: rgb('#00FFFF') }, { hiddenFromPublishing: true }),
    mk('radsm', 'radius/sm', 'FLOAT', BRAND, { coba: 2, codi: 8 }),
    mk('radlg', 'radius/lg', 'FLOAT', BRAND, { coba: 8, codi: 24 }),
    mk('gap', 'space/stack/md', 'FLOAT', BRAND, { coba: alias('VariableID:s3'), codi: alias('VariableID:s2') }),
    mk('fontlg', 'font/size/lg', 'FLOAT', BRAND, { coba: 20, codi: 22 }),
    mk('iconsz', 'icon/size/md', 'FLOAT', BRAND, { coba: 24, codi: 24 }),
    mk('bw', 'border-width/default', 'FLOAT', BRAND, { coba: 1, codi: 2 }),
    mk('opdis', 'opacity/disabled', 'FLOAT', BRAND, { coba: 0.4, codi: 40 }),
    mk('family', 'font/family/base', 'STRING', BRAND, { coba: 'Gotham', codi: 'Inter' }),
    mk('rounded', 'flags/rounded-buttons', 'BOOLEAN', BRAND, { coba: false, codi: true }),
    mk('ease', 'motion/ease/standard', 'EASING', BRAND, { coba: { type: 'EASE_OUT' }, codi: { type: 'LINEAR' } }),
  ];
  const typo = [
    mk('famh', 'font/family/heading', 'STRING', TYPE, { t1: 'Roboto', t2: 'Inter' }),
    mk('sizeh1', 'font/size/h1', 'FLOAT', TYPE, { t1: 32, t2: 28 }),
    mk('lsbody', 'letter-spacing/LS-body1', 'FLOAT', TYPE, { t1: 0, t2: -0.3 }),
  ];
  const libCol: FakeCollection = { id: LIB, key: 'libcol', name: 'Shared tokens', modes: [{ modeId: 'l1', name: 'Default' }], defaultModeId: 'l1', variableIds: ['VariableID:libblue'], remote: true, hiddenFromPublishing: false };
  const libVars = [mk('libblue', 'colour/link', 'COLOR', LIB, { l1: rgb('#0054A6') }, { remote: true })];
  return {
    fileName: 'Design System',
    collections: [
      { id: BRAND, key: 'brandcol', name: 'Brand', modes: brandModes, defaultModeId: 'coba', variableIds: brand.map((v) => v.id), remote: false, hiddenFromPublishing: false },
      { id: PRIM, key: 'primcol', name: 'Primitives', modes: primModes, defaultModeId: 'p1', variableIds: prim.map((v) => v.id), remote: false, hiddenFromPublishing: false },
      { id: TYPE, key: 'typecol', name: 'Typography Tokens', modes: typeModes, defaultModeId: 't1', variableIds: typo.map((v) => v.id), remote: false, hiddenFromPublishing: false },
    ],
    variables: [...brand, ...prim, ...typo],
    libraryCollections: [{ key: 'libcol', libraryName: 'Core library', name: 'Shared tokens', variables: libVars, collection: libCol }],
    textStyles: [
      { id: 'S:h1', name: 'Heading/H1', description: 'Page title', fontName: { family: 'Inter', style: 'Bold' }, fontSize: 32, lineHeight: { value: 40, unit: 'PIXELS' }, letterSpacing: { value: -1, unit: 'PERCENT' }, textCase: 'ORIGINAL', textDecoration: 'NONE', paragraphSpacing: 0, boundVariables: { fontFamily: alias('VariableID:famh'), fontSize: alias('VariableID:sizeh1') } },
      { id: 'S:body', name: 'Body/Regular', description: '', fontName: { family: 'Inter', style: 'Regular' }, fontSize: 14, lineHeight: { unit: 'AUTO' }, letterSpacing: { value: 0, unit: 'PIXELS' }, textCase: 'ORIGINAL', textDecoration: 'NONE', paragraphSpacing: 8, boundVariables: {} },
      { id: 'S:gotham', name: 'Display/Hero', description: '', fontName: { family: 'Gotham', style: 'Bold' }, fontSize: 48, lineHeight: { value: 110, unit: 'PERCENT' }, letterSpacing: { value: 0, unit: 'PIXELS' }, textCase: 'UPPER', textDecoration: 'NONE', paragraphSpacing: 0, boundVariables: {} },
    ],
    effectStyles: [
      { id: 'E:1', name: 'Elevation/1', description: 'Cards', effects: [{ type: 'DROP_SHADOW', color: rgb('#000000', 0.16), offset: { x: 0, y: 4 }, radius: 12, spread: 0, visible: true, blendMode: 'NORMAL', boundVariables: { color: alias('VariableID:grey900') } }] },
      { id: 'E:2', name: 'Elevation/blur', description: '', effects: [{ type: 'BACKGROUND_BLUR', radius: 20, visible: true }, { type: 'INNER_SHADOW', color: rgb('#000000', 0.3), offset: { x: 0, y: -1 }, radius: 0, spread: 0, visible: false, blendMode: 'NORMAL' }] },
    ],
    paintStyles: [
      { id: 'P:1', name: 'Brand/Primary', description: '', paints: [{ type: 'SOLID', color: rgb('#FFCC33'), opacity: 1, visible: true, boundVariables: { color: alias('VariableID:primary') } }] },
      { id: 'P:3', name: 'Text/Default', description: '', paints: [{ type: 'SOLID', color: rgb('#111111'), opacity: 1, visible: true }] },
      { id: 'P:4', name: 'Background/Page', description: '', paints: [{ type: 'SOLID', color: rgb('#FFFFFF'), opacity: 1, visible: true }] },
      { id: 'P:2', name: 'Brand/Gradient', description: '', paints: [{ type: 'GRADIENT_LINEAR', gradientStops: [{ position: 0, color: rgb('#FFCC33') }, { position: 1, color: rgb('#002E3C') }], gradientTransform: [[1, 0, 0], [0, 1, 0]], visible: true }] },
    ],
  };
}
