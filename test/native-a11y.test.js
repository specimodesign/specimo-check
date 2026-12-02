// DSGN-282 (E13): accessibility checks on native snapshots.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contrastRatio, nativeA11yFindings } from '../src/native-a11y.js';

const snap = {
  platform: 'ios', width: 390, height: 800,
  elements: [
    { role: 'heading', label: 'Settings', text: 'Settings', frame: [16, 60, 200, 34] },
    { id: 'close', role: 'button', label: '', frame: [340, 60, 40, 40] },
    { role: 'button', label: 'Save', frame: [16, 700, 358, 48] },
    { role: 'link', label: 'Terms', text: 'Terms', frame: [16, 770, 40, 16] },
    { role: 'text', label: 'Pale hint', text: 'Pale hint', frame: [16, 120, 100, 19] },
    { role: 'textbox', label: 'Name', frame: [28, 160, 300, 22] },
  ],
};

test('contrast ratio follows WCAG', () => {
  assert.equal(contrastRatio('rgb(0, 0, 0)', 'rgb(255, 255, 255)'), 21);
  assert.equal(contrastRatio('rgb(118, 118, 118)', 'rgb(255, 255, 255)'), 4.54);
});

test('labels, touch targets, contrast and reading order', () => {
  const palettes = [{ bg: 'rgb(255, 255, 255)', fg: 'rgb(20, 20, 20)' }, {}, { bg: 'rgb(80, 60, 255)', fg: 'rgb(255, 255, 255)' }, {}, { bg: 'rgb(255, 255, 255)', fg: 'rgb(200, 200, 200)' }, {}];
  const f = nativeA11yFindings(snap, palettes, (e) => (e.role === 'heading' ? 28 : 15));
  const by = (p) => f.filter((x) => x.property === p);
  assert.deepEqual(by('accessibility-label').map((x) => x.element), ['button [close]']);
  assert.equal(by('accessibility-label')[0].severity, 'error');
  const targets = by('touch-target');
  assert.deepEqual(targets.map((x) => [x.element, x.severity]), [['button [close]', 'warning'], ['link “Terms”', 'error']]);
  assert.ok(!targets.some((x) => /Name/.test(x.element)), 'text fields report their inner area; not a target finding');
  assert.deepEqual(by('contrast').map((x) => x.element), ['text “Pale hint”']);
  assert.match(by('contrast')[0].actual, /^1\.\d+:1/);
  assert.equal(by('reading-order').length, 2, 'two elements break the visual order');
  assert.ok(by('reading-order').every((x) => /out of reading order/.test(x.message)));
});

test('Android uses 48 dp', () => {
  const f = nativeA11yFindings({ platform: 'android', width: 400, height: 800, elements: [{ role: 'button', label: 'OK', frame: [0, 0, 46, 46] }] });
  assert.equal(f[0].expected, '≥ 48×48 dp');
});

test('a screen read in visual order has no reading-order findings', () => {
  const f = nativeA11yFindings({ platform: 'ios', width: 390, height: 800, elements: [
    { role: 'text', text: 'A', label: 'A', frame: [16, 10, 50, 20] },
    { role: 'button', label: 'Left', frame: [16, 50, 100, 44] },
    { role: 'button', label: 'Right', frame: [200, 52, 100, 44] },
    { role: 'text', text: 'B', label: 'B', frame: [16, 120, 50, 20] },
  ] });
  assert.equal(f.filter((x) => x.property === 'reading-order').length, 0);
});
