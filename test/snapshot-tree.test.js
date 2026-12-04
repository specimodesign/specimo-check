// DSGN-317 (E15 phase 2): snapshot format 2 carries the screen as the app declares it (a measured tree).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateTree } from '../src/snapshot-tree.js';
import { readNativeSnapshots } from '../src/native.js';

const card = JSON.parse(readFileSync(new URL('./fixtures-card-tree.json', import.meta.url), 'utf8'));
const clone = (v) => JSON.parse(JSON.stringify(v));

test('a valid tree is accepted and its nodes counted', () => {
  assert.deepEqual(validateTree(card), { nodes: 8 });
  assert.deepEqual(validateTree({ type: 'view', children: [{ type: 'text', text: 'a' }, { type: 'view', children: [{ type: 'image' }] }] }), { nodes: 4 });
});

test('an invalid value is refused with the path to it', () => {
  const cases = [
    [(t) => { t.children[0].type = 'div'; }, /children\[0\]\.type/],
    [(t) => { t.children[0].layout.direction = 'diagonal'; }, /children\[0\]\.layout\.direction/],
    [(t) => { t.children[0].style.background = 'red'; }, /children\[0\]\.style\.background/],
    [(t) => { t.children[0].layout.padding = [1, 2, 3]; }, /children\[0\]\.layout\.padding/],
    [(t) => { t.children[0].size = { width: 'wide' }; }, /children\[0\]\.size\.width/],
    [(t) => { t.children[0].children[0].font.weight = 'bold'; }, /children\[0\]\.children\[0\]\.font\.weight/],
    [(t) => { t.children[0].inferred = ['colour']; }, /children\[0\]\.inferred/],
    [(t) => { t.children = 'none'; }, /children/],
    [(t) => { t.children[0].component = { name: 5 }; }, /children\[0\]\.component/],
  ];
  for (const [mutate, reason] of cases) {
    const t = clone(card); mutate(t);
    assert.throws(() => validateTree(t), reason);
  }
  assert.throws(() => validateTree(null), /object/);
});

test('a tree that is too deep or too large is refused, never walked forever', () => {
  let deep = { type: 'view' };
  for (let i = 0; i < 61; i++) deep = { type: 'view', children: [deep] };
  assert.throws(() => validateTree(deep), /too deep/);
  assert.throws(() => validateTree({ type: 'view', children: Array.from({ length: 4001 }, () => ({ type: 'text', text: 'x' })) }), /too many nodes/);
  const loop = { type: 'view', children: [] }; loop.children.push(loop);
  assert.throws(() => validateTree(loop), /too deep/);
});

test('readNativeSnapshots: format 2 with a tree, a bad tree, format 1 and an unknown format', () => {
  const dir = mkdtempSync(join(tmpdir(), 'specimo-tree-'));
  const base = { platform: 'android', state: 'default', theme: 'light', width: 390, height: 700, elements: [{ id: 'buy', role: 'button', label: 'Buy ticket', frame: [16, 190, 358, 48] }] };
  writeFileSync(join(dir, 'a.specimo.json'), JSON.stringify({ ...base, format: 2, screen: 'good', tree: card }));
  writeFileSync(join(dir, 'b.specimo.json'), JSON.stringify({ ...base, format: 2, screen: 'bad', tree: { type: 'div' } }));
  writeFileSync(join(dir, 'c.specimo.json'), JSON.stringify({ ...base, format: 1, screen: 'old' }));
  writeFileSync(join(dir, 'd.specimo.json'), JSON.stringify({ ...base, format: 3, screen: 'future' }));
  writeFileSync(join(dir, 'e.specimo.json'), JSON.stringify({ ...base, format: 2, screen: 'no-tree' }));
  const { snapshots, errors } = readNativeSnapshots(dir, 'android');
  assert.deepEqual(snapshots.map((s) => s.screen), ['good', 'old', 'no-tree']);
  assert.equal(snapshots[0].tree.children[0].id, 'event-card');
  assert.ok(!('tree' in snapshots[1]));
  assert.equal(errors.length, 2);
  assert.match(errors[0], /^b\.specimo\.json: tree: type/);
  assert.match(errors[1], /^d\.specimo\.json: /);
});

test('found on a real app: position, text details, size limits, per-side borders and corners, shadows', () => {
  const ok = { type: 'view', position: { top: 0, left: 0, right: 0, bottom: 0 }, style: { radius: [0, 0, 28, 28], borderWidth: [1, 0, 0, 0], borderColor: '#E3E6DF', shadow: { x: 0, y: 10, blur: 24, color: '#14232F1F' } }, size: { minHeight: 52, maxWidth: 420, minWidth: 44, self: 'center' },
    children: [{ type: 'text', text: 'Create an account', font: { letterSpacing: -0.2, decoration: 'underline' } }, { type: 'input', layout: { padding: [12, 16, 12, 16] } }] };
  assert.deepEqual(validateTree(ok), { nodes: 3 });
  const bad = (mutate, reason) => { const t = clone(ok); mutate(t); assert.throws(() => validateTree(t), reason); };
  bad((t) => { t.position.top = 'auto'; }, /position\.top/);
  bad((t) => { t.style.radius = [1, 2]; }, /style\.radius/);
  bad((t) => { t.style.shadow.color = 'black'; }, /style\.shadow/);
  bad((t) => { t.size.self = 'middle'; }, /size\.self/);
  bad((t) => { t.children[0].font.decoration = 'blink'; }, /font\.decoration/);
});
