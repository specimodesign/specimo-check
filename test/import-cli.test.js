// DSGN-316: the CLI reads specimo.components.json — identity for imports, and `import mappings` for the code section.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BIN = fileURLToPath(new URL('../bin/specimo-check.js', import.meta.url));
let server, api, requests;

before(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/api/v1/whoami') return res.end(JSON.stringify({ projectId: 'p1' }));
      const body = raw ? JSON.parse(raw) : {};
      requests.push({ url: req.url, body });
      const ids = (body.mappings ?? []).map((m) => `${m.componentKey}|${m.platform}`);
      res.statusCode = 201;
      res.end(JSON.stringify({
        platform: body.platform, dryRun: !!body.dryRun, applied: !body.dryRun,
        plan: { assets: [], collections: [], tokens: { create: [], update: [], unchanged: [] }, components: { create: [], update: [], unchanged: [] }, screens: { create: (body.screens ?? []).map((s) => s.key), version: [], unchanged: [] }, blocked: [], routeConflicts: [], mappings: { propose: ids.filter((i) => !i.startsWith('chip|')), unchanged: [], unknown: ids.filter((i) => i.startsWith('chip|')) } },
        report: { exact: 0, near: [], unmatched: [] },
        identity: body.screens?.length ? { instances: { button: 1 }, unknownComponents: [{ component: 'chip', count: 2 }], unknownVariants: [{ component: 'button', variant: 'ghost', count: 1 }], droppedChildren: 1 } : { instances: {}, unknownComponents: [], unknownVariants: [], droppedChildren: 0 },
        provenance: (body.screens ?? []).some((x) => x.capture?.root?.inferred) ? { nodes: 48, measuredNodes: 42, inferredGroups: { layout: 0, style: 3, font: 2, size: 0 } } : { nodes: 5, measuredNodes: 0, inferredGroups: { layout: 0, style: 0, font: 0, size: 0 } },
        screens: [],
      }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  api = `http://127.0.0.1:${server.address().port}`;
});
after(() => server?.close());

const project = (files = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'specimo-import-cli-'));
  for (const [name, content] of Object.entries(files)) { mkdirSync(join(dir, name, '..'), { recursive: true }); writeFileSync(join(dir, name), typeof content === 'string' ? content : JSON.stringify(content)); }
  return dir;
};
const run = (cwd, args) => new Promise((resolve) => {
  requests = [];
  execFile(process.execPath, [BIN, ...args], { cwd, env: { PATH: process.env.PATH, HOME: process.env.HOME, XDG_CONFIG_HOME: cwd, SPECIMO_API: api, SPECIMO_TOKEN: 'spm_test' }, timeout: 60_000 }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
});
const snapshot = { format: 1, platform: 'ios', screen: 'login', state: 'default', theme: 'light', width: 390, height: 700, elements: [{ id: 'login-submit', role: 'button', label: 'Sign in', frame: [16, 190, 358, 48] }, { id: 'skip@button:ghost', role: 'button', label: 'Skip', frame: [16, 260, 358, 48] }] };
const file = {
  version: 1,
  ids: { 'login-submit': 'button:primary' },
  code: { button: { ios: { path: 'Sources/UI/PrimaryButton.swift', import: 'import DesignKit', props: { primary: { style: '.primary' } }, notes: 'Use the shared button.' }, android: { path: 'ui/PrimaryButton.kt' } }, chip: { web: { path: 'src/ui/Chip.tsx' } } },
};

test('import mappings: the code section is posted as mappings, each with its platform', async () => {
  const cwd = project({ 'specimo.components.json': file });
  const r = await run(cwd, ['import', 'mappings']);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/v1/projects/p1/import');
  assert.equal(requests[0].body.platform, 'ios');
  assert.deepEqual(requests[0].body.mappings, [
    { componentKey: 'button', platform: 'ios', codePath: 'Sources/UI/PrimaryButton.swift', importStatement: 'import DesignKit', props: { primary: { style: '.primary' } }, notes: 'Use the shared button.' },
    { componentKey: 'button', platform: 'android', codePath: 'ui/PrimaryButton.kt' },
    { componentKey: 'chip', platform: 'web', codePath: 'src/ui/Chip.tsx' },
  ]);
  assert.match(r.stdout, /2 proposed/);
  assert.match(r.stdout, /chip \(web\)/, 'the component Specimo does not have is named');
  assert.match(r.stdout, /Design system/);
});

test('import mappings --dry-run --components-file: another path, nothing written', async () => {
  const cwd = project({ 'config/components.json': file });
  const r = await run(cwd, ['import', 'mappings', '--components-file', 'config/components.json', '--dry-run', '--json']);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.equal(requests[0].body.dryRun, true);
  assert.equal(JSON.parse(r.stdout).applied, false);
});

test('import mappings: a malformed file stops with exit 2 and the path, before any request', async () => {
  const cwd = project({ 'specimo.components.json': '{ "version": 1, "ids": { "a": "Button" } }' });
  const r = await run(cwd, ['import', 'mappings']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /specimo\.components\.json: ids\.a/);
  assert.equal(requests.length, 0);
});

test('import mappings: no file, or a file without a code section, says what to do', async () => {
  const none = await run(project(), ['import', 'mappings']);
  assert.equal(none.code, 2);
  assert.match(none.stderr, /specimo\.components\.json/);
  const empty = await run(project({ 'specimo.components.json': { version: 1, ids: { a: 'button' } } }), ['import', 'mappings']);
  assert.equal(empty.code, 2);
  assert.match(empty.stderr, /"code"/);
  const missing = await run(project(), ['import', 'screens', '--native', 'ios', '--snapshots', 'snaps', '--components-file', 'nope.json']);
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /nope\.json/);
});

