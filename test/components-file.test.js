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
