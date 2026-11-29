#!/usr/bin/env node
// specimo check (DSGN-182): is the shipped UI the approved design? Renders both in the same Chromium and compares them.
// Token: --token, $SPECIMO_TOKEN, ~/.config/specimo/credentials.json. API: --api, $SPECIMO_API, .specimo.json, default.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { runCheck } from '../src/run.js';

const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const DEFAULT_API = 'https://api.specimo.design';
const CRED_FILE = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'specimo', 'credentials.json');

const HELP = `specimo check ${VERSION}: compare your running app with the approved designs in Specimo

Usage: specimo check [--base-url http://localhost:3000] [--screen key]... [options]

  --base-url <url>     Where your app runs (or check.baseURL in .specimo.json)
  --screen <key>       Check only this screen (repeatable). Default: every approved screen with a route
  --viewport <name>    desktop | tablet | mobile (repeatable; default from .specimo.json or desktop)
  --theme <name>       light | dark (repeatable; default light)
  --version <v>        approved (default) | latest — compare with drafts under review
  --out <dir>          Report folder (default specimo-report)
  --no-upload          Don't send results to Specimo
  --json               Print the report as JSON
  --token <t>  --api <url>  -h, --help  -v, --version

Exit codes: 0 no blocking findings · 1 blocking findings · 2 the check could not run (never a pass)
`;

const { values: opt } = parseArgs({
  allowPositionals: true,
  options: {
    'base-url': { type: 'string' }, screen: { type: 'string', multiple: true }, viewport: { type: 'string', multiple: true }, theme: { type: 'string', multiple: true },
    version: { type: 'string' }, out: { type: 'string' }, 'no-upload': { type: 'boolean' }, json: { type: 'boolean' }, token: { type: 'string' }, api: { type: 'string' },
    help: { type: 'boolean', short: 'h' }, 'show-version': { type: 'boolean', short: 'v' },
  },
});
if (opt.help) { process.stdout.write(HELP); process.exit(0); }
if (opt['show-version']) { process.stdout.write(`${VERSION}\n`); process.exit(0); }

// Synchronous write, so the message is never lost to the exit.
const die = (msg) => { fs.writeSync(2, `specimo check: ${msg}\n`); process.exit(2); };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const findUp = (name, dir = process.cwd()) => { for (let d = dir; ; d = path.dirname(d)) { const f = path.join(d, name); if (fs.existsSync(f)) return f; if (path.dirname(d) === d) return null; } };
const cfgFile = findUp('.specimo.json');
const cfg = (cfgFile && readJson(cfgFile)) || {};
const check = cfg.check ?? {};
const api = (opt.api || process.env.SPECIMO_API || cfg.api || DEFAULT_API).replace(/\/+$/, '');
const token = opt.token || process.env.SPECIMO_TOKEN || readJson(CRED_FILE)?.[api]?.token;
if (!token) die('no token. Set SPECIMO_TOKEN (a project token from Specimo → Project → Connect agent) or run `specimo login`.');
const baseURL = opt['base-url'] || process.env.SPECIMO_BASE_URL || check.baseURL;
if (!baseURL) die('where does your app run? Pass --base-url http://localhost:3000 or set check.baseURL in .specimo.json.');

// The token belongs to one project.
let who;
try {
  const res = await fetch(`${api}/api/v1/whoami`, { headers: { authorization: `Bearer ${token}`, 'user-agent': `specimo-check/${VERSION}` } });
  if (res.status === 401) die('the token was rejected (revoked or expired). Create a new one in Specimo → Project → Connect agent.');
  if (!res.ok) die(`Specimo answered ${res.status} for the token.`);
  who = await res.json();
} catch (e) {
  die(`cannot reach ${api}: ${e.message}`);
}

const screenConfig = check.screens ?? {};
// Plans that don't keep results in Specimo (Free) still get the full local report.
const canUpload = who.features?.storeRuns !== false;
if (!canUpload && !opt['no-upload'] && !opt.json) process.stdout.write('Note: results are not stored in Specimo on the Free plan; the full report is written locally. Upgrade to Pro to see runs on each screen\'s Shipped tab.\n');
const report = await runCheck({
  api,
  appUrl: who.appUrl,
  token,
  project: who.projectId,
  baseURL,
  screens: opt.screen ?? (Object.keys(screenConfig).length && check.only ? Object.keys(screenConfig) : undefined),
  viewports: opt.viewport ?? check.viewports,
  themes: opt.theme ?? check.themes,
  checks: check.checks,
  screenConfig,
  configDir: cfgFile ? path.dirname(cfgFile) : process.cwd(),
  version: opt.version,
  upload: !opt['no-upload'] && canUpload,
  outDir: opt.out ?? check.out ?? 'specimo-report',
  readyTimeoutMs: check.readyTimeoutMs,
  runnerVersion: VERSION,
  userAgent: `specimo-check/${VERSION}`,
  log: opt.json ? () => undefined : (s) => process.stdout.write(`${s}\n`),
});
// Exit only once stdout is flushed: a pipe (CI, `| jq`) would otherwise get a truncated report.
const text = opt.json ? `${JSON.stringify({ ...report, markdown: undefined }, null, 2)}\n` : `\n${report.markdown}\n`;
process.exitCode = report.exitCode;
process.stdout.write(text, () => process.exit(report.exitCode));