test('import screens --native beside a components file: the capture carries the component, and the report is printed', async () => {
  const cwd = project({ 'specimo.components.json': file, 'snaps/login.default.light.ios.specimo.json': snapshot });
  const r = await run(cwd, ['import', 'screens', '--native', 'ios', '--snapshots', 'snaps']);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  const [submit, skip] = requests[0].body.screens[0].capture.root.children;
  assert.deepEqual([submit.id, submit.component, submit.variant], ['login-submit', 'button', 'primary']);
  assert.deepEqual([skip.id, skip.component, skip.variant], ['skip', 'button', 'ghost']);
  assert.ok(!('rawId' in skip));
  assert.doesNotMatch(r.stdout, /measured in the app/, 'nothing was measured, so nothing is claimed');
  assert.match(r.stdout, /component instances: 1 \(button 1\) · unknown: chip ×2 · unknown variants: button:ghost ×1 · 1 captured child dropped/);
});

test('import screens --native with a malformed components file: exit 2 before anything is uploaded', async () => {
  const cwd = project({ 'specimo.components.json': '{ nope', 'snaps/login.default.light.ios.specimo.json': snapshot });
  const r = await run(cwd, ['import', 'screens', '--native', 'ios', '--snapshots', 'snaps']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /specimo\.components\.json: invalid JSON/);
  assert.equal(requests.length, 0);
});

test('no components file: the import runs and prints no identity line', async () => {
  const cwd = project({ 'snaps/login.default.light.ios.specimo.json': { ...snapshot, screen: 'plain', elements: [{ id: 'save', role: 'button', label: 'Save', frame: [16, 190, 358, 48] }] } });
  const r = await run(cwd, ['import', 'components', '--native', 'ios', '--snapshots', 'snaps']);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.doesNotMatch(r.stdout, /component instances|unknown/);
});

test('DSGN-317: a format 2 snapshot imports from its measured tree; a format 1 snapshot beside it still uses frames', async () => {
  const { readFileSync } = await import('node:fs');
  const tree = JSON.parse(readFileSync(new URL('./fixtures-card-tree.json', import.meta.url), 'utf8'));
  const cwd = project({
    'snaps/event.default.light.android.specimo.json': { ...snapshot, platform: 'android', format: 2, screen: 'event', tree },
    'snaps/login.default.light.android.specimo.json': { ...snapshot, platform: 'android' },
  });
  const r = await run(cwd, ['import', 'screens', '--native', 'android', '--snapshots', 'snaps']);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  const [event, login] = requests[0].body.screens;
  assert.equal(event.key, 'event');
  const card = event.capture.root.children[0];
  assert.equal(card.style['background-color'], '#F4F1EA', 'the declared colour, not one sampled from a screenshot');
  assert.equal(card.style.gap, '12px');
  assert.deepEqual(card.inferred, []);
  assert.equal(login.key, 'login');
  assert.ok(!('inferred' in login.capture.root), 'the frame engine does not claim measured values');
  assert.match(r.stdout, /event: measured tree, 8 elements/);
  assert.match(r.stdout, /login: 2 elements → layout/);
  assert.match(r.stdout, /measured in the app: 42 of 48 elements · estimated: style 3, font 2/);
});

