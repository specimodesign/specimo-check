/**
 * Affected screens (DSGN-203): `specimo check --affected --base origin/main` checks only the screens a pull request can
 * have changed, and says why each one was picked. When it can't tell (a shared file, a global input, no git history),
 * it checks everything and prints the reason: a smaller run is never bought with a silent gap.
 *
 * A screen is affected when a changed file
 *   - matches `check.screens.<key>.paths` (globs, relative to the folder of .specimo.json),
 *   - is the screen's adapter,
 *   - is the route's own file (app/checkout/page.tsx, pages/checkout.tsx, routes/checkout/+page.svelte…),
 * or when the pull request names it (`design:<key>`), or its approved design changed after the base commit.
 */
import { execFileSync } from 'node:child_process';
import { importersOf } from './graph.js';
import path from 'node:path';

/** Inputs every screen depends on: a change here means a full run. Extend with `check.affected.global`. */
export const DEFAULT_GLOBAL = [
  '.specimo.json', 'package.json', 'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'bun.lock',
  '**/*.{woff,woff2,ttf,otf}',
  '**/{tailwind,postcss,next,vite,nuxt,svelte,astro,webpack}.config.*',
  '**/{tokens,theme,globals,global,variables,reset,base}.{css,scss,sass,less,ts,js,json}',
  '**/specimo-tokens*', '**/design-tokens*',
  '**/{layout,_app,_document,root,app}.{tsx,jsx,ts,js,vue,svelte,astro}',
  '**/+layout.svelte', '**/app.html', '**/index.html',
];
/** Files that can change what a screen looks like. Others (docs, tests, CI config…) never trigger a check. */
export const DEFAULT_UI = ['**/*.{css,scss,sass,less,ts,tsx,js,jsx,mjs,cjs,vue,svelte,astro,html,svg,png,jpg,jpeg,webp,gif}'];
export const DEFAULT_IGNORE = ['**/*.{test,spec}.*', '**/__tests__/**', '**/{e2e,test,tests,cypress,playwright}/**', '**/*.d.ts', '**/*.stories.*', '**/.storybook/**', '**/.github/**', 'specimo-report/**'];

