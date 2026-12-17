import { test } from 'node:test';
import assert from 'node:assert/strict';
import { colorRole, defaultA11y, isExempt, onContext, pairBackgrounds, segments } from '../src/lib/roles';

test('segments split paths, kebab, snake and camel case', () => {
  assert.deepEqual(segments('color/text/onPrimary-Strong'), [['color'], ['text'], ['on', 'primary', 'strong']]);
  assert.deepEqual(segments('bg/inverted'), [['bg'], ['inverse']]);
});

test('roles', () => {
  assert.equal(colorRole('color/text/default'), 'text');
  assert.equal(colorRole('colour/text/on-primary'), 'text');
  assert.equal(colorRole('icon/on-brand'), 'icon');
  assert.equal(colorRole('color/icon/surface'), 'icon', 'first role word wins');
  assert.equal(colorRole('background/text-highlight'), 'bg', 'first segment decides');
  assert.equal(colorRole('surface/raised'), 'bg');
  assert.equal(colorRole('colour/brand/on-primary'), 'text', 'on-x without a role word is text');
  assert.equal(colorRole('colour/brand/primary'), 'other');
  assert.equal(colorRole('border/default'), 'other');
  assert.equal(colorRole('colour/yellow/500'), 'other');
  assert.equal(colorRole('Content/Primary'), 'text');
  assert.equal(colorRole('bgPage'), 'bg', 'camel case');
});

test('on-context', () => {
  assert.deepEqual(onContext('text/on-primary'), ['primary']);
  assert.deepEqual(onContext('icon/onBrandStrong'), ['brand', 'strong']);
  assert.equal(onContext('text/on-surface'), null, 'on-surface is plain default text');
  assert.deepEqual(onContext('text/inverse'), ['inverse']);
  assert.deepEqual(onContext('text/inverted/muted'), ['inverse']);
  assert.equal(onContext('text/default'), null);
  assert.equal(onContext('text/icon'), null);
});

test('pairing: on-x goes to its own background, default text skips those', () => {
  const fgs = ['text/default', 'text/muted', 'text/on-brand', 'text/inverse', 'icon/default', 'icon/on-primary'];
  const bgs = ['bg/page', 'bg/subtle', 'bg/brand', 'bg/inverse'];
  const others = ['brand/primary'];
  const p = pairBackgrounds(fgs, bgs, others);
  assert.deepEqual(p.get('text/default'), { bgs: ['bg/page', 'bg/subtle'], how: 'default' });
  assert.deepEqual(p.get('icon/default'), { bgs: ['bg/page', 'bg/subtle'], how: 'default' });
  assert.deepEqual(p.get('text/on-brand'), { bgs: ['bg/brand'], how: 'context' });
  assert.deepEqual(p.get('text/inverse'), { bgs: ['bg/inverse'], how: 'context' });
  assert.deepEqual(p.get('icon/on-primary'), { bgs: ['brand/primary'], how: 'context' }, 'falls back to non-bg colours named after the context');
});

test('pairing falls back to every background when nothing matches', () => {
  const p = pairBackgrounds(['text/on-danger'], ['bg/page', 'bg/brand']);
  assert.deepEqual(p.get('text/on-danger'), { bgs: ['bg/page', 'bg/brand'], how: 'all' });
});

test('exempt tokens and default a11y per collection', () => {
  assert.ok(isExempt('text/disabled'));
  assert.ok(!isExempt('text/default'));
  assert.equal(defaultA11y('Semantic', ['text/default', 'bg/page']), true);
  assert.equal(defaultA11y('Global tokens', ['text/default', 'bg/page']), false);
  assert.equal(defaultA11y('Primitives', ['blue/500']), false);
  assert.equal(defaultA11y('Brand', ['brand/500', 'brand/600']), false, 'no text/icon and bg tokens');
});
