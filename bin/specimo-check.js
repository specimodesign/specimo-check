#!/usr/bin/env node
// specimo check (DSGN-182): is the shipped UI the approved design? Renders both in the same Chromium and compares them.
// Token: --token, $SPECIMO_TOKEN, ~/.config/specimo/credentials.json. API: --api, $SPECIMO_API, .specimo.json, default.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { runCheck } from '../src/run.js';
import { lintPaths } from '../src/lint.js';
import { gitChanges, prTextFromEnv } from '../src/affected.js';

const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const DEFAULT_API = 'https://api.specimo.design';
const CRED_FILE = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'specimo', 'credentials.json');

const HELP = `specimo check ${VERSION}: compare your running app with the approved designs in Specimo

Usage: specimo check [--base-url http://localhost:3000] [--screen key]... [options]

  --base-url <url>     Where your app runs (or check.baseURL in .specimo.json)
  --screen <key>       Check only this screen (repeatable). Default: every approved screen with a route
  --viewport <name>    desktop | tablet | mobile (repeatable; default from .specimo.json or desktop)
  --hide <selector>    Leave these elements out on both sides, e.g. a cookie banner (repeatable; or check.hide)
  --theme <name>       light | dark (repeatable; default light)
  --version <v>        approved (default) | latest — compare with drafts under review
  --locale <code>      Check in this locale too (repeatable; or check.locales: ["de"] / "all" from Strings)
  --native <platform>  ios | android: compare the snapshots your app's Specimo tests wrote (no --base-url needed)
  --snapshots <dir>    Snapshots to compare: those of --native (default specimo-snapshots), or without --native those
                       your Playwright tests took with specimoSnapshot(), alone or together with --base-url
  --all                Every approved screen with a route (ignores --affected and check.only; for nightly runs)
  --workers <n>        Scenarios rendered in parallel, each in its own browser context (default: CPUs − 1, max 4)
  --shard <i/n>        Check every n-th screen; shards of one CI run merge into one Specimo run
  --shard-group <id>   Shared id of the shards (default: the CI run id)
  --bundle-cache <f>   Reuse the approved-design download across jobs (file path)
  --affected           Only screens the changes can have touched (falls back to all, with the reason)
  --base <ref>         What --affected compares with (default: the PR's base branch, else origin/main)
  --out <dir>          Report folder (default specimo-report)
  --no-upload          Don't send results to Specimo
  --json               Print the report as JSON
  --token <t>  --api <url>  -h, --help  -v, --version

Exit codes: 0 no blocking findings · 1 blocking findings · 2 the check could not run (never a pass)
`;

