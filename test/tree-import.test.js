// DSGN-317: a measured tree becomes the capture directly — no layout guessed from frames, no colours sampled.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { treeToCapture } from '../src/tree-import.js';

const card = JSON.parse(readFileSync(new URL('./fixtures-card-tree.json', import.meta.url), 'utf8'));
const GROUPS = ['layout', 'style', 'font', 'size'];
const countGroups = (n) => GROUPS.filter((g) => n[g] && !(n.inferred ?? []).includes(g)).length + (n.children ?? []).reduce((s, c) => s + countGroups(c), 0);

test('the reference card: layout, colours and type come straight from the tree', () => {
  const { root, stats } = treeToCapture(card, { width: 393, height: 800 });
  assert.equal(root.tag, 'main');
  assert.equal(root.style['min-height'], '800px');
  assert.equal(root.style.padding, '40px 24px 0px 24px');
  const c = root.children[0];
  assert.equal(c.tag, 'div');
  assert.equal(c.id, 'event-card');
  assert.deepEqual(c.style, { display: 'flex', 'flex-direction': 'column', 'align-items': 'stretch', 'justify-content': 'flex-start', gap: '12px', padding: '16px 16px 16px 16px', 'background-color': '#F4F1EA', 'border-radius': '12px', 'border-width': '1px', 'border-style': 'solid', 'border-color': '#D9D4C7' });
  const [title, sub, row] = c.children;
  assert.deepEqual(title, { tag: 'p', text: 'Jazz night', style: { 'font-size': '22px', 'font-weight': '700', color: '#1B1B1F' }, inferred: [] });
  assert.equal(sub.style.color, '#5B5B66');
  assert.equal(row.style['flex-direction'], 'row');
  assert.equal(row.style['justify-content'], 'space-between');
  assert.equal(row.style['align-items'], 'center');
  const [price, button] = row.children;
  assert.equal(price.tag, 'span', 'text inside a row is inline');
  assert.equal(button.tag, 'button');
  assert.equal(button.id, 'buy');
  assert.equal(button.text, 'Buy ticket');
  assert.ok(!button.children, "the button's own label is its text, not a child");
  assert.equal(button.style['background-color'], '#3355FF');
  assert.equal(button.style.padding, '12px 20px 12px 20px');
  assert.equal(button.style['font-size'], '16px');
  assert.equal(button.style['font-weight'], '600');
  assert.equal(button.style.color, '#FFFFFF');
  assert.equal(button.style['font-family'], '"Inter-SemiBold", system-ui, sans-serif', 'a native font name falls back to the system font, not to a serif');
  assert.equal(button.style['border-width'], '0px', "a button without a border doesn't get the browser's default one");
  assert.deepEqual(stats, { nodes: 8, measured: countGroups(card), inferred: 0, untranslated: {} });
});

test('a child the reporter could not read stays, marked inferred, inside the measured parent', () => {
  const { root, stats } = treeToCapture({ type: 'view', layout: { direction: 'row', gap: 8 }, children: [{ type: 'text', text: 'Map', inferred: ['layout', 'style', 'font', 'size'] }] }, { width: 100, height: 100 });
  assert.equal(root.style.gap, '8px');
  assert.deepEqual(root.children[0], { tag: 'span', text: 'Map', inferred: ['layout', 'style', 'font', 'size'] });
  assert.equal(stats.inferred, 4);
  assert.equal(stats.measured, 1);
});

test('what has no place in the format is counted by name, and the element is kept', () => {
  const { root, stats } = treeToCapture({ type: 'view', children: [{ type: 'view', untranslated: { transform: 1, shadowOffset: 1 } }, { type: 'view', untranslated: { transform: 1 } }] }, { width: 100, height: 100 });
  assert.equal(root.children.length, 2);
  assert.deepEqual(stats.untranslated, { transform: 2, shadowOffset: 1 });
});

test('fill, hug and fixed sizes follow the parent direction; margins and other details carry over', () => {
  const t = (direction, size) => treeToCapture({ type: 'view', layout: { direction }, children: [{ type: 'view', size }] }, { width: 100, height: 100 }).root.children[0].style ?? {};
  assert.deepEqual(t('row', { width: 'fill' }), { flex: '1 1 0%' });
  assert.deepEqual(t('column', { width: 'fill' }), { 'align-self': 'stretch' });
  assert.deepEqual(t('column', { height: 'fill' }), { flex: '1 1 0%' });
  assert.deepEqual(t('row', { height: 'fill' }), { 'align-self': 'stretch' });
  assert.deepEqual(t('row', { width: 120, height: 44.5 }), { width: '120px', height: '44.5px' });
  assert.deepEqual(t('row', { width: 'hug', grow: 2 }), { 'flex-grow': '2' });
  const { root } = treeToCapture({ type: 'scroll', layout: { direction: 'column', wrap: true }, style: { opacity: 0.5 }, children: [
    { type: 'input', id: 'email', label: 'Email', margin: [8, 0, 0, 0], font: { lineHeight: 20, align: 'center' } },
    { type: 'image', label: 'Poster', size: { width: 64, height: 64 } },
  ] }, { width: 100, height: 100 });
  assert.equal(root.style['flex-wrap'], 'wrap');
  assert.equal(root.style.opacity, '0.5');
  const [input, image] = root.children;
  assert.deepEqual([input.tag, input.id, input.attrs], ['input', 'email', { type: 'text', placeholder: 'Email' }]);
  assert.equal(input.style.margin, '8px 0px 0px 0px');
  assert.equal(input.style['line-height'], '20px');
  assert.equal(input.style['text-align'], 'center');
  assert.deepEqual([image.tag, image.label, image.style.width], ['img', 'Poster', '64px']);
});

test('ids the app wrote and the components file apply to tree nodes too', () => {
  const file = { version: 1, ids: { buy: 'button:primary' }, code: {} };
  const { root } = treeToCapture({ type: 'view', children: [{ type: 'button', id: 'buy', children: [{ type: 'text', text: 'Buy' }] }, { type: 'view', id: 'venue@card' }] }, { width: 100, height: 100, file });
  assert.deepEqual([root.children[0].component, root.children[0].variant], ['button', 'primary']);
  assert.deepEqual([root.children[1].id, root.children[1].component], ['venue', 'card']);
});

test('found on a device: buttons carry no browser chrome, and a bordered or plain button keeps what the app set', () => {
  const b = (node) => treeToCapture({ type: 'view', children: [node] }, { width: 100, height: 100 }).root.children[0].style;
  assert.deepEqual(b({ type: 'button', children: [{ type: 'text', text: 'Skip' }] }), { 'border-width': '0px', 'background-color': 'transparent' });
  const bordered = b({ type: 'button', style: { borderWidth: 2, borderColor: '#000000', background: '#FFFFFF' } });
  assert.equal(bordered['border-width'], '2px');
  assert.equal(bordered['background-color'], '#FFFFFF');
});
