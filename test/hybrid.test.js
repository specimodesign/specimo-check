// DSGN-480 / DSGN-481 · Hybrid shipped parity: a route is only compared when it shows the right screen, and snapshots
// taken by the team's own Playwright tests are compared like routes. Real pages, a fake Specimo, the runner in-process.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { runCheck } from '../src/run.js';
import { specimoSnapshot } from '../src/playwright.js';

const STYLE = '<style>:root{--space-4:16px;--brand:#5b4cff}body{margin:0;font:16px/24px Arial}main{padding:24px}.pay{padding:var(--space-4);background:var(--brand);color:#fff;border:0;border-radius:8px}</style>';
const body = (attr = '') => `<main${attr}><h1 data-specimo-id="title">Checkout</h1><button class="pay" data-specimo-id="pay">Pay now</button></main>`;
const doc = (inner) => `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Checkout</title>${STYLE}${inner}</html>`;
const DESIGN = doc(body());
const MARKED = doc(body(' data-specimo-screen="checkout"'));
const OFF = MARKED.replace('.pay{padding:var(--space-4)', '.pay{padding:12px');

let srv, base, browser, pages, screens, posted, waivers, hits;
const screen = (over = {}) => ({ key: 'checkout', name: 'Checkout', route: '/checkout', version: 3, latestApproved: 3, states: ['default', 'empty'], reference: { url: `${base}/render/checkout` }, ...over });
before(async () => {
  srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const html = (s) => res.writeHead(200, { 'content-type': 'text/html' }).end(s);
    const json = (b) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(b));
    if (u.pathname.startsWith('/render/')) return html(DESIGN);
    if (u.pathname.endsWith('/parity/bundle')) return json({ version: 'approved', modes: [], tokens: [{ name: 'space.4', type: 'spacing', cssVar: '--space-4', value: '16px' }, { name: 'color.brand', type: 'color', cssVar: '--brand', value: '#5b4cff' }], screens, data: {}, missing: [], waivers, policy: { minimum: {} }, locales: [{ locale: 'de' }] });
    if (u.pathname.endsWith('/parity/runs')) {
      let b = '';
      for await (const c of req) b += c;
      posted.push(JSON.parse(b));
      return json({ id: 'run1', results: posted.at(-1).results.map((_, i) => ({ id: `r${i}` })) });
    }
    if (u.pathname.includes('/images/')) { req.resume(); return json({}); }
    hits.push(u.pathname);
    const p = pages[u.pathname];
    if (!p) return res.writeHead(404).end('nope');
    if (p.redirect) return res.writeHead(302, { location: p.redirect }).end();
    if (p.csp) return res.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': p.csp }).end(p.html);
    return html(p);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); srv?.close(); });

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'specimo-hybrid-'));
async function check(over = {}) {
  posted = [];
  hits = [];
  // One browser for the whole file: the runner's own launch and close are not what these tests are about.
  const shared = { launch: async () => ({ newContext: (o) => browser.newContext(o), close: async () => undefined }) };
  return runCheck({ api: base, token: 't', project: 'p1', baseURL: base, chromium: shared, log: () => undefined, env: { GITHUB_SHA: 'abc' }, readyTimeoutMs: 3000, ...over });
}
const reset = () => { screens = [screen()]; waivers = []; pages = { '/checkout': MARKED }; };
const messages = (r, category) => r.results.filter((x) => x.category === category).flatMap((x) => x.findings.map((f) => ({ ...f, severity: f.severity, screen: x.screen })));

test('marker: the right screen is compared, without a note', async () => {
  reset();
  const r = await check();
  assert.equal(r.exitCode, 0);
  assert.equal(r.results.find((x) => x.category === 'visual').severity, 'info');
  assert.ok(!messages(r, 'coverage').some((f) => f.property === 'screen'));
});

test('marker: another screen at the route is "could not run", never a list of false differences', async () => {
  reset();
  pages['/checkout'] = doc('<main data-specimo-screen="cart"><h1>Cart</h1></main>');
  const r = await check();
  assert.equal(r.exitCode, 2);
  assert.match(messages(r, 'infra')[0].message, /\/checkout shows screen "cart", not "checkout"/);
  assert.ok(!r.results.some((x) => ['visual', 'a11y', 'tokens', 'components'].includes(x.category)));
});

test('marker: a dialog next to its page matches; a hidden marker does not count', async () => {
  reset();
  pages['/checkout'] = doc(`<div data-specimo-screen="shop">${body(' data-specimo-screen="checkout"')}</div>`);
  assert.equal((await check()).exitCode, 0);
  pages['/checkout'] = doc('<main data-specimo-screen="cart"><h1>Cart</h1></main><div style="display:none"><div data-specimo-screen="checkout">x</div></div>');
  assert.equal((await check()).exitCode, 2);
});

