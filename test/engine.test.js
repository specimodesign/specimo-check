// DSGN-181 · Comparison engine: element matching, style findings with tokens, missing/hidden elements, colour spaces,
// and the pixel layer — on real pages rendered in Chromium.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { collectInPage, compareSnapshots, matchElements, deltaE, pixelCompare, fullPageShot, worstSeverity } from '../src/index.js';

let browser, ctx;
before(async () => {
  browser = await chromium.launch();
  ctx = await browser.newContext({ viewport: { width: 600, height: 400 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
});
after(async () => browser?.close());

const TOKENS = [
  { name: 'color.brand', type: 'color', cssVar: '--color-brand' },
  { name: 'color.ink', type: 'color', cssVar: '--color-ink' },
  { name: 'space.4', type: 'spacing', cssVar: '--space-4' },
  { name: 'space.3', type: 'spacing', cssVar: '--space-3' },
  { name: 'radius.md', type: 'radius', cssVar: '--radius-md' },
];
const ROOT = ':root{--color-brand:oklch(0.55 0.2 275);--color-ink:#1a1a1a;--space-4:16px;--space-3:12px;--radius-md:8px}';
const DESIGN = `<style>${ROOT}body{margin:0;font:16px/24px Arial;color:var(--color-ink)}main{padding:var(--space-4)}
.pay{padding:var(--space-4);border-radius:var(--radius-md);background:var(--color-brand);color:#fff;border:0;font-weight:600}</style>
<main><h1 data-specimo-id="title">Checkout</h1><p>Total 42 €</p><button class="pay" data-specimo-id="pay">Pay now</button><a href="/help">Help</a></main>`;

async function snap(html) {
  const page = await ctx.newPage();
  await page.setContent(html);
  const s = await page.evaluate(collectInPage, { tokenVars: TOKENS.map((t) => t.cssVar) });
  const png = await fullPageShot(page, 600);
  await page.close();
  return { s, png };
}

test('collect: ids, roles, names, boxes, normalised colours and resolved tokens', async () => {
  const { s } = await snap(DESIGN);
  const pay = s.elements.find((e) => e.id === 'pay');
  assert.equal(pay.role, 'button');
  assert.equal(pay.name, 'Pay now');
  assert.equal(pay.styles['padding-top'], '16px');
  assert.match(pay.styles['background-color'], /^rgb\(\d+, \d+, \d+\)$/, 'oklch normalised to rgb');
  assert.equal(s.elements.find((e) => e.role === 'link').name, 'Help');
  assert.equal(s.tokens['--space-4'].px, 16);
  assert.equal(s.tokens['--color-brand'].px, null);
  assert.equal(s.tokens['--color-brand'].color, pay.styles['background-color']);
  assert.equal(s.tokens['--color-ink'].color, 'rgb(26, 26, 26)');
});

test('identical pages: everything matched by id or role/name, no findings, pixel ratio 0', async () => {
  const a = await snap(DESIGN), b = await snap(DESIGN);
  const r = compareSnapshots({ design: a.s, impl: b.s, bundleTokens: TOKENS });
  assert.deepEqual(r.findings, []);
  assert.equal(r.coverage.missing, 0);
  assert.equal(r.coverage.byId, 2);
  const px = await pixelCompare(ctx, a.png, b.png);
  assert.equal(px.mismatchRatio, 0);
  assert.deepEqual(px.regions, []);
});

test('changed padding and radius are named with the design token', async () => {
  const a = await snap(DESIGN);
  const b = await snap(DESIGN.replace('.pay{padding:var(--space-4);border-radius:var(--radius-md)', '.pay{padding:12px;border-radius:4px'));
  const r = compareSnapshots({ design: a.s, impl: b.s, bundleTokens: TOKENS });
  const pad = r.findings.find((f) => f.property === 'padding');
  assert.ok(pad, JSON.stringify(r.findings, null, 1));
  assert.equal(pad.expected, '16px');
  assert.equal(pad.actual, '12px');
  assert.equal(pad.token, 'space.4');
  assert.match(pad.element, /button “Pay now” \[pay\]/);
  assert.match(pad.message, /padding 12px, design 16px = space\.4/);
  assert.equal(r.findings.find((f) => f.property === 'border-radius').token, 'radius.md');
  assert.ok(r.findings.some((f) => f.property === 'width' || f.property === 'height'), 'size changed too');
  assert.equal(worstSeverity(r.findings), 'warning');
});

test('a hardcoded colour off the token is a colour finding; the same colour written differently is not', async () => {
  const a = await snap(DESIGN);
  const same = await snap(DESIGN.replace('background:var(--color-brand)', `background:${a.s.elements.find((e) => e.id === 'pay').styles['background-color']}`));
  assert.deepEqual(compareSnapshots({ design: a.s, impl: same.s, bundleTokens: TOKENS }).findings, []);
  const off = await snap(DESIGN.replace('background:var(--color-brand)', 'background:#e11d48'));
  const f = compareSnapshots({ design: a.s, impl: off.s, bundleTokens: TOKENS }).findings.find((x) => x.property === 'background-color');
  assert.ok(f);
  assert.equal(f.token, 'color.brand');
});

test('missing primary button is an error; hidden is an error; matched without id is an info coverage hint', async () => {
  const a = await snap(DESIGN);
  const gone = await snap(DESIGN.replace(/<button[^]*?<\/button>/, ''));
  let r = compareSnapshots({ design: a.s, impl: gone.s, bundleTokens: TOKENS });
  const miss = r.findings.find((f) => f.property === 'presence' && /\[pay\]/.test(f.element));
  assert.equal(r.findings.filter((f) => f.property === 'presence').length, 1, JSON.stringify(r.findings));
  assert.equal(miss.severity, 'error');
  assert.match(miss.message, /button “Pay now” \[pay\] is in the design but not in the implementation/);
  assert.equal(worstSeverity(r.findings), 'error');
  const hidden = await snap(DESIGN.replace('class="pay"', 'class="pay" style="display:none"'));
  r = compareSnapshots({ design: a.s, impl: hidden.s, bundleTokens: TOKENS });
  assert.equal(r.findings.find((f) => f.property === 'visibility').severity, 'error');
  const noId = await snap(DESIGN.replace(' data-specimo-id="pay"', ''));
  r = compareSnapshots({ design: a.s, impl: noId.s, bundleTokens: TOKENS });
  assert.deepEqual(r.findings.map((f) => [f.property, f.severity]), [['specimo-id', 'info']]);
});

test('font family, weight and size differences on text', async () => {
  const a = await snap(DESIGN);
  const b = await snap(DESIGN.replace('font:16px/24px Arial', 'font:15px/24px Georgia').replace('font-weight:600', 'font-weight:400'));
  const props = new Set(compareSnapshots({ design: a.s, impl: b.s, bundleTokens: TOKENS }).findings.map((f) => f.property));
  for (const p of ['font-family', 'font-size', 'font-weight']) assert.ok(props.has(p), p);
});

test('matching: role+name pairs duplicates in document order; extra implementation ids are reported', () => {
  const el = (o) => ({ id: null, tag: 'button', role: 'button', name: 'Save', text: 'Save', component: null, path: 'main>button', visible: true, rect: { x: 0, y: 0, w: 10, h: 10 }, styles: {}, ...o });
  const d = [el({ path: 'a' }), el({ path: 'b' })];
  const i = [el({ path: 'x' }), el({ path: 'y' }), el({ id: 'promo', name: 'Promo', text: 'Promo' })];
  const m = matchElements(d, i);
  assert.deepEqual(m.pairs.map((p) => [p.design.path, p.impl.path, p.how]), [['a', 'x', 'role-name'], ['b', 'y', 'role-name']]);
  assert.deepEqual(m.extraIds, ['promo']);
});

test('deltaE: identical 0, near-identical below the tolerance, different colours far apart', () => {
  assert.equal(deltaE('rgb(10, 20, 30)', 'rgb(10, 20, 30)'), 0);
  assert.ok(deltaE('rgb(10, 20, 30)', 'rgb(11, 20, 30)') < 1);
  assert.ok(deltaE('rgb(91, 76, 255)', 'rgb(225, 29, 72)') > 20);
  assert.equal(deltaE('transparent', 'rgba(0, 0, 0, 0)'), 0);
});

test('pixel layer: a changed page has regions; different heights are padded and reported, not thrown', async () => {
  const a = await snap(DESIGN);
  const b = await snap(DESIGN.replace('Checkout', 'Basket and more'));
  const r = await pixelCompare(ctx, a.png, b.png);
  assert.ok(r.mismatchRatio > 0);
  assert.ok(r.regions.length > 0);
  assert.equal(r.diff.subarray(0, 4).toString('hex'), '89504e47');
  const tall = await snap(DESIGN.replace('</main>', '<div style="height:900px"></div></main>'));
  const t = await pixelCompare(ctx, a.png, tall.png);
  assert.ok(t.sizes);
  assert.ok(t.height > a.png.length / 1e9);
});

test('DSGN-288: native, a changed label without an id pairs by position and is a copy finding', () => {
  let n = 0;
  const el = (text, y, role = null) => ({ id: null, tag: role === 'button' ? 'button' : 'span', role, name: text, text: role ? '' : text, component: null, path: `native/${n++}`, visible: true, rect: { x: 20, y, w: 200, h: 20 }, styles: {} });
  const design = { elements: [el('Keep me signed in', 400), el('Sign in', 450, 'button')] };
  const impl = { elements: [el('Nie wylogowywuj', 402), el('Sign in', 452, 'button')] };
  const r = compareSnapshots({ design, impl, native: true, copy: 'static', onlyKnownStyles: true });
  assert.ok(!r.findings.some((f) => f.property === 'presence'), 'not reported missing');
  const copy = r.findings.filter((f) => f.category === 'copy');
  assert.equal(copy.length, 1);
  assert.equal(copy[0].expected, 'Keep me signed in');
  assert.equal(copy[0].actual, 'Nie wylogowywuj');
  // far away or a different kind of element: still missing
  const far = compareSnapshots({ design, impl: { elements: [el('Nie wylogowywuj', 700), el('Sign in', 452, 'button')] }, native: true, copy: 'static', onlyKnownStyles: true });
  assert.ok(far.findings.some((f) => f.property === 'presence'));
});

test('an app that wraps the screen (a root element, a layout) still pairs unnamed elements such as lists', async () => {
  const body = '<main><section><ul style="list-style:none;padding:0"><li><span>Up to 3 events</span></li><li><span>50 guests</span></li></ul></section><section><ul><li><b>Team</b> seats</li></ul></section></main>';
  const a = await snap(`<style>body{margin:0;font:16px/24px Arial}</style>${body}`);
  const b = await snap(`<style>body{margin:0;font:16px/24px Arial}</style><div id="root"><div data-screen="plans">${body}</div></div>`);
  const r = compareSnapshots({ design: a.s, impl: b.s, bundleTokens: TOKENS });
  assert.deepEqual(r.findings.filter((f) => f.property === 'presence').map((f) => f.element), []);
  // A list that really is gone is still reported.
  const gone = await snap(`<style>body{margin:0;font:16px/24px Arial}</style><div id="root"><main><section><ul style="list-style:none;padding:0"><li><span>Up to 3 events</span></li><li><span>50 guests</span></li></ul></section><section></section></main></div>`);
  const g = compareSnapshots({ design: a.s, impl: gone.s, bundleTokens: TOKENS });
  assert.ok(g.findings.some((f) => f.property === 'presence' && f.element.startsWith('list')), JSON.stringify(g.findings.map((f) => f.message)));
});

test('native: only the first screenful of a longer design is compared, and the rest is counted', async () => {
  const { firstScreenful } = await import('../src/native.js');
  const el = (id, y, h = 20) => ({ id, tag: 'p', role: null, name: '', text: id, path: 'main>p', visible: true, rect: { x: 0, y, w: 100, h }, styles: {} });
  const design = { elements: [el('top', 10), el('edge', 790, 40), el('below', 900), el('far', 2400)], tokens: {}, page: { width: 411, height: 2600 } };
  const r = firstScreenful(design, 838);
  assert.deepEqual(r.snap.elements.map((e) => e.id), ['top', 'edge'], 'an element that starts on the screen stays');
  assert.equal(r.below, 2);
  assert.equal(firstScreenful({ ...design, elements: design.elements.slice(0, 2) }, 838).below, 0);
});

test('component capture: the root keeps what the component is, not where it stood on the page', async () => {
  const { captureInPage } = await import('../src/capture.js');
  const page = await ctx.newPage();
  await page.setContent(`<style>body{margin:0;font:16px/24px Arial}.box{width:349px;position:relative;padding:8px}
    button{border:0;background:#f25f5c;color:#fff;border-radius:999px;padding:8px 16px}
    .full{width:100%;height:40px}.fixed{width:120px}.eye{position:absolute;top:24px;right:6px;margin-left:12px}</style>
    <div class="box"><button class="full">Sign in</button><button class="auto">Filters</button><button class="fixed">Pay</button><button class="eye" aria-label="Show">o</button></div>`);
  const r = await page.evaluate(captureInPage, { components: { button: 'button' } });
  await page.close();
  const [full, auto, fixed, eye] = r.components.map((c) => c.node.style);
  assert.equal(full.width, '100%', 'a button told to fill its container fills any container');
  assert.equal(full.height, '40px', 'a height the app set is kept');
  assert.equal(auto.width, undefined, 'a button sized by its label has no width');
  assert.equal(auto.height, undefined, 'and no height');
  assert.equal(fixed.width, '120px');
  for (const p of ['position', 'top', 'right', 'bottom', 'left', 'margin-left']) assert.equal(eye[p], undefined, `${p} is where it stood, not what it is`);
  assert.equal(eye.width, undefined);
});
