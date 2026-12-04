// DSGN-318: `specimo lint screen` prints what is in the way of each platform and exits by the project's targets.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lintScreenExit, lintScreenLines } from '../src/lint-screen.js';

const BIN = fileURLToPath(new URL('../bin/specimo-check.js', import.meta.url));
const float = { construct: 'float', title: 'Float', reason: 'r', fix: 'Use a row with gap.', platforms: ['react-native', 'ios', 'android'], level: 'finding', elements: [{ id: 'hero', label: 'img.pic' }, { id: null, label: 'li.i "Item 1"' }, { id: 'card-1', label: 'x' }, { id: 'card-2', label: 'y' }], count: 4 };
const advice = { construct: 'values.raw', title: 'Raw value where a token exists', reason: 'r', fix: 'Use the token.', platforms: ['react-native', 'ios', 'android'], level: 'advice', elements: [{ id: null, label: 'p.t "Hi"' }], count: 1 };
const report = (findings, platforms = { web: 'ok', 'react-native': 'findings', ios: 'findings', android: 'findings' }) => ({ profile: 1, origin: 'designed', checked: true, platforms, findings });
const answers = {
  bad: { screen: 'home', version: 3, targets: ['web', 'ios'], report: report([float, advice]), summary: { state: 'findings', blocking: 1, other: 0, advice: 1, blockingPlatforms: ['ios'] } },
  other: { targets: ['web'], report: report([float]), summary: { state: 'findings', blocking: 0, other: 1, advice: 0, blockingPlatforms: [] } },
  ok: { targets: ['web', 'ios'], report: report([], { web: 'ok', 'react-native': 'ok', ios: 'ok', android: 'ok' }), summary: { state: 'ok', blocking: 0, other: 0, advice: 0, blockingPlatforms: [] } },
  broken: { targets: ['ios'], report: { profile: 1, origin: 'designed', checked: false, error: 'The screen is too large to check.', platforms: {}, findings: [] }, summary: { state: 'unknown', blocking: 0, other: 0, advice: 0, blockingPlatforms: [] } },
};

test('lines: one per finding with its platforms, elements and fix; then one per platform', () => {
  assert.deepEqual(lintScreenLines(answers.bad), [
    '✗ React Native, iOS, Android · Float · 4 elements (hero, li.i "Item 1", card-1 +1 more)',
    '    Use a row with gap.',
    '· suggestion · Raw value where a token exists · 1 element (p.t "Hi")',
    '    Use the token.',
    '✓ Web: exact',
    '✗ React Native: not exact (not a target of this project)',
    '✗ iOS: not exact',
    '✗ Android: not exact (not a target of this project)',
  ]);
  assert.match(lintScreenLines(answers.other)[0], /^! React Native, iOS, Android · Float/, 'a finding that hits no target is marked differently');
  assert.deepEqual(lintScreenLines(answers.ok).filter((l) => l.startsWith('✓')).length, 4);
  assert.match(lintScreenLines(answers.broken)[0], /could not run\. The screen is too large/);
  assert.match(lintScreenLines({ targets: [], report: { origin: 'captured', checked: false, findings: [], platforms: {} }, summary: {} })[0], /captured from the app/);
});

test('exit: 1 only when a finding hits a platform the project ships on; 2 when the check could not run', () => {
  assert.deepEqual([answers.bad, answers.other, answers.ok, answers.broken].map(lintScreenExit), [1, 0, 0, 2]);
});

let server, api, seen;
before(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/api/v1/whoami') return res.end(JSON.stringify({ projectId: 'p1' }));
      seen = { url: req.url, body: JSON.parse(raw) };
      if (seen.body.screen === 'missing') { res.statusCode = 404; return res.end(JSON.stringify({ message: 'Screen "missing" not found' })); }
      res.statusCode = 201;
      res.end(JSON.stringify(seen.body.html ? answers.ok : answers.bad));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  api = `http://127.0.0.1:${server.address().port}`;
});
after(() => server?.close());
const run = (args, cwd = tmpdir()) => new Promise((resolve) => execFile(process.execPath, [BIN, ...args], { cwd, env: { PATH: process.env.PATH, HOME: cwd, XDG_CONFIG_HOME: cwd, SPECIMO_API: api, SPECIMO_TOKEN: 'spm_test' }, timeout: 30_000 }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })));

test('the command: a saved screen by key, local markup, --json, and errors', async () => {
  const saved = await run(['lint', 'screen', 'home', '--version', '3']);
  assert.equal(saved.code, 1, saved.stderr + saved.stdout);
  assert.deepEqual(seen, { url: '/api/v1/projects/p1/screens/lint', body: { screen: 'home', version: 3 } });
  assert.match(saved.stdout, /✗ React Native, iOS, Android · Float/);
  const dir = mkdtempSync(join(tmpdir(), 'specimo-lint-'));
  writeFileSync(join(dir, 'a.html'), '<main class="p"><h1>Hi</h1></main>');
  writeFileSync(join(dir, 'a.css'), '.p{display:flex}');
  const local = await run(['lint', 'screen', '--html', 'a.html', '--css', 'a.css'], dir);
  assert.equal(local.code, 0, local.stderr + local.stdout);
  assert.deepEqual(seen.body, { html: '<main class="p"><h1>Hi</h1></main>', css: '.p{display:flex}' });
  const json = await run(['lint', 'screen', 'home', '--json']);
  assert.equal(JSON.parse(json.stdout).summary.blocking, 1);
  assert.equal(json.code, 1);
  const missing = await run(['lint', 'screen', 'missing']);
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /Screen "missing" not found/);
  const nothing = await run(['lint', 'screen']);
  assert.equal(nothing.code, 2);
  assert.match(nothing.stderr, /screen key|--html/);
});