test('marker: a page without one (also a soft 404) is compared with a note', async () => {
  reset();
  pages['/checkout'] = doc('<main><h1>Page not found</h1></main>');
  const r = await check();
  const note = messages(r, 'coverage').find((f) => f.property === 'screen');
  assert.equal(note.severity, 'info');
  assert.match(note.message, /data-specimo-screen="checkout"/);
  assert.ok(r.results.some((x) => x.category === 'visual' && x.findings.length));
});

test('marker: a redirect without a marker is a warning; a trailing slash or locale prefix is not a redirect', async () => {
  reset();
  pages = { '/checkout': { redirect: '/login' }, '/login': DESIGN };
  let f = messages(await check(), 'coverage').find((x) => x.property === 'screen');
  assert.equal(f.severity, 'warning');
  assert.match(f.message, /\/checkout.*\/login/);
  for (const to of ['/checkout/', '/de/checkout']) {
    pages = { '/checkout': { redirect: to }, [to]: DESIGN };
    f = messages(await check(), 'coverage').find((x) => x.property === 'screen');
    assert.equal(f.severity, 'info', to);
  }
});

// ---- DSGN-481: snapshots -------------------------------------------------------------------------------------------

async function snapshot(url, options, context = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...context });
  const page = await ctx.newPage();
  try {
    await page.goto(`${base}${url}`);
    const before = await page.content();
    const out = await specimoSnapshot(page, { screen: 'checkout', ...options });
    assert.equal(await page.content(), before, 'the test continues on the page as it was');
    assert.equal(await page.evaluate(() => typeof window.axe), 'undefined');
    return out;
  } finally {
    await ctx.close();
  }
}
const edit = (file, change) => { const s = JSON.parse(fs.readFileSync(file, 'utf8')); fs.writeFileSync(file, JSON.stringify({ ...s, ...change })); };
const without = (r) => r.results.filter((x) => x.scenario).map(({ screen: k, scenario, category, severity, findings, mismatchRatio }) => ({ k, scenario, category, severity, findings, mismatchRatio })).sort((a, b) => a.category.localeCompare(b.category));

test('snapshot: the same page gives the same findings as its route, without opening the app', async () => {
  reset();
  pages['/checkout'] = OFF;
  const dir = tmp();
  await snapshot('/checkout', { dir });
  const route = await check();
  const snap = await check({ baseURL: undefined, snapshots: dir });
  assert.deepEqual(hits, [], 'the app was not opened');
  assert.ok(route.results.some((x) => x.category === 'visual' && x.findings.some((f) => f.property === 'padding')), 'there is something to find');
  assert.deepEqual(without(snap), without(route));
});

test('snapshot: a difference accepted on the route stays accepted', async () => {
  reset();
  pages['/checkout'] = OFF;
  waivers = [{ screen: 'checkout', fingerprint: 'v3|default||light|desktop|visual|*' }];
  const dir = tmp();
  await snapshot('/checkout', { dir });
  const visual = (await check({ baseURL: undefined, snapshots: dir })).results.find((x) => x.category === 'visual');
  assert.ok(visual.findings.length && visual.findings.every((f) => f.accepted));
});

test('snapshot and routes in one run: the snapshot wins for its scenario, routes cover the rest', async () => {
  reset();
  screens = [screen(), screen({ key: 'help', route: '/help' }), screen({ key: 'login-only', route: null })];
  pages = { '/checkout': OFF, '/help': doc(body(' data-specimo-screen="help"')), '/x': DESIGN };
  const dir = tmp();
  await snapshot('/checkout', { dir });
  await snapshot('/x', { screen: 'login-only', dir }, { viewport: { width: 1280, height: 720 } });
  pages['/checkout'] = MARKED;
  const r = await check({ snapshots: dir });
  assert.deepEqual(hits.filter((h) => h !== '/favicon.ico'), ['/help']);
  assert.ok(r.results.find((x) => x.screen === 'checkout' && x.category === 'visual').findings.length, 'what the snapshot shows, not the route');
  assert.equal(r.results.find((x) => x.screen === 'login-only' && x.category === 'visual').scenario.viewport, 'web-1280x720');
  assert.ok(!r.results.some((x) => x.findings.some((f) => /no route/.test(f.message))));
});

test('snapshot: source "snapshot" never opens the route, and a missing snapshot is a warning', async () => {
  reset();
  const dir = tmp();
  pages['/x'] = DESIGN;
  screens = [screen(), screen({ key: 'other', route: '/other' })];
  await snapshot('/x', { screen: 'other', dir });
  const r = await check({ snapshots: dir, screenConfig: { checkout: { source: 'snapshot' }, other: { source: 'snapshot' } } });
  assert.deepEqual(hits, []);
  const f = messages(r, 'coverage').find((x) => x.screen === 'checkout' && x.property === 'snapshot');
  assert.equal(f.severity, 'warning');
  assert.match(f.message, /no test wrote one/);
});

