import { test } from 'node:test';
import assert from 'node:assert/strict';
import { colorRole, defaultA11y, isExempt, onContext, pairBackgrounds, parseName, segments } from '../src/lib/roles';

test('segments: paths, kebab, camel, plural and inverted', () => {
  assert.deepEqual(segments('color/text/onPrimary-Strong'), [['color'], ['text'], ['on', 'primary', 'strong']]);
  assert.deepEqual(segments('bg/inverted'), [['bg'], ['inverse']]);
  assert.deepEqual(segments('color-background-surfaces'), [['color', 'background', 'surface']]);
});

test('roles, including COCO-style names with group folders', () => {
  assert.equal(colorRole('Border Colours/color-border-active-inverse'), 'border', 'inverse alone does not make a text colour');
  assert.equal(colorRole('Border Colours/color-border-button-secondary-inverse'), 'border');
  assert.equal(colorRole('Text Colours/color-text-default-inverse'), 'text');
  assert.equal(colorRole('Icon Colours/color-icon-button-primary'), 'icon');
  assert.equal(colorRole('Background Colours/color-background-controls-active-inverse'), 'bg');
  assert.equal(colorRole('color-chart-surfaces-inverse'), 'bg');
  assert.equal(colorRole('color-background-divider-inverse'), 'bg', 'the first role word of the token wins');
  assert.equal(colorRole('static palette/static-full-white'), 'other');
  assert.equal(colorRole('colour/text/on-primary'), 'text');
  assert.equal(colorRole('colour/brand/on-primary'), 'text', 'on-x without a role word is text');
  assert.equal(colorRole('color/icon/surface'), 'icon');
  assert.equal(colorRole('surface/raised'), 'bg');
  assert.equal(colorRole('bgPage'), 'bg');
  assert.equal(colorRole('colour/yellow/500'), 'other');
});

test('parseName separates qualifiers, states and inverse', () => {
  const p = parseName('Background Colours/color-background-button-primary-pressed-inverse');
  assert.deepEqual([...p.qualifiers], ['button', 'primary']);
  assert.deepEqual([...p.states], ['pressed']);
  assert.equal(p.inverse, true);
  assert.deepEqual([...parseName('color-background-touchArea-inverse').qualifiers], ['touch', 'area']);
});

test('on-context', () => {
  assert.deepEqual(onContext('text/on-primary'), ['primary']);
  assert.deepEqual(onContext('text/on-brand'), ['brand']);
  assert.deepEqual(onContext('icon/onBrandStrong'), ['brand', 'strong']);
  assert.equal(onContext('text/on-surface'), null);
  assert.equal(onContext('text/default'), null);
});

const COCO_BG = [
  'Background Colours/color-background-surfaces',
  'Background Colours/color-background-surfaces-inverse',
  'Background Colours/color-background-page',
  'Background Colours/color-background-button-primary',
  'Background Colours/color-background-button-primary-pressed',
  'Background Colours/color-background-button-primary-inverse',
  'Background Colours/color-background-button-primary-pressed-inverse',
  'Background Colours/color-background-button-secondary',
  'Background Colours/color-background-controls-active',
  'Background Colours/color-background-controls-inactive',
  'Background Colours/color-background-controls-active-inverse',
  'Background Colours/color-background-snackbar-inverse',
  'Background Colours/color-background-disabled',
  'Background Colours/color-background-disabled-inverse',
  'Background Colours/color-background-success',
  'Background Colours/color-chart-surfaces-inverse',
];

