// DSGN-316: specimo.components.json maps the ids an app already has to design-system components.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyIdentity, readComponentsFile, resolveId } from '../src/components-file.js';
import { buildLayout } from '../src/native-import.js';

const dir = mkdtempSync(join(tmpdir(), 'specimo-components-'));
const write = (name, content) => { const p = join(dir, name); writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content)); return p; };
const file = { version: 1, ids: { 'login-submit': 'button:primary', '*-card': 'card', 'event-*-card': 'card:event' }, code: {} };

test('a missing file is not an error', () => {
  assert.equal(readComponentsFile(join(dir, 'nope.json')), null);
});

test('a valid file is returned with ids and code', () => {
  const p = write('ok.json', { version: 1, ids: { 'login-submit': 'button:primary' }, code: { button: { ios: { path: 'Sources/UI/PrimaryButton.swift', props: { primary: { style: '.primary' } } } } } });
  const f = readComponentsFile(p);
  assert.equal(f.ids['login-submit'], 'button:primary');
  assert.equal(f.code.button.ios.path, 'Sources/UI/PrimaryButton.swift');
});

test('an invalid file stops with the path and the reason', () => {
  const cases = {
    'v2.json': [{ version: 2 }, /version/],
    'broken.json': ['{ "version": 1, ', /JSON/i],
    'upper.json': [{ version: 1, ids: { a: 'Button' } }, /ids\.a/],
    'platform.json': [{ version: 1, code: { button: { flutter: { path: 'x' } } } }, /flutter/],
    'nopath.json': [{ version: 1, code: { button: { ios: { notes: 'x' } } } }, /path/],
    'array.json': [[], /object/],
  };
  for (const [name, [content, reason]] of Object.entries(cases)) {
    const p = write(name, content);
    assert.throws(() => readComponentsFile(p), (e) => e.message.startsWith(`${p}: `) && reason.test(e.message), name);
  }
});

test('invalid JSON names the line', () => {
  const p = write('line.json', '{\n  "version": 1,\n  "ids": { "a": }\n}');
  assert.throws(() => readComponentsFile(p), /line 3/);
});

test('an exact id wins over a pattern, and the longer pattern over the shorter', () => {
  assert.deepEqual(resolveId(file, 'login-submit'), { component: 'button', variant: 'primary' });
  assert.deepEqual(resolveId(file, 'venue-card'), { component: 'card' });
  assert.deepEqual(resolveId(file, 'event-12-card'), { component: 'card', variant: 'event' });
  assert.equal(resolveId(file, 'user@home'), null);
  assert.equal(resolveId(null, 'login-submit'), null);
});

test('two equally specific patterns for one id are an error that names both', () => {
  const clash = { version: 1, ids: { 'a-*': 'card', '*-b': 'button' } };
  assert.throws(() => resolveId(clash, 'a-b'), (e) => e.message.includes('a-*') && e.message.includes('*-b') && e.message.includes('a-b'));
});

test('applyIdentity marks nested nodes, splits ids the app wrote, and leaves declared components alone', () => {
  const root = { tag: 'main', children: [
    { tag: 'div', children: [{ tag: 'button', id: 'login-submit', text: 'Sign in' }] },
    { tag: 'div', id: 'venue-card', component: 'tile' },
    { tag: 'button', id: 'pay@button:secondary' },
    { tag: 'a', id: 'user@Home' },
  ] };
  applyIdentity(file, root);
  const [wrap, declared, written, odd] = root.children;
  assert.deepEqual(wrap.children[0], { tag: 'button', id: 'login-submit', text: 'Sign in', component: 'button', variant: 'primary' });
  assert.deepEqual(declared, { tag: 'div', id: 'venue-card', component: 'tile' });
  assert.deepEqual(written, { tag: 'button', id: 'pay', component: 'button', variant: 'secondary' });
  assert.deepEqual(odd, { tag: 'a', id: 'user@Home' });
  // without a file, ids the app wrote are still split
  const lone = { tag: 'button', id: '@card' };
  applyIdentity(null, lone);
  assert.deepEqual(lone, { tag: 'button', component: 'card' });
});