test('snapshot: unknown screens and states, damaged files, duplicates and an empty folder are reported', async () => {
  reset();
  const dir = tmp();
  await snapshot('/checkout', { dir, state: 'sold-out' });
  pages['/x'] = DESIGN;
  await snapshot('/x', { dir, screen: 'nope' });
  let r = await check({ baseURL: undefined, snapshots: dir });
  assert.ok(messages(r, 'coverage').some((f) => f.severity === 'warning' && /state "sold-out"/.test(f.message)));
  assert.ok(messages(r, 'coverage').some((f) => f.screen === 'nope' && /no approved design/.test(f.message)));
  const { file } = await snapshot('/checkout', { dir });
  fs.copyFileSync(file, path.join(dir, 'copy.specimo.json'));
  fs.writeFileSync(path.join(dir, 'broken.specimo.json'), '{"platform":"web"');
  r = await check({ baseURL: undefined, snapshots: dir });
  assert.equal(r.exitCode, 2);
  assert.ok(messages(r, 'infra').some((f) => /keep one/.test(f.message)));
  assert.ok(messages(r, 'infra').some((f) => /broken\.specimo\.json/.test(f.message)));
  assert.equal((await check({ snapshots: tmp() })).exitCode, 2, 'no snapshots although a folder was given');
  assert.equal((await check({ snapshots: path.join(dir, 'missing') })).exitCode, 2);
});

test('snapshot: a file can only point at an image next to it', async () => {
  reset();
  const dir = tmp();
  const { file } = await snapshot('/checkout', { dir });
  edit(file, { image: '../../etc/passwd' });
  assert.match(messages(await check({ baseURL: undefined, snapshots: dir }), 'infra')[0].message, /next to the snapshot/);
});

test('snapshot: of several browsers Chromium is compared; another engine alone never fails on pixels', async () => {
  reset();
  pages['/checkout'] = OFF;
  const dir = tmp();
  const { file } = await snapshot('/checkout', { dir });
  const webkit = path.join(dir, 'webkit.specimo.json');
  fs.copyFileSync(file, webkit);
  edit(webkit, { browser: { name: 'webkit' } });
  const strict = { baseURL: undefined, snapshots: dir, checks: { parity: { maxDiffRatio: 0 } } };
  let r = await check(strict);
  assert.equal(r.results.filter((x) => x.category === 'visual').length, 1);
  assert.ok(messages(r, 'visual').some((f) => f.property === 'pixels'));
  assert.ok(messages(r, 'coverage').some((f) => f.severity === 'info' && /webkit/.test(f.message)));
  fs.rmSync(file);
  r = await check(strict);
  assert.ok(!messages(r, 'visual').some((f) => f.property === 'pixels'));
  assert.ok(messages(r, 'visual').some((f) => f.property === 'padding'), 'element findings stay');
});

test('snapshot: a phone at device scale 3, and a dark page, match their design', async () => {
  reset();
  const dir = tmp();
  await snapshot('/checkout', { dir }, { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, colorScheme: 'dark' });
  const r = await check({ baseURL: undefined, snapshots: dir });
  const v = r.results.find((x) => x.category === 'visual');
  assert.deepEqual([v.scenario.viewport, v.scenario.theme, v.severity, v.mismatchRatio], ['mobile', 'dark', 'info', 0], JSON.stringify(v.findings));
});

test('helper: refuses a page that shows another screen, and needs a screen key', async () => {
  reset();
  await assert.rejects(snapshot('/checkout', { screen: 'cart', dir: tmp() }), /shows screen "checkout", not "cart"/);
  await assert.rejects(snapshot('/checkout', { screen: '', dir: tmp() }), /"screen"/);
});

test('helper: a faked clock and a request that never answers do not hang it', async () => {
  reset();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.clock.install();
  await page.route('**/api/never', () => undefined);
  await page.goto(`${base}/checkout`);
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.evaluate(() => { fetch('/api/never').catch(() => undefined); });
  const t0 = Date.now();
  await specimoSnapshot(page, { screen: 'checkout', dir: tmp() });
  assert.ok(Date.now() - t0 < 15_000, 'well within Playwright\'s 30 s test timeout');
  await ctx.close();
});

test('a Content-Security-Policy that blocks the accessibility check is reported, by route and by snapshot', async () => {
  reset();
  pages['/checkout'] = { html: MARKED, csp: "script-src 'none'; style-src 'unsafe-inline'" };
  const dir = tmp();
  await snapshot('/checkout', { dir });
  for (const over of [{}, { baseURL: undefined, snapshots: dir }]) assert.ok(messages(await check(over), 'coverage').some((f) => f.property === 'accessibility' && f.severity === 'warning'));
});
