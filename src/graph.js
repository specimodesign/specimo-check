/**
 * Import graph for `--affected` (DSGN-213): which files import which, so a change to a shared file (Button.tsx) selects
 * only the screens whose route files reach it. Static and dependency-free: no bundler, no TypeScript compiler.
 *
 * Edges: `import … from`, `import '…'`, `export … from`, `require('…')`, `import('literal')`, CSS/SCSS/Less `@import`,
 * `@use`, `@forward`. Resolution: relative paths, tsconfig/jsconfig `compilerOptions.paths` + `baseUrl`, package.json
 * `imports` (#aliases), extensions and index files. Bare package names are external and ignored.
 *
 * Anything we can't be sure of is reported, never guessed: local-looking imports that don't resolve make the graph
 * incomplete, and the caller falls back to a full run with the reason.
 */
import fs from 'node:fs';
import path from 'node:path';

export const GRAPH_EXTS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.vue', '.svelte', '.astro', '.css', '.scss', '.sass', '.less'];
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', '.nuxt', '.svelte-kit', '.astro', '.turbo', '.cache', 'coverage', 'specimo-report', '.vercel', '.output', 'vendor']);
const RESOLVE_EXTS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.vue', '.svelte', '.astro', '.json', '.css', '.scss', '.sass', '.less'];
const STYLE_EXTS = new Set(['.css', '.scss', '.sass', '.less']);

const RE_JS = [
  /\bimport\s+(?:type\s+)?(?:[\w*{}\s,$]+?\s+from\s+)?["']([^"'\n]+)["']/g,
  /\bexport\s+(?:type\s+)?(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})\s+from\s+["']([^"'\n]+)["']/g,
  /\brequire\(\s*["']([^"'\n]+)["']\s*\)/g,
  /\bimport\(\s*["']([^"'\n]+)["']\s*\)/g,
];
const RE_CSS = [/@(?:import|use|forward)\s+(?:url\()?\s*["']?([^"')\s;]+)["']?\)?/g];

/** Import specifiers in one file's source (comments removed first, so commented-out imports don't count). */
export function importsOf(source, ext) {
  const style = STYLE_EXTS.has(ext);
  const text = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(style ? /(^|[^:])\/\/[^\n]*/g : /(^|[^:"'`])\/\/[^\n]*/g, '$1');
  const out = new Set();
  for (const re of style ? RE_CSS : RE_JS) for (const m of text.matchAll(re)) out.add(m[1]);
  // Vue/Svelte/Astro <style> blocks can @import too.
  if (!style && /\.(vue|svelte|astro)$/.test(ext)) for (const re of RE_CSS) for (const m of text.matchAll(re)) out.add(m[1]);
  return [...out].filter((s) => s && !/^(https?:|data:|node:)/.test(s));
}

function readJsonLoose(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return JSON.parse(raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"])\/\/[^\n]*/g, '$1').replace(/,\s*([}\]])/g, '$1'));
  } catch {
    return null;
  }
}

/** Path aliases from tsconfig.json / jsconfig.json (following one `extends`) and package.json `imports`. */
export function loadAliases(root) {
  const aliases = [];
  for (const name of ['tsconfig.json', 'jsconfig.json']) {
    let cfg = readJsonLoose(path.join(root, name));
    let base = root;
    if (cfg?.extends && typeof cfg.extends === 'string' && cfg.extends.startsWith('.')) {
      const parentFile = path.resolve(root, cfg.extends.endsWith('.json') ? cfg.extends : `${cfg.extends}.json`);
      const parent = readJsonLoose(parentFile);
      if (parent?.compilerOptions) cfg = { ...cfg, compilerOptions: { ...parent.compilerOptions, ...cfg.compilerOptions } };
      if (!cfg.compilerOptions?.baseUrl && parent?.compilerOptions?.baseUrl) base = path.dirname(parentFile);
    }
    const co = cfg?.compilerOptions;
    if (!co) continue;
    const baseUrl = path.resolve(base, co.baseUrl ?? '.');
    for (const [pattern, targets] of Object.entries(co.paths ?? {})) aliases.push({ pattern, targets: targets.map((t) => path.resolve(baseUrl, t)) });
    if (co.baseUrl) aliases.push({ pattern: '*', targets: [path.join(baseUrl, '*')], baseUrlOnly: true });
  }
  const pkg = readJsonLoose(path.join(root, 'package.json'));
  for (const [pattern, target] of Object.entries(pkg?.imports ?? {})) {
    const t = typeof target === 'string' ? target : target?.default ?? target?.import ?? Object.values(target ?? {}).find((v) => typeof v === 'string');
    if (typeof t === 'string') aliases.push({ pattern, targets: [path.resolve(root, t)] });
  }
  return aliases;
}

/** Local-looking specifiers we must resolve to trust the graph (bare package names are external). */
const looksLocal = (spec, aliases) => spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('#') || /^[~@]\//.test(spec) || aliases.some((a) => !a.baseUrlOnly && matchAlias(a.pattern, spec) !== null);

function matchAlias(pattern, spec) {
  if (!pattern.includes('*')) return pattern === spec ? '' : null;
  const [pre, post] = pattern.split('*');
  return spec.startsWith(pre) && spec.endsWith(post) && spec.length >= pre.length + post.length ? spec.slice(pre.length, spec.length - post.length) : null;
}

function tryFile(base, exists) {
  if (exists(base)) return base;
  for (const e of RESOLVE_EXTS) if (exists(base + e)) return base + e;
  // TS projects import "./x.js" for x.ts.
  const m = base.match(/^(.*)\.(m|c)?js$/);
  if (m) for (const e of ['.ts', '.tsx', '.mts', '.cts']) if (exists(m[1] + e)) return m[1] + e;
  for (const e of RESOLVE_EXTS) if (exists(path.join(base, `index${e}`))) return path.join(base, `index${e}`);
  // SCSS partials: @use "colors" → _colors.scss
  const dir = path.dirname(base);
  const name = path.basename(base);
  for (const e of ['.scss', '.sass']) if (exists(path.join(dir, `_${name}${e}`))) return path.join(dir, `_${name}${e}`);
  return null;
}

/**
 * Resolves one specifier from `fromFile`. Returns an absolute path, `'external'` for package imports, or null when a
 * local-looking import doesn't resolve.
 */
export function resolveSpec(spec, fromFile, { root, aliases, exists }) {
  const clean = spec.split('?')[0].replace(/^~(?=[^/])/, ''); // ?raw/?inline suffixes; SCSS "~pkg"
  if (clean.startsWith('.')) return tryFile(path.resolve(path.dirname(fromFile), clean), exists);
  if (clean.startsWith('/')) return tryFile(path.join(root, clean), exists);
  // Sass and Less resolve a bare name next to the importing file first (@use 'colors' → ./_colors.scss).
  if (STYLE_EXTS.has(path.extname(fromFile))) { const near = tryFile(path.resolve(path.dirname(fromFile), clean), exists); if (near) return near; }
  for (const a of aliases) {
    const star = matchAlias(a.pattern, clean);
    if (star === null) continue;
    for (const t of a.targets) {
      const hit = tryFile(t.replace('*', star), exists);
      if (hit) return hit;
    }
    if (!a.baseUrlOnly) return null;
  }
  return looksLocal(clean, aliases) ? null : 'external';
}

function walk(root, maxFiles) {
  const files = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.name.startsWith('.') && e.name !== '.storybook') { if (e.isDirectory()) continue; }
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) stack.push(p); }
      else if (GRAPH_EXTS.includes(path.extname(e.name))) {
        files.push(p);
        if (files.length > maxFiles) return { files, tooBig: true };
      }
    }
  }
  return { files, tooBig: false };
}

