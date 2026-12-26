// DSGN-182 · `specimo-check` end to end against a fake Specimo API and a local app: exit codes, warn-by-default policy,
// infra errors never pass, uploads (run + images only for what needs attention), report files and the job summary.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { renderMarkdown } from '../src/report.js';
import { applyPolicy, exitCodeFor, gitContext } from '../src/run.js';

const BIN = fileURLToPath(new URL('../bin/specimo-check.js', import.meta.url));
const DESIGN = `<!doctype html><html lang="en"><title>Checkout</title><style>:root{--space-4:16px;--brand:#5b4cff}body{margin:0;font:16px/24px Arial}main{padding:24px}
.pay{padding:var(--space-4);background:var(--brand);color:#fff;border:0;border-radius:8px}</style>
<main data-specimo-screen="checkout"><h1 data-specimo-id="title">Checkout</h1><button class="pay" data-specimo-id="pay">Pay now</button></main>`;

const CART_CSS = '<style>body{margin:0;font:16px/24px Arial}main{padding:24px}li{padding:8px}p{color:#555}</style>';
const cartPage = (state, data) => `<!doctype html><html lang="en"><title>Cart</title>${CART_CSS}<main><h1 data-specimo-id="title">Cart</h1>${state === 'empty' ? '<p>Your cart is empty.</p>' : state === 'loading' ? '<p>Loading…</p>' : data === 'many' ? '<ul><li>A</li><li>B</li><li>C</li><li>D</li></ul>' : '<ul><li>Apple</li><li>Pear</li></ul>'}</main>`;
// The "real app": renders from /api/cart, which only the adapter's mocks can answer.
const CART_APP = `<!doctype html><html lang="en"><title>Cart</title>${CART_CSS}<main data-specimo-screen="cart"><h1 data-specimo-id="title">Cart</h1><p id="s">Loading…</p></main><script>
fetch('/api/cart').then(r => r.json()).then(d => { const m = document.querySelector('main'); document.getElementById('s').remove();
  if (!d.items) { m.insertAdjacentHTML('beforeend', '<p>Could not load.</p>'); return; }
  m.insertAdjacentHTML('beforeend', d.items.length ? '<ul>' + d.items.map(i => '<li>' + i.name + '</li>').join('') + '</ul>' : '<p>Your cart is empty.</p>'); });
</script>`;
const A11Y_DESIGN = `<!doctype html><html lang="en"><title>x</title><style>body{margin:0;font:16px Arial}</style><main><h1 data-specimo-id="title">Checkout</h1><img data-specimo-id="logo" alt="Acme" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="40" height="40"><button data-specimo-id="close" aria-label="Close">×</button></main></html>`;
const A11Y_APP = A11Y_DESIGN.replace(' alt="Acme"', '').replace(' aria-label="Close">×', '>');
let apiSrv, appSrv, refSrv, apiUrl, appUrl, refUrl, posted, uploads, appHtml;
const listen = (handler) => new Promise((resolve) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => resolve(s)); });
const urlOf = (s) => `http://127.0.0.1:${s.address().port}`;

before(async () => {
  refSrv = await listen((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/render/cart') return res.writeHead(200, { 'content-type': 'text/html' }).end(cartPage(u.searchParams.get('state'), u.searchParams.get('data')));
    res.writeHead(200, { 'content-type': 'text/html' }).end(globalThis.__designFor ? globalThis.__designFor(u.searchParams.get('locale')) : globalThis.__a11y ? A11Y_DESIGN : globalThis.__design ?? DESIGN);
  });
  appSrv = await listen((req, res) => {
    if (globalThis.__appFor && (req.url.startsWith('/checkout') || /^\/[a-z]{2}\/checkout/.test(req.url))) return res.writeHead(200, { 'content-type': 'text/html' }).end(globalThis.__appFor(req));
    if (req.url.startsWith('/checkout')) return res.writeHead(200, { 'content-type': 'text/html' }).end(appHtml);
    if (req.url.startsWith('/cart')) return res.writeHead(200, { 'content-type': 'text/html' }).end(CART_APP);
    if (req.url.startsWith('/api/cart')) return res.writeHead(500, { 'content-type': 'application/json' }).end('{"message":"real backend is not available in CI"}');
    res.writeHead(404).end('nope');
  });
  apiSrv = await listen(async (req, res) => {
    const json = (code, body) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (req.headers.authorization !== 'Bearer adp_test') return json(401, { message: 'bad token' });
    let body = '';
    for await (const c of req) body += c;
    if (req.url === '/api/v1/whoami') return json(200, { projectId: 'p1', projectName: 'Shop', scope: 'read_write', appUrl: 'https://specimo.test', features: { storeRuns: !globalThis.__free } });
    if (req.url.startsWith('/api/v1/projects/p1/parity/bundle')) {
      globalThis.__bundleHits = (globalThis.__bundleHits ?? 0) + 1;
      return json(200, {
        expiresAt: new Date(Date.now() + 6 * 3600_000).toISOString(),
        version: 'approved', modes: globalThis.__modes ?? [], tokens: [{ name: 'space.4', type: 'spacing', cssVar: '--space-4', value: '16px' }, { name: 'color.brand', type: 'color', cssVar: '--brand', value: '#5b4cff' }, { name: 'color.action', type: 'color', cssVar: '--action', value: 'var(--brand)' }],
        screens: [{ key: 'checkout', name: 'Checkout', route: '/checkout', version: 3, latestApproved: globalThis.__latest ?? 3, states: globalThis.__states ?? ['default'], reference: { url: `${refUrl}/render/x` } }, { key: 'settings', name: 'Settings', route: null, version: 1, states: ['default'], reference: { url: `${refUrl}/render/y` } },
          ...(globalThis.__cart ? [{ key: 'cart', name: 'Cart', route: '/cart', version: 2, states: ['default', 'empty', 'loading'], dataSets: [{ key: 'items', variants: ['typical', 'empty', 'many'] }], fixtures: { default: 'typical', empty: 'empty', loading: 'typical' }, reference: { url: `${refUrl}/render/cart` } }] : [])],
        data: { items: { typical: [{ name: 'Apple' }, { name: 'Pear' }], empty: [], many: [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }] } },
        missing: [{ key: 'profile', reason: 'no_approved_version' }],
        waivers: globalThis.__waivers ?? [],
        policy: { minimum: globalThis.__minimum ?? {} },
        locales: globalThis.__locales ?? [],
      });
    }
    if (req.method === 'POST' && req.url === '/api/v1/projects/p1/parity/runs') {
      posted.push(JSON.parse(body));
      const r = posted.at(-1);
      return json(201, { id: `run${posted.length}`, status: 'x', results: r.results.map((_, i) => ({ id: `res${i}` })) });
    }
    if (req.method === 'PUT' && /\/parity\/results\/res\d+\/images\/(expected|actual|diff)$/.test(req.url)) {
      uploads.push(req.url.split('/').slice(-3).join('/'));
      return json(200, { ok: true });
    }
    json(404, { message: 'not found' });
  });
  [apiUrl, appUrl, refUrl] = [urlOf(apiSrv), urlOf(appSrv), urlOf(refSrv)];
});
after(() => [apiSrv, appSrv, refSrv].forEach((s) => s?.close()));