/** Minimal glob → RegExp: `**`, `*`, `?`, `{a,b}`. A glob without a slash matches the file name in any folder. */
export function globToRegExp(glob) {
  let g = glob.replace(/^\.\//, '');
  if (!g.includes('/')) g = `**/${g}`;
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') {
      if (g[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const end = g.indexOf('}', i);
      if (end < 0) { re += '\\{'; continue; }
      re += `(?:${g.slice(i + 1, end).split(',').map((p) => p.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')).join('|')})`;
      i = end;
    } else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}
const anyMatch = (globs, file) => globs.some((g) => globToRegExp(g).test(file));

/** The route a file under app/, pages/, routes/ or views/ serves, or null. Dynamic segments become "*". */
export function routeOfFile(file) {
  const m = file.match(/(?:^|\/)(?:app|pages|routes|views|screens)\/(.*)$/);
  if (!m) return null;
  let rest = m[1].replace(/\.(tsx|jsx|ts|js|mjs|vue|svelte|astro|mdx|html)$/, '');
  rest = rest.split('/').filter((seg) => !/^\(.*\)$/.test(seg) && !seg.startsWith('@') && !seg.startsWith('_')).join('/');
  rest = rest.replace(/(?:^|\/)(?:page|index|\+page|\+page\.server|route|loading|error|template)$/, '');
  if (/(?:^|\/)(?:layout|\+layout)$/.test(rest)) return null; // shared by everything below it: handled as global
  return `/${rest.split('/').filter(Boolean).map((s) => (/^\[.*\]$|^:/.test(s) ? '*' : s)).join('/')}`;
}
const routeMatches = (fileRoute, route) => {
  const a = fileRoute.split('/').filter(Boolean);
  const b = String(route ?? '').split('?')[0].split('/').filter(Boolean);
  return a.length === b.length && a.every((s, i) => s === '*' || b[i].startsWith(':') || /^\[.*\]$/.test(b[i]) || s === b[i]);
};

/** `design:<key>` (and design:key@3) references in a pull request title and body. */
export function referencedKeys(text) {
  return [...new Set([...String(text ?? '').matchAll(/(?:^|[\s(,])design:([a-z0-9][a-z0-9._-]*)/gi)].map((m) => m[1].replace(/[.,]+$/, '').toLowerCase()))];
}

/**
 * Pure selection. `changed` are paths relative to the folder of .specimo.json (null = unknown).
 * @returns {{ mode: 'affected'|'full', reason?: string, base?: string, changed: number, screens: Record<string, string[]>, ignored: number }}
 */
export function selectAffected({ changed, error, base, baseDate, prText, screens, cfg = {}, affectedCfg = {}, routeOf = (s) => s.route, graph = null }) {
  const out = { mode: 'affected', base, changed: changed?.length ?? 0, screens: {}, ignored: 0 };
  const full = (reason) => ({ ...out, mode: 'full', reason, screens: Object.fromEntries(screens.map((s) => [s.key, ['full run']])) });
  if (!changed) return full(error ?? `couldn't list the files changed since ${base}`);
  const global = [...DEFAULT_GLOBAL, ...(affectedCfg.global ?? [])];
  const ui = affectedCfg.ui?.length ? affectedCfg.ui : DEFAULT_UI;
  const ignore = [...DEFAULT_IGNORE, ...(affectedCfg.ignore ?? [])];
  const add = (key, why) => { (out.screens[key] ??= []).includes(why) || out.screens[key].push(why); };
  const unowned = [];
  for (const file of changed) {
    if (anyMatch(global, file)) return full(`${file} affects every screen`);
    if (anyMatch(ignore, file) || !anyMatch(ui, file)) { out.ignored++; continue; }
    let owned = false;
    for (const s of screens) {
      const sc = cfg[s.key] ?? {};
      if (sc.paths?.length && anyMatch(sc.paths, file)) { add(s.key, `${file} matches check.screens.${s.key}.paths`); owned = true; }
      if (sc.adapter && path.posix.normalize(sc.adapter.replace(/^\.\//, '')) === file) { add(s.key, `its adapter ${file} changed`); owned = true; }
      const fr = routeOfFile(file);
      if (fr && routeOf(s) && routeMatches(fr, routeOf(s))) { add(s.key, `${file} serves ${routeOf(s)}`); owned = true; }
    }
    if (!owned) unowned.push(file);
  }
  // DSGN-213: with the import graph, a shared file selects the screens whose route files (or adapters, or paths) import
  // it, directly or through other files. An incomplete graph never narrows the run.
  if (unowned.length && graph) {
    if (graph.tooBig) return full(`the repository has too many files for the import graph (check.affected.graph); checked everything`);
    if (graph.unresolved.length) {
      const u = graph.unresolved[0];
      return full(`the import graph is incomplete: "${u.spec}" in ${u.from} doesn't resolve${graph.unresolved.length > 1 ? ` (and ${graph.unresolved.length - 1} more)` : ''}. Add the alias to tsconfig paths, or the file to check.affected.ignore`);
    }
    const rootsOf = new Map();
    const addRoot = (file, key) => { if (!rootsOf.has(file)) rootsOf.set(file, new Set()); rootsOf.get(file).add(key); };
    for (const f of graph.files) {
      const fr = routeOfFile(f);
      for (const s of screens) {
        const sc = cfg[s.key] ?? {};
        if (fr && routeOf(s) && routeMatches(fr, routeOf(s))) addRoot(f, s.key);
        if (sc.paths?.length && anyMatch(sc.paths, f)) addRoot(f, s.key);
        if (sc.adapter && path.posix.normalize(sc.adapter.replace(/^\.\//, '')) === f) addRoot(f, s.key);
      }
    }
    for (const file of [...unowned]) {
      let hit = false;
      for (const imp of importersOf(graph, file)) for (const key of rootsOf.get(imp) ?? []) { add(key, `${file} is imported by ${imp}`); hit = true; }
      if (hit) unowned.splice(unowned.indexOf(file), 1);
    }
    if (unowned.length) return full(`${unowned.slice(0, 3).join(', ')}${unowned.length > 3 ? ` and ${unowned.length - 3} more` : ''} ${unowned.length === 1 ? "isn't" : "aren't"} imported by any screen's route file. Add ${unowned.length === 1 ? 'it' : 'them'} to check.screens.<key>.paths, check.affected.global or check.affected.ignore`);
  }
  if (unowned.length) return full(`${unowned.slice(0, 3).join(', ')}${unowned.length > 3 ? ` and ${unowned.length - 3} more` : ''} ${unowned.length === 1 ? "doesn't" : "don't"} belong to a screen (shared code?). Add ${unowned.length === 1 ? 'it' : 'them'} to check.screens.<key>.paths, check.affected.global or check.affected.ignore`);
  for (const key of referencedKeys(prText)) if (screens.some((s) => s.key === key)) add(key, `the pull request names design:${key}`);
  if (baseDate) for (const s of screens) if (s.approvedAt && new Date(s.approvedAt) > new Date(baseDate)) add(s.key, `v${s.version} was approved after ${base}`);
  return out;
}

/** Changed files since the merge base with `base`, relative to `dir`, plus the base commit's date. Never throws. */
export function gitChanges(base, dir) {
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    const top = git('rev-parse', '--show-toplevel');
    const mb = git('merge-base', base, 'HEAD');
    const names = git('diff', '--name-only', '--no-renames', `${mb}...HEAD`).split('\n').filter(Boolean);
    const untrackedAndWorking = git('diff', '--name-only', 'HEAD').split('\n').filter(Boolean);
    const rel = path.relative(top, path.resolve(dir)).split(path.sep).join('/');
    const changed = [...new Set([...names, ...untrackedAndWorking])].map((f) => (rel ? (f.startsWith(`${rel}/`) ? f.slice(rel.length + 1) : null) : f)).filter((f) => f !== null);
    return { changed, baseDate: git('show', '-s', '--format=%cI', mb), base };
  } catch (e) {
    const msg = String(e.stderr || e.message).split('\n')[0];
    return { changed: null, base, error: `couldn't compare with ${base} (${msg || 'git failed'}); in CI, fetch the base branch (actions/checkout with fetch-depth: 0)` };
  }
}

/** Pull request title and body from the CI environment (GitHub event file, GitLab variables). */
export function prTextFromEnv(env, readFile) {
  try {
    if (env.GITHUB_EVENT_PATH) {
      const ev = JSON.parse(readFile(env.GITHUB_EVENT_PATH));
      if (ev.pull_request) return `${ev.pull_request.title ?? ''}\n${ev.pull_request.body ?? ''}`;
    }
  } catch { /* no event file */ }
  return [env.CI_MERGE_REQUEST_TITLE, env.CI_MERGE_REQUEST_DESCRIPTION].filter(Boolean).join('\n');
}