// `specimo-check import screens` (DSGN-250, E13): capture routes of a running web app and import them as screens.
if (process.argv[2] === 'import') {
  const { values: io, positionals } = parseArgs({ args: process.argv.slice(3), allowPositionals: true, options: { 'base-url': { type: 'string' }, route: { type: 'string', multiple: true }, component: { type: 'string', multiple: true }, platform: { type: 'string' }, native: { type: 'string' }, snapshots: { type: 'string' }, screen: { type: 'string', multiple: true }, viewport: { type: 'string' }, 'storage-state': { type: 'string' }, 'allow-status': { type: 'string', multiple: true }, hide: { type: 'string', multiple: true }, 'components-file': { type: 'string' }, 'dry-run': { type: 'boolean' }, reference: { type: 'string' }, source: { type: 'string' }, json: { type: 'boolean' }, token: { type: 'string' }, api: { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
  const usage = 'Usage: specimo import screens --base-url http://localhost:3000 --route / --route /events[=key] [--viewport desktop|mobile|1280x800] [--storage-state auth.json] [--allow-status 404] [--hide .cookie-banner] [--dry-run] [--reference <dir>]\n  Captures each route in a headless browser as the app renders it — its own CSS and DOM, fonts and images uploaded once — and imports it as a draft screen.\n  --hide <selector> leaves elements out (cookie banners, chat widgets); --platform react-native rebuilds React Native web screens for native export instead.\n  --reference <dir> sends nothing to Specimo: it writes a full-page picture and the measured values of every element (<key>.<width>.png and .json), for rebuilding the screen by hand with the design system.\n';
  if (io.help || !['screens', 'components', 'mappings'].includes(positionals[0])) { process.stdout.write(usage + 'Or: specimo import components --base-url <url> --route /styleguide --component button=.btn --component card=.card\n  Each matching element becomes a variant (named by data-specimo-variant or a modifier class like btn--primary); elements marked data-specimo-component are found automatically.\nOr: specimo import mappings [--components-file specimo.components.json] [--dry-run]\n  Proposes where each component lives in your code (the "code" section of the file); a person approves them in Specimo.\n  --components-file <path> (default ./specimo.components.json) also tells screen and component imports which component an element is:\n  "ids": { "login-submit": "button:primary", "*-card": "card" }. Apps can write it into the id instead: id@component:variant.\n'); process.exit(io.help ? 0 : 2); }
  const kind = positionals[0];
  const fail = (m) => { fs.writeSync(2, `specimo import: ${m}\n`); process.exit(2); };
  // DSGN-318: the reference for a screen an agent rebuilds by hand. Local files only, so it needs no token.
  if (kind === 'screens' && io.reference && !io.native) {
    if (!io['base-url']) fail('where does your app run? Pass --base-url http://localhost:3000.');
    const { captureReference, parseRouteArg } = await import('../src/capture.js');
    const routes = (io.route ?? []).map((x) => { const { route, key } = parseRouteArg(x); return { route, ...(key ? { key } : {}) }; });
    if (!routes.length) fail('pass at least one --route (e.g. --route / --route /events).');
    const vp = io.viewport === 'mobile' ? { width: 390, height: 844 } : /^\d+x\d+$/.test(io.viewport ?? '') ? { width: +io.viewport.split('x')[0], height: +io.viewport.split('x')[1] } : { width: 1280, height: 800 };
    let r;
    try { r = await captureReference({ baseURL: io['base-url'], routes, dir: io.reference, viewport: vp, storageState: io['storage-state'], hide: io.hide ?? [], allowStatus: (io['allow-status'] ?? []).map(Number).filter((n) => n >= 400 && n < 600), log: io.json ? undefined : (s) => fs.writeSync(1, s + '\n') }); }
    catch (e) { fail(e.message.split('\n')[0]); }
    const out = io.json ? JSON.stringify(r, null, 2) : `Reference for ${r.files.length} screen${r.files.length === 1 ? '' : 's'} at ${vp.width} px in ${io.reference}. Nothing was sent to Specimo.`;
    process.stdout.write(out + '\n', () => process.exit(r.files.length && !r.problems.length ? 0 : 1));
    await new Promise(() => {});
  }
  const cfgF = (() => { for (let d = process.cwd(); ; d = path.dirname(d)) { const f = path.join(d, '.specimo.json'); if (fs.existsSync(f)) return f; if (path.dirname(d) === d) return null; } })();
  const c = cfgF ? JSON.parse(fs.readFileSync(cfgF, 'utf8')) : {};
  const api = (io.api || process.env.SPECIMO_API || c.api || DEFAULT_API).replace(/\/+$/, '');
  const tok = io.token || process.env.SPECIMO_TOKEN || (() => { try { return JSON.parse(fs.readFileSync(CRED_FILE, 'utf8'))?.[api]?.token; } catch { return null; } })();
  if (!tok) fail('no token. Set SPECIMO_TOKEN or run `specimo login`.');
  // DSGN-316: specimo.components.json maps the app's own ids to components and says where components live in code.
  // Optional, but a file that is there and wrong stops the import before anything is uploaded.
  const { readComponentsFile, COMPONENTS_FILE } = await import('../src/components-file.js');
  const { importMappings, identityLine, provenanceLine } = await import('../src/import-mappings.js');
  const cfPath = io['components-file'] ?? COMPONENTS_FILE;
  let componentsFile = null;
  try { componentsFile = readComponentsFile(cfPath); } catch (e) { fail(e.message); }
  if (!componentsFile && io['components-file']) fail(`${cfPath}: no such file`);
  if (kind === 'mappings') {
    if (!componentsFile) fail(`no ${COMPONENTS_FILE} here. Create one with a "code" section, or pass --components-file <path>.`);
    let r;
    try { r = await importMappings({ file: componentsFile, api, token: tok, dryRun: !!io['dry-run'], source: io.source ?? path.basename(process.cwd()), userAgent: `specimo-check/${VERSION}` }); }
    catch (e) { fail(e.message.split('\n')[0]); }
    if (!r.plan && r.error) fail(`${cfPath}: ${r.error}`);
    const m = r.plan?.mappings ?? { propose: [], unchanged: [], unknown: [] };
    const show = (ids) => ids.map((id) => id.replace(/^(.*)\|(.*)$/, '$1 ($2)')).join(', ');
    const out = io.json ? JSON.stringify(r, null, 2) : [
      r.error && `✗ ${r.error}`,
      `${r.applied ? 'Imported' : 'Plan (dry run, nothing written)'} · code mappings`,
      `  ${m.propose.length} proposed${m.propose.length ? `: ${show(m.propose)}` : ''}${m.unchanged.length ? ` · ${m.unchanged.length} unchanged` : ''}`,
      m.unknown.length && `  ✗ no such component in Specimo: ${show(m.unknown)}. Import the component first, or fix the key.`,
      r.applied && m.propose.length && '  Proposals wait for a person in Specimo → Design system → Code. Exports use a mapping once it is approved.',
    ].filter(Boolean).join('\n');
    process.stdout.write(out + '\n', () => process.exit(r.applied || (io['dry-run'] && r.plan) ? 0 : 1));
    await new Promise(() => {});
  }
  if (io.native) {
    // Native apps (DSGN-256): the snapshots your iOS/Android/React Native Specimo tests wrote become screens.
    if (!['ios', 'android'].includes(io.native)) fail('--native takes ios or android');
    const { importNative } = await import('../src/native-import.js');
    let r;
    try { r = await importNative({ componentsFile, components: kind === 'components', dir: io.snapshots ?? c.check?.native?.snapshots ?? 'specimo-snapshots', platform: io.native, screens: io.screen, api, token: tok, dryRun: !!io['dry-run'], source: io.source ?? path.basename(process.cwd()), userAgent: `specimo-check/${VERSION}`, log: io.json ? undefined : (s) => fs.writeSync(1, s + '\n') }); }
    catch (e) { fail(e.message.split('\n')[0]); }
    const p = r.plan;
    const out = io.json ? JSON.stringify(r, null, 2) : [r.error && `✗ ${r.error}`, p && `${r.applied ? 'Imported' : 'Plan (dry run, nothing written)'} · ${io.native}`, p && (kind === 'components' ? `  components: ${['create', 'update', 'unchanged'].filter((k) => p.components[k].length).map((k) => `${p.components[k].length} ${k}`).join(', ') || 'none'}` : `  screens: ${['create', 'version', 'unchanged'].filter((k) => p.screens[k].length).map((k) => `${p.screens[k].length} ${k === 'version' ? 'new version' : k}`).join(', ') || 'none'}`), ...(p?.blocked ?? []).map((b) => `  ✗ ${b.screen}: ${b.nextSteps.join(' ')}`), r.report && `  values: ${r.report.exact} matched a token, ${r.report.near.length} close to one, ${r.report.unmatched.length} without a token`, identityLine(r.identity) && `  ${identityLine(r.identity)}`, provenanceLine(r.provenance) && `  ${provenanceLine(r.provenance)}`].filter(Boolean).join('\n');
    process.stdout.write(out + '\n', () => process.exit(r.applied || (io['dry-run'] && p && !p.blocked.length && !(p.routeConflicts ?? []).length) ? 0 : 1));
    await new Promise(() => {});
  }
  const baseURL = io['base-url'] || c.check?.baseURL;
  if (!baseURL) fail('where does your app run? Pass --base-url http://localhost:3000.');
  const { parseRouteArg } = await import('../src/capture.js');
  const routes = (io.route ?? []).map((r) => { const { route, key } = parseRouteArg(r); return { route, ...(key ? { key } : {}) }; });
  if (!routes.length) fail('pass at least one --route (e.g. --route / --route /events).');
  const vp = io.viewport === 'mobile' ? { width: 390, height: 844 } : /^\d+x\d+$/.test(io.viewport ?? '') ? { width: +io.viewport.split('x')[0], height: +io.viewport.split('x')[1] } : { width: 1280, height: 800 };
  const { importScreens, importComponents } = await import('../src/capture.js');
  const componentSelectors = Object.fromEntries((io.component ?? []).map((c) => { const i = c.indexOf('='); return i > 0 ? [c.slice(0, i), c.slice(i + 1)] : [c, `.${c}`]; }));
  let r;
  try { r = kind === 'components' ? await importComponents({ componentsFile, baseURL, routes: routes.map((x) => x.route), components: componentSelectors, viewport: vp, storageState: io['storage-state'], api, token: tok, platform: io.platform, dryRun: !!io['dry-run'], source: io.source ?? path.basename(process.cwd()), userAgent: `specimo-check/${VERSION}`, log: io.json ? undefined : (s) => fs.writeSync(1, s + '\n') }) : await importScreens({ componentsFile, platform: io.platform, hide: io.hide ?? [], allowStatus: (io['allow-status'] ?? []).map(Number).filter((n) => n >= 400 && n < 600), baseURL, routes, viewport: vp, storageState: io['storage-state'], api, token: tok, dryRun: !!io['dry-run'], source: io.source ?? path.basename(process.cwd()), userAgent: `specimo-check/${VERSION}`, log: io.json ? undefined : (s) => fs.writeSync(1, s + '\n') }); }
  catch (e) { fail(e.message.split('\n')[0]); }
  if (io.json) { process.stdout.write(JSON.stringify(r, null, 2) + '\n', () => process.exit(r.applied || (io['dry-run'] && r.plan) ? 0 : 1)); await new Promise(() => {}); }
  const p = r.plan;
  const lines = [];
  if (r.error) lines.push(`✗ ${r.error}`);
  if (p) {
    lines.push(`${r.applied ? 'Imported' : 'Plan (dry run, nothing written)'} · web`);
    const n = (k) => p.screens[k].length;
    if (kind === 'components') lines.push(`  components: ${['create', 'update', 'unchanged'].filter((k) => p.components[k].length).map((k) => `${p.components[k].length} ${k}`).join(', ') || 'none'}`);
    else lines.push(`  screens: ${[n('create') && `${n('create')} create`, n('version') && `${n('version')} new version`, n('unchanged') && `${n('unchanged')} unchanged`].filter(Boolean).join(', ') || 'none'}`);
    for (const b of p.blocked) lines.push(`  ✗ ${b.screen}: ${b.nextSteps.join(' ')}`);
    for (const c of p.routeConflicts ?? []) lines.push(`  ✗ ${c.screen}: route ${c.route || '(none)'} is already used by ${c.usedBy}`);
  }
  if (p?.stylesheet) lines.push(`  app stylesheet: ${p.stylesheet.status === 'new' ? 'new' : 'unchanged'} (${Math.round(p.stylesheet.bytes / 1024)} KB)${r.assets ? `, ${r.assets} font and image file(s)` : ''}`);
  const bt = p?.stylesheet?.tokens;
  if (bt && (bt.matched.length || bt.same.length || bt.unmatched.length)) {
    lines.push(`  app variables: ${bt.matched.length + bt.same.length} linked to tokens, ${bt.unmatched.length} without a token`);
    for (const m of bt.matched.slice(0, 10)) lines.push(`    ${m.variable} → ${m.token}`);
    if (bt.unmatched.length) lines.push(`    no token: ${bt.unmatched.slice(0, 8).map((u) => `${u.variable} ${u.value}`).join(', ')}${bt.unmatched.length > 8 ? ', …' : ''}`);
  }
  if (r.skipped?.length) lines.push(`  ${r.skipped.length} file(s) couldn't be fetched (e.g. ${r.skipped[0]})`);
  if (r.report && !p?.stylesheet) lines.push(`  values: ${r.report.exact} matched a token, ${r.report.near.length} close to one, ${r.report.unmatched.length} without a token${r.report.unmatched.length ? ` (e.g. ${r.report.unmatched.slice(0, 3).map((u) => `${u.property} ${u.value}`).join(', ')})` : ''}`);
  if (identityLine(r.identity)) lines.push(`  ${identityLine(r.identity)}`);
  if (provenanceLine(r.provenance)) lines.push(`  ${provenanceLine(r.provenance)}`);
  if (r.problems?.length) lines.push(`  ${r.problems.length} route(s) couldn't be captured`);
  if (r.applied) lines.push(kind === 'components' ? '  Components wait in Specimo → Design system → Import review. Then import screens: they reference these components.' : (p?.stylesheet ? '  Screens are drafts captured from your app with its own CSS: review them in Specimo. To rebuild one with your design system, use "Rebuild with the design system" on the screen.' : '  Screens are drafts: review them in Specimo. Values without a token stay as they are; add tokens and re-import to map them.'));
  process.stdout.write(lines.join('\n') + '\n', () => process.exit(r.applied || (io['dry-run'] && p && !p.blocked.length && !(p.routeConflicts ?? []).length) ? 0 : 1));
  await new Promise(() => {});
}

// `specimo-check lint screen <key> | --html file [--css file]` (DSGN-318): which platforms a screen exports to exactly.
if (process.argv[2] === 'lint' && process.argv[3] === 'screen') {
  const { values: lo, positionals } = parseArgs({ args: process.argv.slice(4), allowPositionals: true, options: { json: { type: 'boolean' }, version: { type: 'string' }, html: { type: 'string' }, css: { type: 'string' }, token: { type: 'string' }, api: { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
  if (lo.help) { process.stdout.write('Usage: specimo lint screen <key> [--version n|latest|approved] [--json]\n       specimo lint screen --html file [--css file] [--json]\n  Checks a screen against the portable profile: which of web, React Native, iOS and Android it exports to exactly,\n  and what is in the way. Saves nothing. Exit 1 when a finding hits a platform the project ships on.\n'); process.exit(0); }
  const cfgF = (() => { for (let d = process.cwd(); ; d = path.dirname(d)) { const f = path.join(d, '.specimo.json'); if (fs.existsSync(f)) return f; if (path.dirname(d) === d) return null; } })();
  const c = cfgF ? JSON.parse(fs.readFileSync(cfgF, 'utf8')) : {};
  const api = (lo.api || process.env.SPECIMO_API || c.api || DEFAULT_API).replace(/\/+$/, '');
  const tok = lo.token || process.env.SPECIMO_TOKEN || (() => { try { return JSON.parse(fs.readFileSync(CRED_FILE, 'utf8'))?.[api]?.token; } catch { return null; } })();
  const fail = (m) => { fs.writeSync(2, `specimo lint: ${m}\n`); process.exit(2); };
  if (!tok) fail('no token. Set SPECIMO_TOKEN or run `specimo login`.');
  if (!positionals[0] && !lo.html) fail('give a screen key, or --html <file> (with --css <file>).');
  const { lintScreen, lintScreenLines, lintScreenExit } = await import('../src/lint-screen.js');
  let r;
  try { r = await lintScreen({ api, token: tok, userAgent: `specimo-check/${VERSION}`, screen: positionals[0], version: lo.version, html: lo.html, css: lo.css }); } catch (e) { fail(e.message); }
  process.stdout.write((lo.json ? JSON.stringify(r, null, 2) : lintScreenLines(r).join('\n')) + '\n', () => process.exit(lintScreenExit(r)));
  await new Promise(() => {});
}

// `specimo-check lint [tokens] [paths…]` (DSGN-196): hard-coded values that should be design tokens. No browser needed.
if (process.argv[2] === 'lint') {
  const { values: lo, positionals } = parseArgs({ args: process.argv.slice(3), allowPositionals: true, options: { json: { type: 'boolean' }, warn: { type: 'boolean' }, token: { type: 'string' }, api: { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
  if (lo.help) { process.stdout.write('Usage: specimo lint tokens [paths…] [--json] [--warn]\n  Finds hard-coded colours and sizes that should be design tokens (default path: src): CSS/JS/TS, React Native styles, Swift, Kotlin/Compose and Android layout XML.\n  Exit codes: 0 clean (or --warn) · 1 findings · 2 setup problem. Ignore a line with specimo-ignore.\n'); process.exit(0); }
  const paths = positionals.filter((p) => p !== 'tokens');
  const cfgF = (() => { for (let d = process.cwd(); ; d = path.dirname(d)) { const f = path.join(d, '.specimo.json'); if (fs.existsSync(f)) return f; if (path.dirname(d) === d) return null; } })();
  const c = cfgF ? JSON.parse(fs.readFileSync(cfgF, 'utf8')) : {};
  const api = (lo.api || process.env.SPECIMO_API || c.api || DEFAULT_API).replace(/\/+$/, '');
  const tok = lo.token || process.env.SPECIMO_TOKEN || (() => { try { return JSON.parse(fs.readFileSync(CRED_FILE, 'utf8'))?.[api]?.token; } catch { return null; } })();
  const fail = (m) => { fs.writeSync(2, `specimo lint: ${m}\n`); process.exit(2); };
  if (!tok) fail('no token. Set SPECIMO_TOKEN or run `specimo login`.');
  const h = { authorization: `Bearer ${tok}`, 'user-agent': `specimo-check/${VERSION}` };
  let tokens;
  try {
    const w = await fetch(`${api}/api/v1/whoami`, { headers: h });
    if (!w.ok) fail(w.status === 401 ? 'the token was rejected.' : `Specimo answered ${w.status}.`);
    const { projectId } = await w.json();
    const b = await fetch(`${api}/api/v1/projects/${projectId}/parity/bundle?version=latest&screens=%20`, { headers: h });
    if (!b.ok) fail(`couldn't load the design tokens (${b.status}).`);
    tokens = (await b.json()).tokens;
  } catch (e) { fail(`cannot reach ${api}: ${e.message}`); }
  const r = lintPaths(paths.length ? paths : ['src'], tokens);
  const out = lo.json ? `${JSON.stringify(r, null, 2)}\n` : `${r.findings.map((f) => `${f.file}:${f.line}:${f.col}  ${f.message}`).join('\n')}${r.findings.length ? '\n\n' : ''}${r.findings.length} hard-coded value${r.findings.length === 1 ? '' : 's'} in ${r.files} file${r.files === 1 ? '' : 's'}${r.findings.filter((f) => f.exact).length ? ` (${r.findings.filter((f) => f.exact).length} equal a token: use its variable)` : ''}.\n`;
  const code = r.findings.length && !lo.warn ? 1 : 0;
  process.stdout.write(out, () => process.exit(code));
  await new Promise(() => {});
}

const { values: opt } = parseArgs({
  allowPositionals: true,
  options: {
    'base-url': { type: 'string' }, screen: { type: 'string', multiple: true }, viewport: { type: 'string', multiple: true }, hide: { type: 'string', multiple: true }, theme: { type: 'string', multiple: true },
    version: { type: 'string' }, affected: { type: 'boolean' }, base: { type: 'string' }, all: { type: 'boolean' }, native: { type: 'string' }, snapshots: { type: 'string' }, locale: { type: 'string', multiple: true }, workers: { type: 'string' }, shard: { type: 'string' }, 'shard-group': { type: 'string' }, 'bundle-cache': { type: 'string' }, out: { type: 'string' }, 'no-upload': { type: 'boolean' }, json: { type: 'boolean' }, token: { type: 'string' }, api: { type: 'string' },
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
if (opt.native && !['ios', 'android'].includes(opt.native)) die('--native takes ios or android');
const snapshots = opt.native ? undefined : opt.snapshots ?? check.snapshots;
if (!baseURL && !opt.native && !snapshots) die('where does your app run? Pass --base-url http://localhost:3000 or set check.baseURL in .specimo.json, or pass --snapshots <dir> with what your Playwright tests captured.');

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
// DSGN-205: sharding and parallel workers.
let shard;
if (opt.shard) {
  const m = /^(\d+)\/(\d+)$/.exec(opt.shard);
  if (!m || +m[1] < 1 || +m[1] > +m[2] || +m[2] > 64) die('--shard takes i/n, e.g. --shard 2/4 (n ≤ 64)');
  const env = process.env;
  const group = opt['shard-group'] || (env.GITHUB_RUN_ID ? `gh-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT ?? 1}` : env.CI_PIPELINE_ID ? `gl-${env.CI_PIPELINE_ID}` : null);
  if (!group) die('--shard needs --shard-group <id> outside GitHub Actions and GitLab CI, so the shards can be merged into one run.');
  shard = { index: +m[1], total: +m[2], group: group.slice(0, 120) };
}
const cpus = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
const workers = Math.max(1, Math.min(16, Number(opt.workers ?? check.workers) || Math.min(4, Math.max(1, cpus - 1))));
// Plans that don't keep results in Specimo (Free) still get the full local report.
const canUpload = who.features?.storeRuns !== false;
if (!canUpload && !opt['no-upload'] && !opt.json) process.stdout.write('Note: results are not stored in Specimo on the Free plan; the full report is written locally. Upgrade to Pro to see runs on each screen\'s Shipped tab.\n');
const report = await runCheck({
  api,
  appUrl: who.appUrl,
  token,
  project: who.projectId,
  baseURL,
  screens: opt.screen ?? (!opt.all && Object.keys(screenConfig).length && check.only ? Object.keys(screenConfig) : undefined),
  workers,
  shard,
  componentConfig: check.components,
  adapterConfig: check.adapters,
  locales: opt.locale ?? check.locales,
  native: opt.native ? { platform: opt.native, dir: path.resolve(opt.snapshots ?? check.native?.snapshots ?? 'specimo-snapshots') } : undefined,
  snapshots: snapshots ? path.resolve(snapshots) : undefined,
  localePath: check.localePath,
  bundleCache: opt['bundle-cache'] ?? check.bundleCache,
  viewports: opt.viewport ?? check.viewports,
  hide: opt.hide ?? check.hide,
  themes: opt.theme ?? check.themes,
  checks: check.checks,
  screenConfig,
  configDir: cfgFile ? path.dirname(cfgFile) : process.cwd(),
  version: opt.version,
  upload: !opt['no-upload'] && canUpload,
  outDir: opt.out ?? check.out ?? 'specimo-report',
  readyTimeoutMs: check.readyTimeoutMs,
  affected: !opt.all && (opt.affected || check.affected?.enabled) ? (() => {
    const env = process.env;
    const base = opt.base || check.affected?.base || (env.GITHUB_BASE_REF ? `origin/${env.GITHUB_BASE_REF}` : env.CI_MERGE_REQUEST_TARGET_BRANCH_NAME ? `origin/${env.CI_MERGE_REQUEST_TARGET_BRANCH_NAME}` : 'origin/main');
    return { ...gitChanges(base, cfgFile ? path.dirname(cfgFile) : process.cwd()), prText: prTextFromEnv(env, (f) => fs.readFileSync(f, 'utf8')), config: check.affected ?? {} };
  })() : undefined,
  runnerVersion: VERSION,
  userAgent: `specimo-check/${VERSION}`,
  log: opt.json ? () => undefined : (s) => process.stdout.write(`${s}\n`),
});
// Exit only once stdout is flushed: a pipe (CI, `| jq`) would otherwise get a truncated report.
const text = opt.json ? `${JSON.stringify({ ...report, markdown: undefined, logText: undefined }, null, 2)}\n` : `\n${report.logText ?? report.markdown}\n`;
process.exitCode = report.exitCode;
process.stdout.write(text, () => process.exit(report.exitCode));