test('native import: an existing id becomes a component through the file; an id the app wrote wins', () => {
  const root = buildLayout({ width: 400, height: 300, elements: [
    { id: 'login-submit', role: 'button', label: 'Sign in', frame: [16, 16, 200, 44] },
    { id: 'venue-card@tile', role: 'button', label: 'Venue', frame: [16, 80, 200, 44] },
  ] }, [], null, file);
  const [submit, venue] = root.children;
  assert.equal(submit.id, 'login-submit');
  assert.equal(submit.component, 'button');
  assert.equal(submit.variant, 'primary');
  assert.equal(venue.component, 'tile');
  assert.equal(venue.id, 'venue-card');
});

// ── DSGN-317: match components by the name the app's code gives them ───────────────────────────────────────────────
const typed = { version: 1, ids: { buy: 'card' }, types: { PrimaryButton: { component: 'button', variantProp: 'variant', defaultVariant: 'primary' }, EventCard: 'card', Chip: { component: 'chip' } }, code: {} };

test('types: a wrong entry stops with the path', () => {
  const cases = {
    't1.json': [{ version: 1, types: { PrimaryButton: 'Button' } }, /types\.PrimaryButton/],
    't2.json': [{ version: 1, types: { PrimaryButton: { component: 'button', variantProp: 5 } } }, /types\.PrimaryButton\.variantProp/],
    't3.json': [{ version: 1, types: { 'Primary Button': 'button' } }, /types\.Primary Button/],
    't4.json': [{ version: 1, types: { PrimaryButton: { component: 'button', defaultVariant: 'Big' } } }, /defaultVariant/],
    't5.json': [{ version: 1, types: [] }, /types/],
  };
  for (const [name, [content, reason]] of Object.entries(cases)) {
    const p = write(name, content);
    assert.throws(() => readComponentsFile(p), (e) => e.message.startsWith(`${p}: `) && reason.test(e.message), name);
  }
  assert.deepEqual(readComponentsFile(write('t-ok.json', typed)).types.EventCard, 'card');
});

test('types: the component name decides, the variant comes from a prop or the default', async () => {
  const { identify } = await import('../src/components-file.js');
  assert.deepEqual(identify(typed, { tag: 'button' }, { name: 'PrimaryButton', props: { variant: 'secondary' } }), { tag: 'button', component: 'button', variant: 'secondary' });
  assert.deepEqual(identify(typed, { tag: 'button' }, { name: 'PrimaryButton', props: { title: 'Pay' } }), { tag: 'button', component: 'button', variant: 'primary' });
  assert.deepEqual(identify(typed, { tag: 'button' }, { name: 'PrimaryButton', props: { variant: 'Fancy One' } }), { tag: 'button', component: 'button', variant: 'primary' });
  assert.deepEqual(identify(typed, { tag: 'div' }, { name: 'EventCard' }), { tag: 'div', component: 'card' });
  assert.deepEqual(identify(typed, { tag: 'div' }, { name: 'Unknown' }), { tag: 'div' });
  assert.deepEqual(identify(null, { tag: 'div' }, { name: 'EventCard' }), { tag: 'div' });
});

test('types: the id wins over the type name (written in the app first, then the ids section)', async () => {
  const { identify } = await import('../src/components-file.js');
  assert.deepEqual(identify(typed, { tag: 'button', id: 'pay@card' }, { name: 'PrimaryButton' }), { tag: 'button', id: 'pay', component: 'card' });
  assert.deepEqual(identify(typed, { tag: 'button', id: 'buy' }, { name: 'PrimaryButton' }), { tag: 'button', id: 'buy', component: 'card' });
});

test('types: a measured tree gets its components from the names in it', async () => {
  const { treeToCapture } = await import('../src/tree-import.js');
  const { readFileSync } = await import('node:fs');
  const card = JSON.parse(readFileSync(new URL('./fixtures-card-tree.json', import.meta.url), 'utf8'));
  const { root } = treeToCapture(card, { width: 393, height: 800, file: { ...typed, ids: {} } });
  assert.equal(root.children[0].component, 'card');
  const button = root.children[0].children[2].children[1];
  assert.deepEqual([button.component, button.variant, button.id], ['button', 'primary', 'buy']);
});
