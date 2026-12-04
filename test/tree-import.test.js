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
  assert.deepEqual([image.tag, image.role, image.label, image.style.width], ['div', 'img', 'Poster', '64px'], 'no picture came along: the place and the description stay');
  const withPicture = treeToCapture({ type: 'view', children: [{ type: 'image', label: 'Poster', frame: [0, 0, 64, 64] }] }, { width: 100, height: 100, image: () => 'data:image/webp;base64,AAAA' }).root.children[0];
  assert.deepEqual([withPicture.tag, withPicture.attrs.src, withPicture.label], ['img', 'data:image/webp;base64,AAAA', 'Poster']);
});

test('ids the app wrote and the components file apply to tree nodes too', () => {
  const file = { version: 1, ids: { buy: 'button:primary' }, code: {} };
  const { root } = treeToCapture({ type: 'view', children: [{ type: 'button', id: 'buy', children: [{ type: 'text', text: 'Buy' }] }, { type: 'view', id: 'venue@card' }] }, { width: 100, height: 100, file });
  assert.deepEqual([root.children[0].component, root.children[0].variant], ['button', 'primary']);
  assert.deepEqual([root.children[1].id, root.children[1].component], ['venue', 'card']);
});

test('found on a device: buttons carry no browser chrome, and a bordered or plain button keeps what the app set', () => {
  const b = (node) => treeToCapture({ type: 'view', children: [node] }, { width: 100, height: 100 }).root.children[0].style;
  assert.deepEqual(b({ type: 'button', children: [{ type: 'text', text: 'Skip' }] }), { 'border-width': '0px', 'background-color': 'transparent', 'text-align': 'left' });
  const bordered = b({ type: 'button', style: { borderWidth: 2, borderColor: '#000000', background: '#FFFFFF' } });
  assert.equal(bordered['border-width'], '2px');
  assert.equal(bordered['background-color'], '#FFFFFF');
});

test('found on a real app: absolute layers, text details, size limits, per-side borders, shadows, images without a picture', () => {
  const { root, stats } = treeToCapture({ type: 'view', layout: { direction: 'column' }, children: [
    { type: 'view', position: { top: 0, left: 0, right: 0, bottom: 0 }, style: { background: '#0F2229' } },
    { type: 'view', style: { radius: [0, 0, 28, 28], borderWidth: [1, 0, 0, 0], borderColor: '#E3E6DF', shadow: { x: 0, y: 10, blur: 24, color: '#14232F1F' } }, size: { minHeight: 52, maxWidth: 420, self: 'center' } },
    { type: 'text', text: 'Create an account', font: { letterSpacing: -0.2, decoration: 'underline' } },
    { type: 'input', id: 'email', layout: { padding: [12, 16, 12, 16] } },
    { type: 'image', label: 'Guests raising glasses', size: { width: 200, height: 120 } },
    { type: 'button', layout: { direction: 'row', justify: 'space-between' }, children: [{ type: 'text', text: 'Where' }, { type: 'image', size: { width: 20, height: 20 } }] },
  ] }, { width: 400, height: 800 });
  const [layer, card, link, input, image, button] = root.children;
  assert.equal(root.style.position, 'relative', 'the parent of an absolute layer anchors it');
  assert.deepEqual(layer.style, { 'background-color': '#0F2229', position: 'absolute', top: '0px', right: '0px', bottom: '0px', left: '0px' });
  assert.equal(card.style['border-radius'], '0px 0px 28px 28px');
  assert.equal(card.style['border-width'], '1px 0px 0px 0px');
  assert.equal(card.style['border-style'], 'solid');
  assert.equal(card.style['box-shadow'], '0px 10px 24px #14232F1F');
  assert.deepEqual([card.style['min-height'], card.style['max-width'], card.style['align-self']], ['52px', '420px', 'center']);
  assert.deepEqual([link.style['letter-spacing'], link.style['text-decoration']], ['-0.2px', 'underline']);
  assert.equal(input.style.padding, '12px 16px 12px 16px');
  assert.ok(!input.style.display, 'an input is not a flex container');
  assert.deepEqual([image.tag, image.role, image.label, image.style.width], ['div', 'img', 'Guests raising glasses', '200px']);
  assert.equal(button.style['text-align'], 'left', 'React Native text starts at the left; a browser centres button text');
  assert.deepEqual(stats.untranslated, { image: 2 }, 'pictures that could not be carried over are counted');
});

test('found on a real app: text fields, weights named in the font family, and line heights from measured frames', () => {
  const { root } = treeToCapture({ type: 'view', layout: { direction: 'column' }, children: [
    { type: 'input', id: 'email', text: 'anna@example.com', label: 'Email', font: { size: 16 }, size: { grow: 1 } },
    { type: 'input', style: { borderWidth: 1, borderColor: '#D9DDD3', background: '#FFFFFF' } },
    { type: 'text', text: 'Welcome back', font: { size: 28, family: 'Geist_700Bold' }, frame: [20, 52, 300, 34] },
    { type: 'text', text: 'Sign in to see your requests, chats and bookings.', font: { size: 15, family: 'Geist_400Regular' }, frame: [20, 90, 371, 44] },
    { type: 'text', text: 'Set', font: { size: 15, family: 'Geist_600SemiBold', weight: 500, lineHeight: 22 }, frame: [20, 140, 30, 22] },
  ] }, { width: 411, height: 838 });
  const [email, bordered, title, body, set] = root.children;
  assert.deepEqual(email.attrs, { type: 'text', placeholder: 'anna@example.com' });
  assert.equal(email.label, 'Email');
  assert.deepEqual([email.style['border-width'], email.style['background-color'], email.style['min-width']], ['0px', 'transparent', '0px'], 'no browser chrome on a text field');
  assert.deepEqual([bordered.style['border-width'], bordered.style['background-color']], ['1px', '#FFFFFF']);
  assert.equal(title.style['font-weight'], '700');
  assert.equal(title.style['line-height'], '34px', 'one line: the measured height is the line height');
  assert.equal(body.style['font-weight'], '400');
  assert.equal(body.style['line-height'], '22px', 'two lines of 15px text in 44px');
  assert.deepEqual([set.style['font-weight'], set.style['line-height']], ['500', '22px'], 'what the app set wins over what the family name or the frame suggests');
});