test('pairing only uses combinations the names say belong together', () => {
  const fgs = [
    'Text Colours/color-text-default',
    'Text Colours/color-text-default-inverse',
    'Text Colours/color-text-subtle',
    'Text Colours/color-text-success',
    'Text Colours/color-text-button-primary',
    'Text Colours/color-text-button-primary-inverse',
    'Text Colours/color-text-controls-active',
    'Text Colours/color-text-snackbar-inverse',
    'Text Colours/color-text-disabled',
    'Icon Colours/color-icon-default',
    'Icon Colours/color-icon-button-secondary',
    'Text Colours/color-text-tooltip',
  ];
  const p = pairBackgrounds(fgs, COCO_BG);
  const bgs = (n: string) => p.get(n)!.bgs.map((b) => b.split('/').pop());
  assert.deepEqual(bgs('Text Colours/color-text-default'), ['color-background-surfaces', 'color-background-page']);
  assert.equal(p.get('Text Colours/color-text-default')!.how, 'generic');
  assert.deepEqual(p.get('Text Colours/color-text-default')!.matchedOn, [], 'default is generic, not an intent');
  assert.deepEqual(p.get('Text Colours/color-text-success')!.matchedOn, ['success']);
  assert.deepEqual(bgs('Text Colours/color-text-default-inverse'), ['color-background-surfaces-inverse'], 'not snackbar, chart, controls or disabled');
  assert.deepEqual(bgs('Text Colours/color-text-subtle'), ['color-background-surfaces', 'color-background-page']);
  assert.deepEqual(bgs('Text Colours/color-text-success'), ['color-background-surfaces', 'color-background-page', 'color-background-success']);
  assert.deepEqual(bgs('Text Colours/color-text-button-primary'), ['color-background-button-primary', 'color-background-button-primary-pressed'], 'not secondary');
  assert.equal(p.get('Text Colours/color-text-button-primary')!.how, 'component');
  assert.deepEqual(bgs('Text Colours/color-text-button-primary-inverse'), ['color-background-button-primary-inverse', 'color-background-button-primary-pressed-inverse']);
  assert.deepEqual(bgs('Text Colours/color-text-controls-active'), ['color-background-controls-active'], 'state must match');
  assert.deepEqual(bgs('Text Colours/color-text-snackbar-inverse'), ['color-background-snackbar-inverse']);
  assert.deepEqual(bgs('Text Colours/color-text-disabled'), ['color-background-disabled']);
  assert.deepEqual(pairBackgrounds(['text/disabled'], ['bg/page', 'bg/brand']).get('text/disabled')!.bgs, ['bg/page'],
    'no disabled background: disabled text falls back to normal surfaces');
  assert.deepEqual(pairBackgrounds(['text/controls-active'], ['bg/controls', 'bg/page']).get('text/controls-active')!.bgs, ['bg/controls'],
    'no background in that state: other fills of the same component');
  assert.deepEqual(bgs('Icon Colours/color-icon-default'), ['color-background-surfaces', 'color-background-page']);
  assert.deepEqual(bgs('Icon Colours/color-icon-button-secondary'), ['color-background-button-secondary']);
  assert.deepEqual(p.get('Text Colours/color-text-tooltip'), { bgs: [], how: 'none', matchedOn: ['tooltip'] }, 'unknown component stays unpaired');
});

test('on-x and inverse pairing', () => {
  const p = pairBackgrounds(['text/on-brand', 'text/inverse', 'icon/on-primary', 'text/default'], ['bg/page', 'bg/brand', 'bg/inverse'], ['brand/primary']);
  assert.deepEqual(p.get('text/on-brand')!.bgs, ['bg/brand']);
  assert.deepEqual(p.get('text/inverse')!.bgs, ['bg/inverse']);
  assert.deepEqual(p.get('icon/on-primary')!.bgs, ['brand/primary'], 'non-background colour named after the context');
  assert.deepEqual(p.get('text/default')!.bgs, ['bg/page'], 'brand is a component word, so bg/brand is not a generic surface');
});

test('exempt tokens and default a11y per collection', () => {
  assert.ok(isExempt('text/disabled'));
  assert.ok(!isExempt('text/default'));
  assert.equal(defaultA11y('COCO Themes', ['color-text-default', 'color-background-page']), true);
  assert.equal(defaultA11y('Semantic', ['text/default', 'bg/page']), true);
  assert.equal(defaultA11y('Global tokens', ['text/default', 'bg/page']), false);
  assert.equal(defaultA11y('Primitives', ['blue/500']), false);
  assert.equal(defaultA11y('Brand', ['brand/500', 'brand/600']), false);
});
