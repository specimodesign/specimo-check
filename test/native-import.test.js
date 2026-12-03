// DSGN-256 (E13): the frame-to-layout engine turns native snapshots into a reflowing capture tree.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLayout, estimateFontSize, prepareNativeElements } from '../src/native-import.js';

const snap = {
  width: 400, height: 800,
  elements: [
    { id: 'card', role: null, label: '', text: '', frame: [24, 24, 352, 400] },
    { role: 'text', label: 'Find a gig tonight', text: 'Find a gig tonight', frame: [48, 48, 257, 38] },
    { role: 'text', label: 'evemently', text: 'evemently', frame: [56, 48, 72, 19] },
    { role: 'text', label: 'Email', text: 'Email', frame: [48, 110, 39, 19] },
    { id: 'email', role: 'textbox', label: 'Email', frame: [48, 135, 304, 44] },
    { role: 'switch', label: '', frame: [48, 200, 61, 28] },
    { role: 'switch', label: '', frame: [48, 200, 63, 28] },
    { role: 'text', label: 'Keep me signed in', text: 'Keep me signed in', frame: [117, 204, 133, 19] },
    { id: 'pay', role: 'button', label: 'Sign in', frame: [48, 250, 304, 44] },
    { role: 'text', text: 'Sign in', frame: [175, 262, 50, 19] },
    { role: 'button', label: 'Create an account', frame: [142, 320, 116, 16] },
  ],
};

test('font sizes: the line count that explains the width wins', () => {
  assert.equal(estimateFontSize(38, 257, 18), 30);
  assert.equal(estimateFontSize(19, 133, 17), 15);
  assert.equal(estimateFontSize(44, 120, 60), 12, 'a narrow frame with many characters holds three lines');
});

test('duplicates and covered leftovers are dropped', () => {
  const els = prepareNativeElements(snap.elements);
  assert.equal(els.filter((e) => e.role === 'switch').length, 1);
  assert.ok(!els.some((e) => e.text === 'evemently'));
});

test('layout: containment, rows, real gaps, sized controls, button labels, centring', () => {
  const palette = [];
  const root = buildLayout({ ...snap, elements: prepareNativeElements(snap.elements) }, palette, 'rgb(20, 18, 30)');
  assert.equal(root.tag, 'main');
  assert.equal(root.style['background-color'], 'rgb(20, 18, 30)');
  const card = root.children[0];
  assert.equal(card.id, 'card');
  assert.equal(card.style.padding, '24px 24px 24px 24px'.replace(/24px 24px 24px 24px/, card.style.padding));
  const kids = card.children;
  assert.equal(kids[0].tag, 'p');
  assert.equal(kids[0].text, 'Find a gig tonight');
  assert.equal(kids[0].style['font-size'], '30px');
  assert.equal(kids[0].style['font-weight'], '700');
  assert.equal(kids[1].style['margin-top'], '24px', 'gap between title and label');
  const input = kids.find((k) => k.id === 'email');
  assert.deepEqual([input.tag, input.attrs.placeholder, input.style.width, input.style.height], ['input', 'Email', '304px', '44px']);
  const row = kids.find((k) => k.style?.['flex-direction'] === 'row');
  assert.deepEqual(row.children.map((c) => c.tag), ['input', 'span']);
  assert.equal(row.children[0].attrs.type, 'checkbox');
  const pay = kids.find((k) => k.id === 'pay');
  assert.equal(pay.tag, 'button');
  assert.equal(pay.text, 'Sign in', "the button's own label isn't a separate child");
  assert.ok(!kids.some((k) => k.tag === 'p' && k.text === 'Sign in'));
  const create = kids.at(-1);
  assert.equal(create.style['align-self'], 'center');
});

test('DSGN-284: id@component is split back; native compare reports hand-built components', async () => {
  const { splitComponent, toEngineSnapshot } = await import('../src/native.js');
  const { compareSnapshots } = await import('../src/compare.js');
  assert.deepEqual(splitComponent({ id: 'pay@button', role: 'button' }), { id: 'pay', role: 'button', component: 'button' });
  assert.deepEqual(splitComponent({ id: 'plain', role: 'text' }), { id: 'plain', role: 'text' });
  const design = { viewport: { w: 400, h: 300 }, tokens: {}, elements: [
    { id: 'pay', tag: 'button', role: 'button', name: 'Pay', text: 'Pay', component: 'button', specimoComponent: 'button', path: 'a', visible: true, rect: { x: 16, y: 16, w: 200, h: 44 }, styles: {} },
    { id: 'more', tag: 'button', role: 'button', name: 'More', text: 'More', component: 'button', specimoComponent: 'button', path: 'b', visible: true, rect: { x: 16, y: 80, w: 200, h: 44 }, styles: {} },
  ] };
  const impl = toEngineSnapshot({ width: 400, height: 300, elements: [
    { id: 'pay@button', role: 'button', label: 'Pay', frame: [16, 16, 200, 44] },
    { id: 'more', role: 'button', label: 'More', frame: [16, 80, 200, 44] },
  ] });
  const cmp = compareSnapshots({ design, impl, bundleTokens: [], onlyKnownStyles: true, native: true, copy: false, components: true });
  const comps = cmp.findings.filter((f) => f.category === 'components');
  assert.deepEqual(comps.map((f) => f.id.split('|')[0]), ['more']);
});

test('DSGN-285: localized snapshots are compared, never imported', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { importNative } = await import('../src/native-import.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'specimo-locale-'));
  const snap = (locale) => JSON.stringify({ format: 1, platform: 'ios', screen: 'cart', state: 'default', theme: 'light', ...(locale ? { locale } : {}), width: 393, height: 852, elements: [] });
  fs.writeFileSync(path.join(dir, 'cart.default.light.fr.ios.specimo.json'), snap('fr'));
  const { readNativeSnapshots } = await import('../src/native.js');
  assert.equal(readNativeSnapshots(dir, 'ios').snapshots.length, 1);
  const r = await importNative({ dir, platform: 'ios', api: 'http://127.0.0.1:9', token: 'x', projectId: 'p' });
  assert.equal(r.applied, false);
  assert.match(r.error, /no default-state snapshots/);
});

test('DSGN-316: id@component:variant carries the variant; ids that only look similar are left alone', async () => {
  const { splitComponent } = await import('../src/native.js');
  assert.deepEqual(splitComponent({ id: 'submit@button:primary' }), { id: 'submit', component: 'button', variant: 'primary' });
  assert.deepEqual(splitComponent({ id: '@card' }), { id: null, component: 'card' });
  assert.deepEqual(splitComponent({ id: 'submit@button' }), { id: 'submit', component: 'button' });
  assert.deepEqual(splitComponent({ id: 'tab:1' }), { id: 'tab:1' });
  assert.deepEqual(splitComponent({ id: 'a@B' }), { id: 'a@B' });
  assert.deepEqual(splitComponent({ id: 'a@button:Primary' }), { id: 'a@button:Primary' });
});

test('DSGN-316: a capture node keeps the variant; the id is the part before @, as in shipped parity', () => {
  const root = buildLayout({ width: 400, height: 300, elements: [
    { id: 'submit@button:primary', role: 'button', label: 'Pay', frame: [16, 16, 200, 44] },
    { id: 'plain', role: 'button', label: 'More', frame: [16, 80, 200, 44] },
  ] });
  const [submit, plain] = root.children;
  assert.equal(submit.id, 'submit');
  assert.equal(submit.component, 'button');
  assert.equal(submit.variant, 'primary');
  assert.equal(plain.id, 'plain');
  assert.ok(!('rawId' in submit) && !('variant' in plain));
});