/**
 * Builds the graph for `root`. Paths in the result are relative to root, with forward slashes.
 * @returns {{ files: Set<string>, importers: Map<string, Set<string>>, unresolved: { from: string, spec: string }[], tooBig: boolean, ms: number }}
 */
export function buildImportGraph(root, { maxFiles = 20_000, cacheFile } = {}) {
  const t0 = Date.now();
  const rel = (p) => path.relative(root, p).split(path.sep).join('/');
  const { files, tooBig } = walk(root, maxFiles);
  if (tooBig) return { files: new Set(), importers: new Map(), unresolved: [], tooBig: true, ms: Date.now() - t0 };
  const set = new Set(files);
  const existsCache = new Map();
  const exists = (p) => {
    if (set.has(p)) return true;
    if (existsCache.has(p)) return existsCache.get(p);
    let ok = false;
    try { ok = fs.statSync(p).isFile(); } catch { ok = false; }
    existsCache.set(p, ok);
    return ok;
  };
  let cache = {};
  if (cacheFile) try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { cache = {}; }
  const nextCache = {};
  const aliases = loadAliases(root);
  const importers = new Map();
  const unresolved = [];
  for (const f of files) {
    const r = rel(f);
    let st;
    try { st = fs.statSync(f); } catch { continue; }
    const key = `${st.mtimeMs}:${st.size}`;
    const specs = cache[r]?.k === key ? cache[r].s : importsOf(fs.readFileSync(f, 'utf8'), path.extname(f));
    nextCache[r] = { k: key, s: specs };
    for (const spec of specs) {
      const hit = resolveSpec(spec, f, { root, aliases, exists });
      if (hit === 'external') continue;
      if (!hit) { unresolved.push({ from: r, spec }); continue; }
      const to = rel(hit);
      if (!importers.has(to)) importers.set(to, new Set());
      importers.get(to).add(r);
    }
  }
  if (cacheFile) try { fs.mkdirSync(path.dirname(cacheFile), { recursive: true }); fs.writeFileSync(cacheFile, JSON.stringify(nextCache)); } catch { /* best effort */ }
  return { files: new Set(files.map(rel)), importers, unresolved, tooBig: false, ms: Date.now() - t0 };
}

/** Every file that imports `file`, directly or through others (cycles are fine: each file once). */
export function importersOf(graph, file, limit = 50_000) {
  const seen = new Set();
  const queue = [file];
  while (queue.length && seen.size < limit) {
    const cur = queue.shift();
    for (const imp of graph.importers.get(cur) ?? []) if (!seen.has(imp)) { seen.add(imp); queue.push(imp); }
  }
  return seen;
}