function run(args, { config = {}, env = {}, files = {}, setup } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'specimo-check-'));
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c); }
  fs.writeFileSync(path.join(dir, '.specimo.json'), JSON.stringify({ api: apiUrl, project: 'Shop', ...config }));
  setup?.(dir);
  const summary = path.join(dir, 'summary.md');
  posted = [];
  uploads = [];
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [BIN, ...args], { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(), process.platform === 'darwin' ? 'Library/Caches/ms-playwright' : '.cache/ms-playwright'), SPECIMO_TOKEN: 'adp_test', GITHUB_STEP_SUMMARY: summary, GITHUB_REPOSITORY: 'acme/web', GITHUB_REF: 'refs/pull/9/merge', GITHUB_SHA: 'abc1234def', ...env } });
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => resolve({ code, out, err, dir, summary: fs.existsSync(summary) ? fs.readFileSync(summary, 'utf8') : '' }));
  });
}

test('the app matches the design: exit 0, passed, no images uploaded, summary written', async () => {
  appHtml = DESIGN;
  const r = await run(['--base-url', appUrl]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(posted.length, 1);
  const run1 = posted[0];
  assert.equal(run1.repo, 'acme/web');
  assert.equal(run1.prNumber, 9);
  assert.equal(run1.commitSha, 'abc1234def');
  const visual = run1.results.find((x) => x.category === 'visual');
  assert.equal(visual.screen, 'checkout');
  assert.equal(visual.version, 3);
  assert.equal(visual.severity, 'info');
  assert.equal(visual.mismatchRatio, 0);
  assert.deepEqual(visual.findings, []);
  assert.ok(run1.results.some((x) => x.screen === 'settings' && x.category === 'coverage' && x.severity === 'info' && /no route/.test(x.findings[0].message)), 'unrouted screens are reported, not silently skipped');
  assert.ok(!run1.results.some((x) => x.screen === 'profile'), 'drafts are not checked yet');
  assert.deepEqual(uploads, []);
  assert.match(r.summary, /## Specimo shipped parity: Passed/);
  assert.match(r.summary, /\| \[checkout\]\(https:\/\/specimo\.test\/projects\/p1\/screens\/checkout\?mode=shipped\) \| matches the design \|/);
  assert.ok(fs.existsSync(path.join(r.dir, 'specimo-report', 'report.json')));
});

test('a missing button is a warning by default (exit 0) and blocking when the policy says error (exit 1); images uploaded', async () => {
  appHtml = DESIGN.replace(/<button[^]*?<\/button>/, '');
  let r = await run(['--base-url', appUrl, '--screen', 'checkout']);
  assert.equal(r.code, 0, r.out + r.err);
  let visual = posted[0].results.find((x) => x.category === 'visual');
  assert.equal(visual.severity, 'warning');
  assert.ok(visual.findings.some((f) => f.property === 'presence' && /\[pay\]/.test(f.element) && f.severity === 'warning'));
  const vi = posted[0].results.findIndex((x) => x.category === 'visual');
  assert.deepEqual(uploads.sort(), [`res${vi}/images/actual`, `res${vi}/images/diff`, `res${vi}/images/expected`]);
  r = await run(['--base-url', appUrl, '--screen', 'checkout'], { config: { check: { checks: { parity: { severity: 'error' } } } } });
  assert.equal(r.code, 1);
  visual = posted[0].results.find((x) => x.category === 'visual');
  assert.equal(visual.severity, 'error');
  assert.match(r.out, /Blocking findings/);
  assert.match(r.out, /button “Pay now” \[pay\] is in the design but not in the implementation/);
});

test('an accepted deviation (waiver from Specimo) no longer blocks: reported as accepted info', async () => {
  appHtml = DESIGN.replace(/<button[^]*?<\/button>/, '');
  globalThis.__waivers = [{ screen: 'checkout', fingerprint: 'v3|default||light|desktop|visual|*' }];
  const r = await run(['--base-url', appUrl, '--screen', 'checkout'], { config: { check: { checks: { parity: { severity: 'error' } } } } });
  globalThis.__waivers = undefined;
  assert.equal(r.code, 0, r.out + r.err);
  const visual = posted[0].results.find((x) => x.category === 'visual');
  assert.equal(visual.severity, 'info');
  assert.ok(visual.findings.every((f) => f.accepted && f.severity === 'info'));
});

test('the app is down: infra error, exit 2, never a pass', async () => {
  const r = await run(['--base-url', 'http://127.0.0.1:9', '--screen', 'checkout']);
  assert.equal(r.code, 2, r.out + r.err);
  const infra = posted[0].results.find((x) => x.category === 'infra');
  assert.equal(infra.severity, 'error');
  assert.match(infra.findings[0].message, /Couldn't load the app/);
  assert.match(r.summary, /could not run/);
});

test('setup errors: no token, no base URL, rejected token → exit 2 with a clear message', async () => {
  let r = await run([], { env: { SPECIMO_TOKEN: '' } });
  assert.equal(r.code, 2);
  assert.match(r.err, /no token/);
  r = await run([]);
  assert.equal(r.code, 2);
  assert.match(r.err, /--base-url/);
  r = await run(['--base-url', appUrl], { env: { SPECIMO_TOKEN: 'adp_wrong' } });
  assert.equal(r.code, 2);
  assert.match(r.err, /rejected/);
});

test('--no-upload keeps results local; dark theme and mobile viewport scenarios', async () => {
  appHtml = DESIGN;
  const r = await run(['--base-url', appUrl, '--screen', 'checkout', '--no-upload', '--viewport', 'mobile', '--theme', 'dark', '--json']);
  assert.equal(r.code, 0, r.err);
  assert.equal(posted.length, 0);
  const rep = JSON.parse(r.out);
  assert.deepEqual(rep.results.find((x) => x.category === 'visual').scenario, { state: 'default', theme: 'dark', viewport: 'mobile', width: 390, height: 844 });
});

test('policy, exit codes, git context and markdown helpers', () => {
  const f = [{ severity: 'error' }, { severity: 'info' }];
  assert.deepEqual(applyPolicy(f, 'warning').map((x) => x.severity), ['warning', 'info']);
  assert.deepEqual(applyPolicy(f, 'off'), []);
  // DSGN-288: copy/components findings are all warnings; `error` makes them block, other categories keep their own.
  assert.deepEqual(applyPolicy([{ severity: 'warning' }, { severity: 'info' }], 'error', true).map((x) => x.severity), ['error', 'info']);
  assert.deepEqual(applyPolicy([{ severity: 'warning' }], 'error').map((x) => x.severity), ['warning']);
  assert.equal(exitCodeFor([{ category: 'visual', severity: 'error' }, { category: 'infra', severity: 'error' }]), 2);
  assert.equal(exitCodeFor([{ category: 'visual', severity: 'warning' }]), 0);
  assert.equal(gitContext({ CI_PROJECT_PATH: 'g/p', CI_MERGE_REQUEST_IID: '4', CI_COMMIT_SHA: 'ff00ff0' }).prNumber, 4);
  const md = renderMarkdown({ status: 'failed', exitCode: 1, results: [{ screen: 'a|b', severity: 'error', category: 'visual', scenario: { viewport: 'desktop', theme: 'light' }, findings: [{ severity: 'error', element: 'button', message: 'x | y' }] }] });
  assert.match(md, /a\\\|b/);
  assert.match(md, /x \\\| y \(desktop\/light\)/);
});

test('--json through a pipe is never truncated (stdout flushed before exit)', async () => {
  appHtml = DESIGN.replace(/<button[^]*?<\/button>/, '');
  const r = await run(['--base-url', appUrl, '--screen', 'checkout', '--json', '--no-upload', '--viewport', 'desktop', '--viewport', 'tablet', '--viewport', 'mobile', '--theme', 'light', '--theme', 'dark']);
  assert.doesNotThrow(() => JSON.parse(r.out), `parsable JSON of ${r.out.length} bytes`);
});

test('Free plan: nothing is uploaded, the local report is still written, with a note', async () => {
  appHtml = DESIGN;
  globalThis.__free = true;
  const r = await run(['--base-url', appUrl, '--screen', 'checkout']);
  globalThis.__free = undefined;
  assert.equal(r.code, 0, r.err);
  assert.equal(posted.length, 0);
  assert.match(r.out, /not stored in Specimo on the Free plan/);
  assert.ok(fs.existsSync(path.join(r.dir, 'specimo-report', 'report.md')));
});

test('coverage: approved states not checked and an unchecked dark theme are warnings; desktop-only is a note', async () => {
  appHtml = DESIGN;
  globalThis.__states = ['default', 'empty', 'error'];
  globalThis.__modes = [{ name: 'theme', modes: ['light', 'dark'] }];
  const r = await run(['--base-url', appUrl, '--screen', 'checkout']);
  globalThis.__states = undefined;
  globalThis.__modes = undefined;
  assert.equal(r.code, 0, r.err);
  const cov = posted[0].results.filter((x) => x.category === 'coverage');
  const states = cov.find((x) => x.screen === 'checkout');
  assert.deepEqual(states.findings.map((f) => f.id), ['checkout|state:empty', 'checkout|state:error']);
  assert.equal(states.severity, 'warning');
  const all = cov.find((x) => x.screen === '*');
  assert.deepEqual(all.findings.map((f) => [f.id, f.severity]), [['*|theme:dark', 'warning'], ['*|viewport:mobile', 'info']]);
  assert.match(r.summary, /\| All screens \|/);
  assert.match(r.summary, /"empty" state is in the design but wasn't checked/);
  // Checking dark and mobile clears the theme notes; severity "off" silences states.
  const r2 = await run(['--base-url', appUrl, '--screen', 'checkout', '--theme', 'light', '--theme', 'dark', '--viewport', 'desktop', '--viewport', 'mobile'], { config: { check: { checks: { states: { severity: 'off' } } } } });
  assert.equal(r2.code, 0, r2.err);
  assert.ok(!posted[0].results.some((x) => x.category === 'coverage'), JSON.stringify(posted[0].results.filter((x) => x.category === 'coverage')));
});

test('adapters: default, empty and loading states reproduced with mocks and fixture data; all match; states covered', async () => {
  globalThis.__cart = true;
  const adapter = `import { defineScreen } from ${JSON.stringify(new URL('../src/index.js', import.meta.url).href)};
export default defineScreen({
  screen: 'cart',
  scenarios: {
    default: async ({ goto, mock, fixture, ready }) => { await mock.json('**/api/cart', { items: fixture.items }); await goto(); await ready('li'); },
    empty: async ({ goto, mock, fixture }) => { await mock.json('**/api/cart', { items: fixture.items }); await goto(); },
    loading: async ({ goto, mock }) => { await mock.hold('**/api/cart'); await goto(); },
  },
});`;
  const r = await run(['--base-url', appUrl, '--screen', 'cart'], { config: { check: { screens: { cart: { adapter: './specimo/cart.specimo.mjs' } } } }, files: { 'specimo/cart.specimo.mjs': adapter } });
  assert.equal(r.code, 0, r.out + r.err);
  const visual = posted[0].results.filter((x) => x.category === 'visual');
  assert.deepEqual(visual.map((x) => [x.scenario.state, x.scenario.fixture]).sort(), [['default', 'typical'], ['empty', 'empty'], ['loading', 'typical']]);
  for (const v of visual) assert.deepEqual(v.findings.filter((f) => f.severity !== 'info').map((f) => f.message), [], `${v.scenario.state} matches`);
  assert.ok(!posted[0].results.some((x) => x.category === 'coverage' && x.screen === 'cart'), 'every design state was checked');
});

test('adapters: a failing scenario is infra (exit 2); a state the design lacks is a note; a missing adapter file is infra', async () => {
  globalThis.__cart = true;
  const adapter = `export default { screen: 'cart', scenarios: { default: async ({ goto }) => { await goto(); throw new Error('login required'); }, error: async ({ goto }) => goto() } };`;
  let r = await run(['--base-url', appUrl, '--screen', 'cart'], { config: { check: { screens: { cart: { adapter: './a.mjs' } } } }, files: { 'a.mjs': adapter } });
  assert.equal(r.code, 2, r.out + r.err);
  const res = posted[0].results;
  assert.match(res.find((x) => x.category === 'infra').findings[0].message, /The "default" scenario failed: login required/);
  assert.ok(res.some((x) => x.category === 'coverage' && x.severity === 'info' && /"error" scenario, but the design has no such state/.test(x.findings[0].message)));
  r = await run(['--base-url', appUrl, '--screen', 'cart'], { config: { check: { screens: { cart: { adapter: './nope.mjs' } } } } });
  assert.equal(r.code, 2);
  assert.match(posted[0].results.find((x) => x.category === 'infra').findings[0].message, /Couldn't load the adapter \.\/nope\.mjs/);
});

test('accessibility: a regression against the design (missing alt, unnamed button) is reported; the design\'s own issues are not regressions', async () => {
  // The design: an image with alt text and a labelled icon button. The app drops both.
  globalThis.__a11y = true;
  appHtml = A11Y_APP;
  const r = await run(['--base-url', appUrl, '--screen', 'checkout']);
  globalThis.__a11y = undefined;
  assert.equal(r.code, 0, r.err);
  const a = posted[0].results.find((x) => x.category === 'a11y');
  assert.ok(a, JSON.stringify(posted[0].results.map((x) => x.category)));
  const rules = a.findings.map((f) => f.property);
  assert.ok(rules.includes('image-alt'), rules.join());
  assert.ok(a.findings.find((f) => f.property === 'image-alt').message.includes('the approved design passes this'));
  assert.ok(rules.includes('accessible-name') || rules.includes('button-name'), rules.join());
  assert.equal(a.severity, 'warning', 'capped by the default policy');
  assert.match(r.summary, /catch only part of WCAG/);
});

test('token drift: an off-token colour and spacing in the app are reported once each, with the nearest token', async () => {
  appHtml = DESIGN.replace('</main>', '<p style="color:#e11d48;padding:13px">Sale</p><p style="color:#e11d48">Hot</p></main>');
  const r = await run(['--base-url', appUrl, '--screen', 'checkout']);
  assert.equal(r.code, 0, r.err);
  const t = posted[0].results.find((x) => x.category === 'tokens');
  assert.ok(t, JSON.stringify(posted[0].results.map((x) => x.category)));
  const color = t.findings.find((f) => f.property === 'color');
  assert.match(color.message, /color rgb\(225, 29, 72\) on 2 elements matches no design token/);
  assert.ok(t.findings.some((f) => /padding-\w+ 13px on 1 element matches no design token \(nearest: space\.4\)/.test(f.message)), JSON.stringify(t.findings.map((f) => f.message)));
});

test('specimo lint tokens: hard-coded values with the matching or nearest token; ignore comments; exit codes', async () => {
  const files = {
    'src/a.css': '.btn { padding: 16px; color: #5b4cff; }\n.x { margin: 13px; background: #e11d48; }\n.y { border: 1px solid #000; } /* specimo-ignore */\n.z { width: 0px; color: var(--brand); }\n',
    'src/B.tsx': 'export const B = () => <div style={{ padding: 12, gap: "8px", color: "rgb(91, 76, 255)" }} />;\n',
    'node_modules/x/y.css': '.n { color: #123456; }\n',
  };
  let r = await run(['lint', 'tokens', '--json'], { files });
  assert.equal(r.code, 1, r.err);
  const rep = JSON.parse(r.out);
  const msgs = rep.findings.map((f) => `${path.basename(f.file)}:${f.line} ${f.message}`);
  assert.ok(msgs.includes('a.css:1 16px is the token space.4: use var(--space-4)'), msgs.join('\n'));
  assert.ok(msgs.includes('a.css:1 #5b4cff is the token color.brand: use var(--brand)'), msgs.join('\n'));
  assert.ok(msgs.some((m) => /^a\.css:2 13px matches no design token \(nearest: space\.4\)/.test(m)));
  assert.ok(msgs.some((m) => /^a\.css:2 #e11d48 matches no design token/.test(m)));
  assert.ok(!msgs.some((m) => m.startsWith('a.css:3')), 'specimo-ignore');
  assert.ok(!msgs.some((m) => m.startsWith('a.css:4')), '0px and variables are fine');
  assert.ok(msgs.some((m) => /^B\.tsx:1 rgb\(91, 76, 255\) is the token color\.brand/.test(m)));
  assert.ok(!rep.findings.some((f) => f.file.includes('node_modules')));
  assert.equal(rep.files, 2);
  r = await run(['lint', 'tokens', '--warn'], { files });
  assert.equal(r.code, 0);
  assert.match(r.out, /hard-coded values? in 2 files/);
  r = await run(['lint', 'tokens'], { files: { 'src/ok.css': '.a { padding: var(--space-4); }\n' } });
  assert.equal(r.code, 0, r.out);
});

test('components and copy: look-alike markup instead of the design component; changed static copy when copy checks are on', async () => {
  globalThis.__design = DESIGN.replace('data-specimo-id="pay"', 'data-specimo-id="pay" data-specimo-component="button"');
  appHtml = DESIGN.replace('>Pay now<', '>Pay<');
  let r = await run(['--base-url', appUrl, '--screen', 'checkout']);
  let res = posted[0].results;
  const comp = res.find((x) => x.category === 'components');
  assert.ok(comp, JSON.stringify(res.map((x) => x.category)));
  assert.match(comp.findings[0].message, /should be the "button" component; the app renders its own markup/);
  assert.ok(!res.some((x) => x.category === 'copy'), 'copy is off by default');
  r = await run(['--base-url', appUrl, '--screen', 'checkout'], { config: { check: { checks: { copy: { severity: 'warning' } } } } });
  res = posted[0].results;
  const copy = res.find((x) => x.category === 'copy');
  assert.ok(copy, JSON.stringify(res.map((x) => x.category)));
  assert.match(copy.findings[0].message, /text "Pay", design "Pay now"/);
  // The real component (marker present) passes.
  appHtml = globalThis.__design.replace('>Pay now<', '>Pay now<');
  r = await run(['--base-url', appUrl, '--screen', 'checkout']);
  globalThis.__design = undefined;
  assert.ok(!posted[0].results.some((x) => x.category === 'components'));
});

test('policies: per-screen overrides apply, but the project minimum in Specimo can never be lowered', async () => {
  appHtml = DESIGN.replace(/<button[^]*?<\/button>/, '');
  // Repo turns visual parity off for checkout: honoured without a project minimum.
  let r = await run(['--base-url', appUrl, '--screen', 'checkout'], { config: { check: { screens: { checkout: { checks: { parity: { severity: 'off' } } } } } } });
  assert.equal(r.code, 0);
  assert.ok(!posted[0].results.some((x) => x.category === 'visual'));
  assert.deepEqual(posted[0].policy.screens, { checkout: { parity: { severity: 'off' } } });
  // The project requires parity at error: the override can't go below, and the run fails.
  globalThis.__minimum = { parity: 'error' };
  r = await run(['--base-url', appUrl, '--screen', 'checkout'], { config: { check: { screens: { checkout: { checks: { parity: { severity: 'off' } } } } } } });
  globalThis.__minimum = undefined;
  assert.equal(r.code, 1, r.out);
  const v = posted[0].results.find((x) => x.category === 'visual');
  assert.equal(v.severity, 'error');
  assert.deepEqual(posted[0].policy.projectMinimum, { parity: 'error' });
  assert.equal(posted[0].policy.parity.severity, 'error');
});

test('effectiveChecks: defaults ← repo ← screen, raised to the minimum', async () => {
  const { effectiveChecks } = await import('../src/run.js');
  const e = effectiveChecks({ parity: { severity: 'off' }, tokens: { severity: 'error' } }, { parity: 'warning', tokens: 'warning' }, { tokens: { severity: 'off' } });
  assert.equal(e.parity.severity, 'warning');
  assert.equal(e.parity.raisedByProject, true);
  assert.equal(e.tokens.severity, 'warning', 'screen override off → raised to the minimum');
  assert.equal(e.accessibility.severity, 'warning', 'defaults kept');
});

test('drift: a pinned screen with a newer approved version is reported, the pins are stored, unpinned runs are quiet', async () => {
  appHtml = DESIGN;
  globalThis.__latest = 5;
  let r = await run(['--base-url', appUrl, '--screen', 'checkout'], { config: { check: { screens: { checkout: { version: 3 } } } } });
  assert.equal(r.code, 0, r.out);
  let d = posted[0].results.find((x) => x.category === 'drift');
  assert.ok(d, JSON.stringify(posted[0].results.map((x) => x.category)));
  assert.equal(d.severity, 'warning');
  assert.match(d.findings[0].message, /pinned to v3, but v5 is approved/);
  assert.deepEqual(posted[0].policy.pins, { checkout: 3 });
  // Made blocking for this screen: the run fails.
  r = await run(['--base-url', appUrl, '--screen', 'checkout'], { config: { check: { screens: { checkout: { version: 3, checks: { drift: { severity: 'error' } } } } } } });
  assert.equal(r.code, 1, r.out);
  // Not pinned: the latest approved version is used, nothing to report.
  r = await run(['--base-url', appUrl, '--screen', 'checkout']);
  globalThis.__latest = undefined;
  assert.ok(!posted[0].results.some((x) => x.category === 'drift'));
  assert.equal(posted[0].policy.pins, undefined);
});

test('--affected: picks the screen a route file serves, falls back to all with the reason, and explains it in the report', async () => {
  const { execFileSync } = await import('node:child_process');
  appHtml = DESIGN;
  const repo = (change) => (dir) => {
    const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
    git('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(dir, 'README.md'), 'x');
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('checkout', '-qb', 'feat');
    fs.mkdirSync(path.join(dir, path.dirname(change)), { recursive: true });
    fs.writeFileSync(path.join(dir, change), 'export default 1;');
    git('add', '-A');
    git('commit', '-qm', 'change');
  };
  let r = await run(['--base-url', appUrl, '--affected', '--base', 'main'], { setup: repo('src/app/checkout/page.tsx') });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /Affected screens: checkout \(src\/app\/checkout\/page\.tsx serves \/checkout\)/);
  assert.deepEqual(posted[0].policy.selection.screens, { checkout: ['src/app/checkout/page.tsx serves /checkout'] });
  assert.match(r.summary, /\*\*Affected screens\*\* \(changes since main\): checkout/);
  // Shared code: everything, with the reason.
  r = await run(['--base-url', appUrl, '--affected', '--base', 'main'], { setup: repo('src/components/Button.tsx') });
  assert.match(r.out, /checking all, because src\/components\/Button\.tsx doesn't belong to a screen/);
  assert.equal(posted[0].policy.selection.mode, 'full');
  assert.ok(posted[0].results.some((x) => x.screen === 'checkout' && x.category === 'visual'));
  // Docs only: nothing to check, still a pass.
  r = await run(['--base-url', appUrl, '--affected', '--base', 'main'], { setup: repo('docs/notes.md') });
  assert.equal(r.code, 0);
  assert.ok(!posted[0].results.some((x) => x.category === 'visual'));
  assert.match(JSON.stringify(posted[0].results), /No screen is affected by the changes since main/);
  // Not a git repository: full run, the reason says how to fix it.
  r = await run(['--base-url', appUrl, '--affected', '--base', 'main']);
  assert.match(r.out, /checking all, because couldn't compare with main/);
});

test('workers: parallel scenarios give the same results in the same order as one worker', async () => {
  appHtml = DESIGN.replace('padding:16px', 'padding:12px');
  globalThis.__cart = true;
  const args = ['--base-url', appUrl, '--viewport', 'desktop', '--viewport', 'mobile', '--theme', 'light', '--theme', 'dark'];
  let t = Date.now();
  await run([...args, '--workers', '1']);
  const one = { ms: Date.now() - t, res: posted[0].results.map((r) => [r.screen, r.category, r.scenario?.state, r.scenario?.viewport, r.scenario?.theme, r.severity, r.findings?.length]) };
  t = Date.now();
  const r4 = await run([...args, '--workers', '4']);
  const four = { ms: Date.now() - t, res: posted[0].results.map((r) => [r.screen, r.category, r.scenario?.state, r.scenario?.viewport, r.scenario?.theme, r.severity, r.findings?.length]) };
  globalThis.__cart = undefined;
  assert.equal(r4.code, 0, r4.out + r4.err);
  assert.deepEqual(four.res, one.res);
  console.log(`# workers 1: ${one.ms} ms, workers 4: ${four.ms} ms`);
});

test('shards: every n-th screen, the shard sent for merging, run-wide notes only from shard 1; bundle cache reused', async () => {
  appHtml = DESIGN;
  globalThis.__cart = true;
  const cache = path.join(os.tmpdir(), `specimo-bundle-${Date.now()}.json`);
  globalThis.__bundleHits = 0;
  let r = await run(['--base-url', appUrl, '--shard', '1/2', '--bundle-cache', cache], { env: { GITHUB_RUN_ID: '77', GITHUB_RUN_ATTEMPT: '1' } });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /Shard 1\/2: 1 of 2 screens \(cart\)/);
  assert.deepEqual(posted[0].shard, { index: 1, total: 2, group: 'gh-77-1' });
  const s1 = posted[0].results;
  assert.ok(s1.every((x) => x.screen === 'cart' || x.screen === '*' || x.screen === 'settings' || x.screen === 'profile'), JSON.stringify(s1.map((x) => x.screen)));
  r = await run(['--base-url', appUrl, '--shard', '2/2', '--bundle-cache', cache], { env: { GITHUB_RUN_ID: '77', GITHUB_RUN_ATTEMPT: '1' } });
  globalThis.__cart = undefined;
  assert.match(r.out, /Shard 2\/2: 1 of 2 screens \(checkout\)/);
  const s2 = posted[0].results;
  assert.ok(s2.every((x) => x.screen === 'checkout'), 'no run-wide notes repeated by shard 2');
  assert.equal(globalThis.__bundleHits, 1, 'the second shard used the cached bundle');
  // Outside CI a group is required.
  r = await run(['--base-url', appUrl, '--shard', '1/2']);
  assert.equal(r.code, 2);
  assert.match(r.err, /--shard-group/);
});

test('--all ignores check.only and --affected', async () => {
  appHtml = DESIGN;
  globalThis.__cart = true;
  const r = await run(['--base-url', appUrl, '--all', '--affected', '--base', 'main'], { config: { check: { only: true, screens: { cart: {} } } } });
  globalThis.__cart = undefined;
  assert.ok(posted[0].results.some((x) => x.screen === 'checkout' && x.category === 'visual'));
  assert.ok(!/Affected screens/.test(r.out));
});

test('agents: a blocking run prints every blocking finding and the fix prompt in the log; summary keeps it collapsed', async () => {
  appHtml = DESIGN.replace(/<button[^]*?<\/button>/, '');
  let r = await run(['--base-url', appUrl, '--screen', 'checkout'], { config: { check: { checks: { parity: { severity: 'error' } } } } });
  assert.equal(r.code, 1);
  assert.match(r.out, /## For coding agents: blocking differences/);
  assert.match(r.out, /\[visual · default, desktop, light\] button “Pay now”/);
  assert.match(r.out, /Fix prompt \(visual · default, desktop, light\):\n```text\nThe implemented screen "checkout" doesn't match/);
  assert.match(r.out, /get_parity_results/);
  assert.match(r.summary, /<details><summary>For coding agents/);
  const visual = posted[0].results.find((x) => x.category === 'visual');
  assert.match(visual.fixPrompt, /Call get_approved_screen with screen "checkout"/, 'the API stores the same prompt');
  // Accepted by a designer: nothing blocks, no agent block.
  globalThis.__waivers = [{ screen: 'checkout', fingerprint: 'v3|default||light|desktop|visual|*' }];
  r = await run(['--base-url', appUrl, '--screen', 'checkout'], { config: { check: { checks: { parity: { severity: 'error' } } } } });
  globalThis.__waivers = undefined;
  assert.equal(r.code, 0);
  assert.doesNotMatch(r.out, /For coding agents/);
});

test('agents: the app is down → the block names the setup problem and how to fix it', async () => {
  const r = await run(['--base-url', 'http://127.0.0.1:9', '--screen', 'checkout']);
  assert.equal(r.code, 2);
  assert.match(r.out, /## For coding agents: the check could not run/);
  assert.match(r.out, /Start the app before the check/);
});

test('agents: the block is capped and points at the report artifact', async () => {
  const { renderAgentBlock } = await import('../src/report.js');
  const findings = Array.from({ length: 300 }, (_, i) => ({ severity: 'error', element: `el-${i}`, property: 'padding', expected: '16px', actual: '12px', message: 'padding differs' }));
  const out = renderAgentBlock({ exitCode: 1, results: [{ screen: 's', version: 1, category: 'visual', severity: 'error', scenario: { state: 'default', viewport: 'desktop', theme: 'light' }, findings }] }, { maxFindings: 50 });
  assert.equal((out.match(/^- \[visual/gm) ?? []).length, 50);
  assert.match(out, /250 more blocking findings not shown: see specimo-report\/report\.json/);
  const small = renderAgentBlock({ exitCode: 1, results: [{ screen: 's', version: 1, category: 'visual', severity: 'error', scenario: { state: 'default', viewport: 'desktop', theme: 'light' }, findings }] }, { maxBytes: 4000 });
  assert.ok(Buffer.byteLength(small) < 5000, String(Buffer.byteLength(small)));
  assert.ok((small.match(/^- \[visual/gm) ?? []).length > 10, 'fills up to the cap');
});

test('--affected with the import graph: a shared component picks only the screen whose route file imports it', async () => {
  const { execFileSync } = await import('node:child_process');
  appHtml = DESIGN;
  globalThis.__cart = true;
  const setup = (dir) => {
    const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
    const w = (f, c) => { fs.mkdirSync(path.join(dir, path.dirname(f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c); };
    w('src/app/checkout/page.tsx', "import { Button } from '../../components/Button';\nexport default Button;");
    w('src/app/cart/page.tsx', 'export default 1;');
    w('src/components/Button.tsx', 'export const Button = 1;');
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('checkout', '-qb', 'feat');
    w('src/components/Button.tsx', 'export const Button = 2;');
    git('commit', '-qam', 'change');
  };
  const r = await run(['--base-url', appUrl, '--affected', '--base', 'main'], { config: { check: { affected: { graph: true } } }, setup });
  globalThis.__cart = undefined;
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /Import graph: \d+ files/);
  assert.deepEqual(Object.keys(posted[0].policy.selection.screens), ['checkout']);
  assert.match(posted[0].policy.selection.screens.checkout[0], /Button\.tsx is imported by src\/app\/checkout\/page\.tsx/);
  assert.ok(!posted[0].results.some((x) => x.screen === 'cart' && x.category === 'visual'));
});

test('DSGN-217: per-component overrides — ignore a property, raise or lower a check, screen and project minimum win', async () => {
  const { applyComponentPolicy } = await import('../src/run.js');
  const f = (component, property = 'padding', severity = 'warning') => ({ id: `${component}|${property}`, component, property, severity, message: 'x' });
  const comps = { button: { checks: { parity: { severity: 'off' } } }, card: { ignore: ['padding*'] }, chip: { checks: { parity: { severity: 'warning' } } } };
  let out = applyComponentPolicy([f('button'), f('card', 'padding-top'), f('card', 'color'), f(undefined), f('chip', 'presence', 'error')], 'parity', 'warning', { components: comps, base: {} });
  assert.deepEqual(out.map((x) => `${x.component ?? '-'}:${x.property}:${x.severity}`), ['card:color:warning', '-:padding:warning', 'chip:presence:warning']);
  // The screen's own override beats the component's; the project minimum beats both.
  out = applyComponentPolicy([f('button')], 'parity', 'warning', { components: comps, base: {}, screen: { parity: { severity: 'warning' } } });
  assert.equal(out.length, 1, 'screen override wins over the component');
  out = applyComponentPolicy([f('button')], 'parity', 'warning', { components: comps, base: {}, minimum: { parity: 'warning' } });
  assert.equal(out.length, 1, 'project minimum raises the component\'s off');

  // In a real run: the button is the "button" component; its padding change is ignored by the component override.
  globalThis.__design = DESIGN.replace('data-specimo-id="pay"', 'data-specimo-id="pay" data-specimo-component="button"');
  appHtml = globalThis.__design.replace('padding:var(--space-4)', 'padding:10px');
  const r = await run(['--base-url', appUrl, '--screen', 'checkout'], { config: { check: { components: { button: { ignore: ['padding*'] } } } } });
  globalThis.__design = undefined;
  assert.equal(r.code, 0, r.out + r.err);
  const visual = posted[0].results.find((x) => x.category === 'visual');
  assert.ok(!visual.findings.some((x) => /^padding/.test(x.property ?? '')), JSON.stringify(visual.findings.map((x) => x.property)));
  assert.deepEqual(posted[0].policy.componentOverrides, { button: { ignore: ['padding*'] } });
  assert.equal(posted[0].policy.components.severity, 'warning', 'the components check keeps its own entry');
});

test('DSGN-221: an app API call no mock handled is listed (or blocked in strict mode); mocked calls are not', async () => {
  globalThis.__cart = true;
  const adapter = `import { defineScreen } from ${JSON.stringify(new URL('../src/index.js', import.meta.url).href)};
export default defineScreen({ screen: 'cart', scenarios: {
  default: async ({ goto, mock, fixture, ready }) => { await mock.json('**/api/cart', { items: fixture.items }); await goto(); await ready('li'); },
  empty: async ({ goto }) => { await goto(); },
} });`;
  const files = { 'a.mjs': adapter };
  let r = await run(['--base-url', appUrl, '--screen', 'cart'], { config: { check: { screens: { cart: { adapter: './a.mjs' } } } }, files });
  let un = posted[0].results.filter((x) => x.findings?.some((f) => f.property === 'request'));
  assert.equal(un.length, 1, JSON.stringify(posted[0].results.map((x) => [x.category, x.scenario?.state])));
  assert.equal(un[0].scenario.state, 'empty');
  assert.match(un[0].findings[0].message, /GET \/api\/cart wasn't mocked by the "empty" scenario, so it reached the real app/);
  r = await run(['--base-url', appUrl, '--screen', 'cart'], { config: { check: { adapters: { strict: true }, screens: { cart: { adapter: './a.mjs' } } } }, files });
  globalThis.__cart = undefined;
  un = posted[0].results.filter((x) => x.findings?.some((f) => f.property === 'request'));
  assert.equal(un[0].findings[0].actual, 'blocked');
  assert.match(un[0].findings[0].message, /and was blocked/);
});

test('DSGN-219: accessibility stress — keyboard order, focus indicator and 200% text, as regressions against the design', async () => {
  const STRESS = (body, css = '') => `<!doctype html><html lang="en"><title>Checkout</title><style>body{margin:0;font:16px/24px Arial}main{padding:24px}.note{width:220px;overflow:hidden}${css}</style><main><h1 data-specimo-id="title">Checkout</h1>${body}</main>`;
  globalThis.__design = STRESS('<button data-specimo-id="back">Back</button><button data-specimo-id="pay">Pay now</button><p class="note" data-specimo-id="note">Free returns within thirty days</p>');
  appHtml = STRESS('<button data-specimo-id="back" tabindex="2">Back</button><button data-specimo-id="pay" tabindex="1">Pay now</button><p class="note" data-specimo-id="note">Free returns within thirty days</p>', '.note{height:24px}[data-specimo-id=pay]:focus{outline:none}');
  const t = Date.now();
  const r = await run(['--base-url', appUrl, '--screen', 'checkout'], { config: { check: { checks: { accessibility: { stress: true } } } } });
  const ms = Date.now() - t;
  globalThis.__design = undefined;
  assert.equal(r.code, 0, r.out + r.err);
  const a11y = posted[0].results.filter((x) => x.category === 'a11y').flatMap((x) => x.findings);
  const props = a11y.map((f) => f.property);
  assert.ok(props.includes('focus order'), JSON.stringify(a11y.map((f) => f.message)));
  assert.match(a11y.find((f) => f.property === 'focus order').message, /design back → pay, app pay → back/);
  assert.ok(a11y.some((f) => f.property === 'focus indicator' && /Pay now/.test(f.element)), JSON.stringify(a11y.map((f) => f.message)));
  assert.ok(a11y.some((f) => f.property === 'text resize' && f.element === 'note'), JSON.stringify(a11y.map((f) => f.message)));
  console.log(`# stress run ${ms} ms`);
  // Off by default: the same app without the option reports none of these.
  const t2 = Date.now();
  const r2 = await run(['--base-url', appUrl, '--screen', 'checkout']);
  console.log(`# without stress ${Date.now() - t2} ms`);
  assert.ok(!posted[0].results.flatMap((x) => x.findings ?? []).some((f) => ['focus order', 'text resize', 'focus indicator'].includes(f.property)));
  assert.equal(r2.code, 0);
});

test('DSGN-220: copy per locale — reference in each locale, app told the locale, findings tagged with it', async () => {
  const words = { en: 'Pay now', de: 'Jetzt bezahlen' };
  globalThis.__locales = [{ locale: 'en', isDefault: true, rtl: false }, { locale: 'de', isDefault: false, rtl: false }];
  globalThis.__designFor = (loc) => DESIGN.replace('>Pay now<', `>${words[loc] ?? words.en}<`);
  // The app's German copy is wrong ("Bezahlen" instead of "Jetzt bezahlen"); its English copy is right.
  globalThis.__appFor = (req) => DESIGN.replace('>Pay now<', (req.headers['accept-language'] ?? '').startsWith('de') ? '>Bezahlen<' : '>Pay now<');
  let r = await run(['--base-url', appUrl, '--screen', 'checkout'], { config: { check: { locales: 'all', checks: { copy: { severity: 'warning' } } } } });
  assert.equal(r.code, 0, r.out + r.err);
  const copy = posted[0].results.filter((x) => x.category === 'copy');
  assert.deepEqual(copy.map((x) => x.scenario.locale), ['de'], JSON.stringify(posted[0].results.map((x) => [x.category, x.scenario?.locale])));
  assert.match(copy[0].findings[0].message, /Bezahlen.*Jetzt bezahlen/);
  assert.match(r.out, /checkout · default · desktop · light · de:/);
  // A route prefix instead of Accept-Language, and a locale the project doesn't have.
  globalThis.__appFor = (req) => DESIGN.replace('>Pay now<', req.url.startsWith('/de/') ? '>Jetzt bezahlen<' : '>Pay now<');
  r = await run(['--base-url', appUrl, '--screen', 'checkout', '--locale', 'de', '--locale', 'fr'], { config: { check: { localePath: '/{locale}/{route}', checks: { copy: { severity: 'warning' } } } } });
  globalThis.__locales = undefined; globalThis.__designFor = undefined; globalThis.__appFor = undefined;
  assert.ok(!posted[0].results.some((x) => x.category === 'copy' && x.scenario.locale === 'de'), 'German copy right via /de/ prefix');
  assert.match(JSON.stringify(posted[0].results), /Locale fr isn't in the project's Strings/);
});

test('DSGN-215/216: native snapshots — clean when it matches; missing button, changed heading and recoloured button caught', async () => {
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch();
  // A "native" snapshot made from the design itself (what a matching app would report), optionally changed.
  const snapshotOf = async (html, { dropPay = false, heading = 'Checkout' } = {}) => {
    const page = await browser.newPage({ viewport: { width: 402, height: 600 } });
    await page.setContent(html);
    const box = async (sel) => { const b = await page.locator(sel).boundingBox(); return [b.x, b.y, b.width, b.height]; };
    const elements = [{ id: 'title', role: 'text', label: heading, text: heading, frame: await box('h1') }];
    if (!dropPay) elements.push({ id: 'pay', role: 'button', label: 'Pay now', frame: await box('button') });
    const png = await page.screenshot({ type: 'png' });
    await page.close();
    return { json: JSON.stringify({ format: 1, platform: 'ios', screen: 'checkout', state: 'default', theme: 'light', width: 402, height: 600, image: 'checkout.default.light.ios.png', elements }), png };
  };
  const runNative = async (snap, config = {}) => run(['--native', 'ios', '--snapshots', 'snaps', '--screen', 'checkout'], { config, files: { 'snaps/checkout.default.light.ios.specimo.json': snap.json, 'snaps/checkout.default.light.ios.png': snap.png } });
  try {
    let r = await runNative(await snapshotOf(DESIGN));
    assert.equal(r.code, 0, r.out + r.err);
    const blocking = posted[0].results.flatMap((x) => x.findings ?? []).filter((f) => f.severity !== 'info');
    assert.deepEqual(blocking, [], JSON.stringify(blocking));
    assert.equal(posted[0].results.find((x) => x.category === 'visual').scenario.viewport, 'ios-402');
    r = await runNative(await snapshotOf(DESIGN.replace(/<button[^]*?<\/button>/, ''), { dropPay: true }));
    assert.equal(r.code, 0, 'warnings by default, like the web check');
    assert.match(JSON.stringify(posted[0].results), /button “Pay now” \[pay\] is in the design but not in the implementation/);
    r = await runNative(await snapshotOf(DESIGN, { heading: 'Basket' }), { check: { checks: { copy: { severity: 'warning' } } } });
    assert.ok(posted[0].results.some((x) => x.category === 'copy' && /Basket/.test(JSON.stringify(x.findings))), JSON.stringify(posted[0].results));
    r = await runNative(await snapshotOf(DESIGN.replace('background:var(--brand)', 'background:#e11d48')));
    const bg = posted[0].results.flatMap((x) => x.findings ?? []).find((f) => f.property === 'background-color');
    assert.ok(bg, JSON.stringify(posted[0].results.flatMap((x) => x.findings ?? [])));
    // No snapshots: never a pass.
    r = await run(['--native', 'android', '--snapshots', 'nothing-here']);
    assert.equal(r.code, 2);
    assert.match(r.out, /Couldn't read the snapshot folder|No \*\.specimo\.json snapshots/);
  } finally {
    await browser.close();
  }
});

test('native snapshot mapping: switch is a checkbox, labels name elements, duplicate controls dropped', async () => {
  const { toEngineSnapshot } = await import('../src/native.js');
  const e = toEngineSnapshot({ width: 400, height: 800, elements: [
    { role: 'switch', label: '', frame: [10, 10, 60, 30] }, { role: 'switch', label: '', frame: [10, 10, 62, 30] },
    { role: 'textbox', label: '', placeholder: 'Email', frame: [0, 50, 300, 44] }, { role: 'text', label: 'Hello', frame: [0, 0, 50, 20] },
  ] }).elements;
  assert.equal(e.length, 3, 'the duplicate switch is dropped');
  assert.equal(e[0].role, 'checkbox');
  assert.equal(e[1].name, 'Email');
  assert.deepEqual([e[2].role, e[2].name, e[2].text], [null, 'Hello', 'Hello']);
});

test('DSGN-481: the command compares what a Playwright test captured, without --base-url; `check.snapshots` works too', async () => {
  appHtml = DESIGN.replace(/<button[^]*?<\/button>/, '');
  const { chromium } = await import('playwright-core');
  // The path people import, so the package's exports are covered.
  const { specimoSnapshot } = await import('@specimo/check/playwright');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'specimo-snaps-'));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(`${appUrl}/checkout`);
  await specimoSnapshot(page, { screen: 'checkout', dir });
  await browser.close();
  const strict = { checks: { parity: { severity: 'error' } } };
  let r = await run(['--snapshots', dir], { config: { check: strict } });
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.out, /button “Pay now” \[pay\] is in the design but not in the implementation/);
  assert.equal(uploads.length, 3, 'expected, actual and diff');
  r = await run([], { config: { check: { ...strict, snapshots: dir } } });
  assert.equal(r.code, 1, r.out + r.err);
});

test('--hide leaves an overlay out of the comparison (a cookie banner the capture left out)', async () => {
  appHtml = DESIGN.replace('</main>', '</main><div id="cookie-banner" style="position:fixed;left:0;right:0;bottom:0;padding:24px;background:#222;color:#fff"><p>We use cookies</p><button>Accept</button></div>');
  let r = await run(['--base-url', appUrl, '--screen', 'checkout', '--no-upload', '--json']);
  const before = JSON.parse(r.out).results.find((x) => x.category === 'visual');
  assert.ok(before.mismatchRatio > 0, 'the banner is a difference when it is not hidden');
  r = await run(['--base-url', appUrl, '--screen', 'checkout', '--no-upload', '--json', '--hide', '#cookie-banner']);
  const after = JSON.parse(r.out).results.find((x) => x.category === 'visual');
  assert.equal(after.mismatchRatio, 0);
  assert.deepEqual(after.findings, []);
  // The same from .specimo.json, so CI does not need the flag.
  r = await run(['--base-url', appUrl, '--screen', 'checkout', '--no-upload', '--json'], { config: { check: { hide: ['#cookie-banner'] } } });
  assert.equal(JSON.parse(r.out).results.find((x) => x.category === 'visual').mismatchRatio, 0);
});