test('Android: snapshots written by the Compose and the Views capture import from their measured trees', async () => {
  const { cpSync } = await import('node:fs');
  const { readNativeSnapshots } = await import('../src/native.js');
  const cwd = project({ 'specimo.components.json': { version: 1, types: { PrimaryButton: 'button' } } });
  cpSync(fileURLToPath(new URL('./fixtures-android', import.meta.url)), join(cwd, 'snaps'), { recursive: true });

  // what shipped parity reads is there too, and valid
  const read = readNativeSnapshots(join(cwd, 'snaps'), 'android');
  assert.deepEqual(read.errors, []);
  assert.deepEqual(read.snapshots.map((s) => [s.screen, s.format, !!s.tree]), [['event-compose', 2, true], ['event-views', 2, true]]);
  for (const s of read.snapshots) assert.ok(s.elements.some((e) => e.role === 'button' && e.label === 'Buy ticket'), `${s.screen}: the button is an element`);

  const r = await run(cwd, ['import', 'screens', '--native', 'android', '--snapshots', 'snaps']);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  const [compose, views] = requests[0].body.screens;
  for (const screen of [compose, views]) {
    const card = screen.capture.root.children[0];
    assert.equal(card.id, 'event-card');
    assert.equal(card.style['background-color'], '#F4F1EA', `${screen.key}: the declared colour, not one sampled from the screenshot`);
    assert.equal(card.style['border-color'], '#D9D4C7');
    assert.deepEqual(card.inferred, []);
    const button = card.children[2].children.at(-1);
    assert.deepEqual([button.tag, button.id, button.component, button.variant, button.text], ['button', 'buy', 'button', 'primary', 'Buy ticket']);
  }
  assert.match(r.stdout, /event-compose: measured tree, 8 elements/);
  assert.match(r.stdout, /event-views: measured tree, 8 elements/);
});

test('iOS: snapshots written by the example app (SwiftUI and UIKit) import from their measured trees', async () => {
  const { cpSync } = await import('node:fs');
  const { readNativeSnapshots } = await import('../src/native.js');
  const cwd = project({ 'specimo.components.json': { version: 1, types: { PrimaryButton: 'button' } } });
  cpSync(fileURLToPath(new URL('./fixtures-ios', import.meta.url)), join(cwd, 'snaps'), { recursive: true });

  const read = readNativeSnapshots(join(cwd, 'snaps'), 'ios');
  assert.deepEqual(read.errors, []);
  assert.deepEqual(read.snapshots.map((s) => [s.screen, s.format, !!s.tree]), [['swiftui-card', 2, true], ['uikit-card', 2, true]]);
  for (const s of read.snapshots) {
    assert.ok(s.elements.some((e) => e.label === 'Buy ticket'), `${s.screen}: the button is an element`);
    assert.ok(!s.elements.some((e) => String(e.id ?? '').startsWith('specimo-tree-')), `${s.screen}: the pieces of the tree are not elements`);
  }

  const r = await run(cwd, ['import', 'screens', '--native', 'ios', '--snapshots', 'snaps']);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  const [swiftui, uikit] = requests[0].body.screens;
  for (const screen of [swiftui, uikit]) {
    const card = screen.capture.root.children[0];
    assert.equal(card.style['background-color'], '#F4F1EA', `${screen.key}: the declared colour, not one sampled from the screenshot`);
    assert.equal(card.style['border-color'], '#D9D4C7');
    assert.equal(card.style['border-radius'], '12px');
    const button = card.children[2].children.at(-1);
    assert.deepEqual([button.id, button.component, button.variant, button.text], ['buy', 'button', 'primary', 'Buy ticket']);
    assert.equal(button.style['background-color'], '#3355FF');
  }
  assert.match(r.stdout, /swiftui-card: measured tree, 8 elements/);
  assert.match(r.stdout, /uikit-card: measured tree, 7 elements/);
});
