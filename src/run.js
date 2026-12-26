/**
 * `specimo check` runner (DSGN-182, Tier 1). For each selected screen × viewport × theme: render the approved design
 * (signed reference URL from the bundle) and the app (baseURL + route) in the same Chromium with the same viewport,
 * scale, locale, timezone and reduced motion; compare elements and pixels; apply the policy; report and upload.
 * Never a silent pass: an unreachable app or a broken page is an infra error (exit 2).
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { collectInPage } from './collect.js';
import { compareSnapshots, worstSeverity, tokenDrift } from './compare.js';
import { pixelCompare, fullPageShot } from './pixel.js';
import { selectAffected } from './affected.js';
import { buildImportGraph } from './graph.js';
import { nativeA11yFindings } from './native-a11y.js';
import { estimateFontSize, prepareNativeElements, samplePalettesInPage } from './native-import.js';
import { readWebSnapshots } from './web-snapshot.js';
import { readNativeSnapshots, toEngineSnapshot, dominantColorsInPage, firstScreenful } from './native.js';
import { deltaE } from './compare.js';
import { renderMarkdown, renderAgentBlock, fixPromptFor } from './report.js';
import { FREEZE_CSS, settle, capturePage } from './page.js';
import { screenMarkers, verifyScreen } from './marker.js';
import { loadAdapter, scenariosOf, makeMock, fixtureFor } from './adapter.js';
import { a11yFindings, focusWalk, layoutStress, stressFindings } from './a11y.js';

export const VIEWPORTS = { desktop: { width: 1440, height: 900 }, tablet: { width: 768, height: 1024 }, mobile: { width: 390, height: 844 } };
export const DEFAULT_CHECKS = {
  parity: { severity: 'warning', maxDiffRatio: 0.02, pixelTolerance: 10 },
  coverage: { severity: 'warning' },
  /** DSGN-194: approved states (loading, empty, error…) that no scenario exercised. */
  states: { severity: 'warning' },
  /** DSGN-199: a dark theme in the design that wasn't checked; viewports the design targets but the run skipped. */
  themes: { severity: 'warning' },
  /** DSGN-195: axe-core on the app (regressions against the design called out) and lost accessible names. */
  accessibility: { severity: 'warning' },
  /** DSGN-196: colours and sizes in the app that match no design token and appear nowhere in the design. */
  tokens: { severity: 'warning' },
  /** DSGN-197: visible text vs the approved copy (static text; all text when an adapter feeds the design's data). */
  copy: { severity: 'off' },
  /** DSGN-198: design-system components the app replaced with its own markup. */
  components: { severity: 'warning' },
  /** DSGN-202: a screen pinned in .specimo.json has a newer approved version. */
  drift: { severity: 'warning' },
};
const SEVERITY_RANK = { info: 0, warning: 1, error: 2 };

/** Same key as the API (parity.service fingerprintOf): one finding of one scenario on one design version. */
export const fingerprintOf = (version, scenario, category, findingId) => `v${version ?? 0}|${[scenario.state, scenario.fixture ?? '', scenario.theme, scenario.viewport, ...(scenario.locale ? [scenario.locale] : [])].join('|')}|${category}|${findingId}`;

/** Findings a designer accepted in Specimo stay visible but count as info. */
export function applyWaivers(findings, waivers, screen, version, scenario, category) {
  const keys = new Set((waivers ?? []).filter((w) => w.screen === screen).map((w) => w.fingerprint));
  if (!keys.size) return findings;
  const whole = keys.has(fingerprintOf(version, scenario, category, '*'));
  return findings.map((f) => (whole || (f.id && keys.has(fingerprintOf(version, scenario, category, f.id))) ? { ...f, severity: 'info', accepted: true } : f));
}

/** Apply a check's policy severity to a finding: off drops it, warning caps errors at warning, error keeps them. */
/**
 * `raise`: categories whose findings are all alike (copy, components) take the configured severity, so `error` blocks;
 * elsewhere `error` keeps each finding's own severity and `warning` caps it.
 */
export function applyPolicy(findings, severity, raise = false) {
  if (severity === 'off') return [];
  return findings.map((f) => (severity === 'warning' && f.severity === 'error' ? { ...f, severity: 'warning' } : raise && severity === 'error' && f.severity === 'warning' ? { ...f, severity: 'error' } : f));
}
const UNIFORM = new Set(['copy', 'components']);

/**
 * DSGN-217: per-component overrides (`check.components.<key>.checks`, `.ignore` property globs) for findings on elements
 * the design marks as that component. Precedence: defaults ← component ← screen, raised to the project minimum; findings
 * without a component override keep the screen's policy.
 */
export function applyComponentPolicy(findings, checkKey, screenSeverity, ctx) {
  const comps = ctx.components ?? {};
  const raise = UNIFORM.has(checkKey);
  if (!Object.keys(comps).length) return applyPolicy(findings, screenSeverity, raise);
  const globRe = (g) => new RegExp(`^${g.replace(/[.+^$()|[\]\\{}]/g, '\\$&').replace(/\*/g, '.*')}$`);
  const out = [];
  for (const f of findings) {
    const c = f.component && comps[f.component];
    if (!c) { out.push(...applyPolicy([f], screenSeverity, raise)); continue; }
    if ((c.ignore ?? []).some((g) => globRe(g).test(f.property ?? ''))) continue;
    const sev = effectiveChecks(ctx.base ?? {}, ctx.minimum ?? {}, { ...(c.checks ?? {}), ...(ctx.screen ?? {}) })[checkKey]?.severity ?? screenSeverity;
    out.push(...applyPolicy([f], sev, raise));
  }
  return out;
}

const RANK = { off: 0, warning: 1, error: 2 };
/**
 * DSGN-200: effective checks = defaults ← repo config ← per-screen overrides, then raised to the project's minimum
 * severities (set in Specimo; nothing can go below them).
 */
export function effectiveChecks(base, minimum = {}, override = {}) {
  const out = mergeChecks({ ...base, ...Object.fromEntries(Object.entries(override).map(([k, v]) => [k, { ...(base[k] ?? {}), ...v }])) });
  for (const [k, min] of Object.entries(minimum)) {
    if (!out[k]) continue;
    if ((RANK[out[k].severity] ?? 0) < (RANK[min] ?? 0)) out[k] = { ...out[k], severity: min, raisedByProject: true };
  }
  return out;
}

export function mergeChecks(checks = {}) {
  const out = {};
  for (const k of new Set([...Object.keys(DEFAULT_CHECKS), ...Object.keys(checks)])) out[k] = { ...(DEFAULT_CHECKS[k] ?? {}), ...(checks[k] ?? {}) };
  return out;
}

/** 0 = nothing blocking, 1 = blocking findings, 2 = infrastructure / setup failure. */
export function exitCodeFor(results) {
  if (results.some((r) => r.category === 'infra' && r.severity === 'error')) return 2;
  if (results.some((r) => r.severity === 'error')) return 1;
  return 0;
}

/** Repository context from CI env or git. */
export function gitContext(env = process.env, cwd = process.cwd()) {
  const git = (...a) => {
    try {
      return execFileSync('git', a, { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || undefined;
    } catch {
      return undefined;
    }
  };
  let prNumber;
  const m = (env.GITHUB_REF ?? '').match(/^refs\/pull\/(\d+)\//);
  if (m) prNumber = Number(m[1]);
  else if (env.CI_MERGE_REQUEST_IID) prNumber = Number(env.CI_MERGE_REQUEST_IID);
  return {
    repo: env.GITHUB_REPOSITORY || env.CI_PROJECT_PATH || undefined,
    prNumber,
    commitSha: env.GITHUB_SHA || env.CI_COMMIT_SHA || git('rev-parse', 'HEAD'),
    branch: env.GITHUB_HEAD_REF || env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME || env.CI_COMMIT_REF_NAME || git('rev-parse', '--abbrev-ref', 'HEAD'),
  };
}

class Api {
  constructor(base, token, userAgent) {
    this.base = base.replace(/\/+$/, '');
    this.token = token;
    this.ua = userAgent;
  }
  async req(method, p, body) {
    let res;
    try {
      res = await fetch(`${this.base}${p}`, { method, headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json', 'user-agent': this.ua }, body: body ? JSON.stringify(body) : undefined });
    } catch (e) {
      throw new Error(`cannot reach ${this.base}: ${e.message}`);
    }
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = { message: text.slice(0, 200) };
    }
    if (!res.ok) throw Object.assign(new Error(`${method} ${p}: ${res.status} ${json.message ?? ''}`.trim()), { status: res.status });
    return json;
  }
}

function referenceUrl(screen, scenario, bundle) {
  const u = new URL(screen.reference.url);
  u.searchParams.set('state', scenario.state);
  u.searchParams.set('motion', 'reduce');
  if (scenario.fixture) u.searchParams.set('data', scenario.fixture);
  if (scenario.locale) u.searchParams.set('locale', scenario.locale);
  if (scenario.theme === 'dark') {
    u.searchParams.set('scheme', 'dark');
    const themeCol = (bundle.modes ?? []).find((c) => /^(theme|color|colour|scheme|mode)s?$/i.test(c.name) && c.modes.includes('dark'));
    if (themeCol) u.searchParams.set('modes', `${themeCol.name}:dark`);
  }
  return u.toString();
}

/**
 * @param {{ api: string, token: string, project: string, baseURL: string, screens?: string[], all?: boolean, viewports?: string[], themes?: string[],
 *   checks?: object, screenConfig?: Record<string, { route?: string, version?: number }>, version?: string, upload?: boolean, outDir?: string,
 *   snapshots?: string, readyTimeoutMs?: number, chromium?: any, log?: (s: string) => void, env?: Record<string,string|undefined>, userAgent?: string }} o
 */
export async function runCheck(o) {
  const log = o.log ?? ((s) => process.stdout.write(`${s}\n`));
  let checks = mergeChecks(o.checks);
  const api = new Api(o.api, o.token, o.userAgent ?? 'specimo-check');
  const startedAt = new Date();
  const results = [];
  const images = new Map(); // result index → { expected, actual, diff }
  const testedStates = {}; // screen → states actually exercised (DSGN-194)
  const screenOverrides = {}; // screen → .specimo.json check overrides (DSGN-200)
  let selection = null;
  const viewports = (o.viewports?.length ? o.viewports : ['desktop']).filter((v) => VIEWPORTS[v]);
  const themes = o.themes?.length ? o.themes : ['light'];
  const readyTimeout = o.readyTimeoutMs ?? 10000;
  const infraResult = (screen, message, scenario) => ({ screen, category: 'infra', severity: 'error', scenario, findings: [{ severity: 'error', message }] });
  const workers = Math.max(1, Math.min(16, Number(o.workers) || 1));
  const infra = (screen, message, extra = {}) => results.push({ screen, category: 'infra', severity: 'error', scenario: extra.scenario, findings: [{ severity: 'error', message }] });

  // 1. The approved design (one bundle per pinned version).
  const cfg = o.screenConfig ?? {};
  const pinned = new Map();
  for (const [k, v] of Object.entries(cfg)) if (v?.version) pinned.set(k, v.version);
  let bundle;
  // DSGN-205: shards and parallel jobs can share one bundle download (signed reference URLs last 6 hours).
  const bundleReq = async (url) => {
    if (!o.bundleCache) return api.req('GET', url);
    let cache = {};
    try { cache = JSON.parse(fs.readFileSync(o.bundleCache, 'utf8')); } catch { /* no cache yet */ }
    const hit = cache[url];
    if (hit && Date.parse(hit.expiresAt) - Date.now() > 30 * 60_000) return structuredClone(hit);
    const b = await api.req('GET', url);
    try { fs.mkdirSync(path.dirname(path.resolve(o.bundleCache)), { recursive: true }); fs.writeFileSync(o.bundleCache, JSON.stringify({ ...cache, [url]: b })); } catch { /* cache is best effort */ }
    return b;
  };
  try {
    const sel = o.screens?.length ? o.screens : null;
    const base = await bundleReq(`/api/v1/projects/${o.project}/parity/bundle?version=${encodeURIComponent(o.version ?? 'approved')}${sel ? `&screens=${encodeURIComponent(sel.filter((s) => !pinned.has(s)).join(','))}` : ''}`);
    bundle = base;
    for (const [k, v] of pinned) {
      if (sel && !sel.includes(k)) continue;
      const b = await bundleReq(`/api/v1/projects/${o.project}/parity/bundle?version=${v}&screens=${encodeURIComponent(k)}`);
      bundle.screens = [...bundle.screens.filter((s) => s.key !== k), ...b.screens];
      bundle.missing = [...bundle.missing.filter((m) => m.key !== k), ...b.missing];
    }
  } catch (e) {
    infra('*', `Couldn't load the approved design from Specimo: ${e.message}`);
    return finish();
  }

  // DSGN-200: the project's minimum policy applies to the whole run.
  checks = effectiveChecks(o.checks ?? {}, bundle.policy?.minimum ?? {});
  // DSGN-220: a locale dimension when asked for (--locale, check.locales: [..] or "all" = every locale in Strings).
  const wantLocales = o.locales === 'all' ? (bundle.locales ?? []).map((l) => l.locale) : Array.isArray(o.locales) ? o.locales : [];
  const unknownLocales = wantLocales.filter((l) => bundle.locales && !bundle.locales.some((x) => x.locale === l));
  if (unknownLocales.length) results.push({ screen: '*', category: 'coverage', severity: 'warning', findings: [{ severity: 'warning', message: `Locale${unknownLocales.length > 1 ? 's' : ''} ${unknownLocales.join(', ')} ${unknownLocales.length > 1 ? 'aren\'t' : 'isn\'t'} in the project's Strings, so the design shows its default copy there` }] });
  const locales = wantLocales.length ? wantLocales : [null];

  // DSGN-215/216: native apps — compare the platform helper's snapshots with the design rendered at the same size.
  if (o.native) {
    const { snapshots, errors } = readNativeSnapshots(o.native.dir, o.native.platform);
    for (const e of errors) infra('*', e);
    const chromium = o.chromium ?? (await import('playwright-core')).chromium;
    let browser;
    try {
      browser = await chromium.launch();
    } catch (e) {
      infra('*', `Couldn't start Chromium: ${e.message.split('\n')[0]}. Run \`npx playwright install chromium\`.`);
      return finish();
    }
    const tokenVars = (bundle.tokens ?? []).map((t) => t.cssVar);
    const want = o.screens?.length ? new Set(o.screens) : null;
    try {
      for (const snap of snapshots) {
        if (want && !want.has(snap.screen)) continue;
        const s = bundle.screens.find((x) => x.key === snap.screen);
        if (!s) {
          results.push({ screen: snap.screen, category: 'coverage', severity: 'warning', findings: [{ severity: 'warning', message: `${snap.file}: screen "${snap.screen}" has no approved design in Specimo to compare with` }] });
          continue;
        }
        const cks = cfg[s.key]?.checks ? effectiveChecks(o.checks ?? {}, bundle.policy?.minimum ?? {}, cfg[s.key].checks) : checks;
        const scenario = { state: snap.state ?? 'default', theme: snap.theme ?? 'light', viewport: `${snap.platform}-${snap.width}`, ...(snap.locale ? { locale: snap.locale } : {}), width: snap.width, height: snap.height };
        // Android sizes are fractional dp (e.g. 411.43 wide); browser viewports are whole pixels.
        const vw = Math.round(snap.width), vh = Math.round(snap.height);
        const ctx = await browser.newContext({ viewport: { width: vw, height: vh }, deviceScaleFactor: 1, locale: scenario.locale ?? 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce', colorScheme: scenario.theme === 'dark' ? 'dark' : 'light' });
        try {
          let design;
          try {
            const page = await ctx.newPage();
            const res = await page.goto(referenceUrl(s, scenario, bundle), { waitUntil: 'load', timeout: readyTimeout * 3 });
            if (res && res.status() >= 400) throw new Error(`The approved design answered HTTP ${res.status()}`);
            await page.addStyleTag({ content: FREEZE_CSS }).catch(() => undefined);
            await settle(page, readyTimeout);
            design = { snap: await page.evaluate(collectInPage, { tokenVars }), png: await fullPageShot(page, vw) };
            await page.close();
          } catch (e) {
            infra(s.key, `Couldn't render the approved design: ${e.message.split('\n')[0]}`, { scenario });
            continue;
          }
          (testedStates[s.key] ??= new Set()).add(scenario.state);
          // One screenful was captured: compare that much of the design, and say what was left out (below).
          const screenful = firstScreenful(design.snap, vh);
          const cmp = compareSnapshots({ design: screenful.snap, impl: toEngineSnapshot(snap), bundleTokens: bundle.tokens, tolerances: { sizePx: 4, sizeRatio: 0.06, ...(cks.parity.tolerances ?? {}) }, onlyKnownStyles: true, native: true, copy: cks.copy.severity === 'off' ? false : 'static', components: cks.components.severity !== 'off' });
          const visualFindings = cmp.findings.filter((f) => f.property !== 'specimo-id' && !f.category);
          let px = null;
          // Native snapshots carry no CSS: compare each control's dominant background colour in the two images instead.
          if (snap.png) {
            const controls = cmp.pairs.filter(({ design: d }) => ['button', 'link'].includes(d.role ?? '') && d.styles['background-color'] && !/rgba\(0, 0, 0, 0\)|transparent/.test(d.styles['background-color']));
            if (controls.length) {
              const cp = await ctx.newPage();
              try {
                const dc = await cp.evaluate(dominantColorsInPage, { png: design.png.toString('base64'), rects: controls.map(({ design: d }) => [d.rect.x, d.rect.y, d.rect.w, d.rect.h]) });
                const ic = await cp.evaluate(dominantColorsInPage, { png: snap.png.toString('base64'), rects: controls.map(({ impl: i }) => [i.rect.x, i.rect.y, i.rect.w, i.rect.h]) });
                controls.forEach(({ design: d }, k) => {
                  if (dc[k] && ic[k] && deltaE(dc[k], ic[k]) > 8) visualFindings.push({ id: `${d.id ?? d.name ?? k}|background-color`, element: d.name ? `${d.role} “${d.name}”` : d.role, property: 'background-color', expected: dc[k], actual: ic[k], severity: 'warning', message: `${d.role} “${d.name ?? ''}” background looks ${ic[k]} in the app, design ${dc[k]}` });
                });
              } finally {
                await cp.close().catch(() => undefined);
              }
            }
          }
          if (snap.png) {
            px = await pixelCompare(ctx, design.png, snap.png, { tolerance: cks.parity.pixelTolerance, maxHeight: vh });
            // Native text renders with the platform's font engine, so pixels never match the web render exactly: the diff is
            // evidence (images attached), a finding only when the team sets checks.parity.nativeMaxDiffRatio.
            const nMax = cks.parity.nativeMaxDiffRatio;
            if (nMax !== undefined && px.mismatchRatio > nMax) visualFindings.push({ id: `${s.key}|pixels`, element: 'page', property: 'pixels', expected: `≤ ${nMax * 100}%`, actual: `${Math.round(px.mismatchRatio * 1000) / 10}%`, severity: 'warning', message: `${Math.round(px.mismatchRatio * 1000) / 10}% of pixels differ (allowed ${nMax * 100}%)` });
          }
          // DSGN-284: design-system components the app rebuilt by hand (component roots carry id@component).
          if (cks.components.severity !== 'off') {
            const kf = applyWaivers(applyComponentPolicy(cmp.findings.filter((f) => f.category === 'components').map(({ category: _c, ...f }) => ({ ...f, message: f.message.replace(/\(use the mapped component, which carries data-specimo-component="([^"]+)"\)/, '(use the exported or mapped component: its identifier ends with @$1)') })), 'components', cks.components.severity, { components: o.componentConfig, base: o.checks ?? {}, minimum: bundle.policy?.minimum ?? {}, screen: cfg[s.key]?.checks }), bundle.waivers, s.key, s.version, scenario, 'components');
            if (kf.length) results.push({ screen: s.key, version: s.version, scenario, category: 'components', severity: worstSeverity(kf), findings: kf.slice(0, 200) });
          }
          if (cks.copy.severity !== 'off') {
            const cf = applyWaivers(applyPolicy(cmp.findings.filter((f) => f.category === 'copy').map(({ category: _c, ...f }) => f), cks.copy.severity, true), bundle.waivers, s.key, s.version, scenario, 'copy');
            if (cf.length) results.push({ screen: s.key, version: s.version, scenario, category: 'copy', severity: worstSeverity(cf), findings: cf });
          }
          if (cks.accessibility.severity !== 'off') {
            // DSGN-282: labels, touch targets, contrast (sampled from the screenshot) and reading order on the app itself.
            let palettes = [];
            if (snap.png) {
              const ap = await ctx.newPage();
              try {
                const rects = snap.elements.map((e) => e.frame ?? [0, 0, 0, 0]);
                palettes = await ap.evaluate(samplePalettesInPage, { png: snap.png.toString('base64'), rects, crops: rects.map(() => false), maxCropBytes: 0 });
              } catch { palettes = []; } finally { await ap.close().catch(() => undefined); }
            }
            const kept = new Set(prepareNativeElements(snap.elements).map((e) => snap.elements.find((x) => x.frame === e.frame && x.role === e.role)));
            const own = nativeA11yFindings(snap, palettes, (e) => (e.frame ? estimateFontSize(e.frame[3], e.frame[2], (e.text || e.label || '').length) : null), kept);
            const merged = [...cmp.findings.filter((f) => f.category === 'a11y').map(({ category: _c, ...f }) => f), ...own];
            const af = applyWaivers(applyPolicy(merged, cks.accessibility.severity), bundle.waivers, s.key, s.version, scenario, 'a11y');
            if (af.length) results.push({ screen: s.key, version: s.version, scenario, category: 'a11y', severity: worstSeverity(af), findings: af.slice(0, 200) });
          }
          if (cks.parity.severity !== 'off') {
            const vf = applyWaivers(applyPolicy(visualFindings, cks.parity.severity), bundle.waivers, s.key, s.version, scenario, 'visual');
            results.push({ screen: s.key, version: s.version, scenario, category: 'visual', severity: worstSeverity(vf), ...(px ? { mismatchRatio: px.mismatchRatio, threshold: cks.parity.maxDiffRatio } : {}), findings: vf.slice(0, 200) });
            if (px) images.set(results.length - 1, { expected: design.png, actual: snap.png, diff: px.diff });
          }
          const idHints = cmp.findings.filter((f) => f.property === 'specimo-id');
          if (screenful.below > 0 && cks.coverage.severity !== 'off') idHints.push({ id: `${s.key}|below-the-fold`, element: 'screen', property: 'below-the-fold', expected: 'checked', actual: 'not captured', severity: 'info', message: `${screenful.below} element(s) of the design are below the first screen and were not checked: the capture is one screenful. Capture the scrolled part as its own state to check it.` });
          if (idHints.length && cks.coverage.severity !== 'off') results.push({ screen: s.key, version: s.version, scenario, category: 'coverage', severity: 'info', findings: idHints.map((f) => ({ ...f, severity: 'info', message: f.message.replace('add data-specimo-id', 'add accessibilityIdentifier / testTag') })).slice(0, 200) });
        } finally {
          await ctx.close().catch(() => undefined);
        }
        log(`  ${s.key} · ${scenario.state} · ${scenario.viewport} · ${scenario.theme}${scenario.locale ? ` · ${scenario.locale}` : ''}: ${describe(results.filter((r) => r.screen === s.key && r.scenario?.viewport === scenario.viewport && r.scenario?.state === scenario.state && r.scenario?.theme === scenario.theme && r.scenario?.locale === scenario.locale))}`);
      }
    } finally {
      await browser.close().catch(() => undefined);
    }
    return finish();
  }

  // 2. Which screens: explicit list, else every screen with a route (from Specimo or .specimo.json).
  const routeOf = (s) => cfg[s.key]?.route ?? s.route;
  const explicit = !!o.screens?.length;
  // DSGN-481: snapshots the team's own Playwright tests wrote. A screen can have a route, snapshots, or both.
  const web = o.snapshots ? readWebSnapshots(o.snapshots) : { snapshots: [], errors: [], notes: [] };
  const snapsOf = (s) => web.snapshots.filter((x) => x.screen === s.key);
  const bySnapshotOnly = (s) => cfg[s.key]?.source === 'snapshot';
  const byRoute = (s) => !!o.baseURL && !!routeOf(s) && !bySnapshotOnly(s);
  let targets = bundle.screens.filter((s) => (explicit ? o.screens.includes(s.key) : true));
  // DSGN-203: --affected narrows the run to screens the change can have touched, or explains the full run.
  if (o.affected && !explicit) {
    const acfg = o.affected.config ?? {};
    let graph = null;
    if (acfg.graph && o.affected.changed) {
      graph = buildImportGraph(o.configDir ?? process.cwd(), { cacheFile: o.bundleCache ? path.join(path.dirname(path.resolve(o.bundleCache)), 'import-graph.json') : path.join(o.configDir ?? process.cwd(), 'node_modules/.cache/specimo/import-graph.json') });
      log(`Import graph: ${graph.files.size} files in ${graph.ms} ms${graph.unresolved.length ? `, ${graph.unresolved.length} unresolved import(s)` : ''}`);
    }
    selection = selectAffected({ ...o.affected, screens: targets, cfg, affectedCfg: acfg, routeOf, graph });
    // No file can be tied to a screen without a route or paths, so its snapshots are always compared.
    for (const s of targets) if (selection.mode === 'affected' && !selection.screens[s.key] && snapsOf(s).length && !routeOf(s) && !cfg[s.key]?.paths?.length) selection.screens[s.key] = ['has a snapshot, and no route or paths to tell what affects it'];
    if (selection.mode === 'affected') targets = targets.filter((s) => selection.screens[s.key]);
    log(selection.mode === 'full' ? `Affected screens: checking all, because ${selection.reason}` : `Affected screens: ${Object.keys(selection.screens).length ? Object.entries(selection.screens).map(([k, w]) => `${k} (${w[0]})`).join(', ') : 'none'}${selection.ignored ? ` · ${selection.ignored} changed file(s) can't affect the UI` : ''}`);
  }
  const jobs = [];
  const leadShard = !o.shard || o.shard.index === 1;
  for (const m of leadShard ? (bundle.missing ?? []) : []) {
    if (!o.screens?.length && m.reason === 'no_approved_version') continue; // drafts are simply not checked yet
    if (o.screens?.length && !o.screens.includes(m.key)) continue; // only report on screens that were asked for
    results.push({ screen: m.key, category: 'coverage', severity: 'warning', findings: [{ severity: 'warning', message: m.reason === 'not_found' ? `Screen "${m.key}" doesn't exist in Specimo` : m.reason === 'no_approved_version' ? `Screen "${m.key}" has no approved version to check against` : `Screen "${m.key}" has no version ${pinned.get(m.key) ?? ''}` }] });
  }
  if (leadShard) {
    for (const e of web.errors) infra('*', e);
    for (const m of web.notes) results.push({ screen: '*', category: 'coverage', severity: 'info', findings: [{ id: '*|snapshot-browsers', severity: 'info', message: m }] });
    for (const x of web.snapshots) {
      if (bundle.screens.some((s) => s.key === x.screen) || (explicit && !o.screens.includes(x.screen))) continue;
      results.push({ screen: x.screen, category: 'coverage', severity: 'warning', findings: [{ id: `${x.screen}|snapshot:${x.file}`, severity: 'warning', message: `${x.file}: screen "${x.screen}" has no approved design in Specimo to compare with` }] });
    }
    for (const s of targets) {
      if (snapsOf(s).length) continue;
      if (bySnapshotOnly(s)) results.push({ screen: s.key, version: s.version, category: 'coverage', severity: 'warning', findings: [{ id: `${s.key}|snapshot`, severity: 'warning', property: 'snapshot', expected: 'a snapshot', actual: 'none', message: `Screen "${s.key}" is checked by snapshot (check.screens.${s.key}.source), but ${o.snapshots ? 'no test wrote one' : 'no --snapshots folder was given'}, so it wasn't checked` }] });
      else if (routeOf(s) && !o.baseURL) results.push({ screen: s.key, version: s.version, category: 'coverage', severity: explicit ? 'warning' : 'info', findings: [{ id: `${s.key}|snapshot`, severity: explicit ? 'warning' : 'info', message: `Screen "${s.key}" has no snapshot, and without --base-url its route can't be opened, so it wasn't checked` }] });
    }
  }
  for (const s of leadShard ? targets.filter((s) => !routeOf(s) && !snapsOf(s).length && !bySnapshotOnly(s)) : []) {
    // Asked for explicitly → a warning; otherwise a note (modals and partials often have no route of their own).
    const sev = explicit ? 'warning' : 'info';
    results.push({ screen: s.key, version: s.version, category: 'coverage', severity: sev, findings: [{ severity: sev, message: `Screen "${s.key}" has no route, so it wasn't checked: set one in Specimo or in .specimo.json → check.screens.${s.key}.route, or capture it in a test with specimoSnapshot()` }] });
  }
  // DSGN-202: design drift — pinned builds stay reproducible, but say when the approved design has moved on.
  // (Run-wide notes come from the first shard only, so merged shard runs don't repeat them.)
  for (const s of leadShard ? targets : []) {
    const pin = pinned.get(s.key);
    if (!pin || !s.latestApproved || s.latestApproved <= s.version) continue;
    const ck = cfg[s.key]?.checks ? effectiveChecks(o.checks ?? {}, bundle.policy?.minimum ?? {}, cfg[s.key].checks) : checks;
    if (ck.drift?.severity === 'off') continue;
    const sev = ck.drift?.severity ?? 'warning';
    results.push({ screen: s.key, version: s.version, category: 'drift', severity: sev, findings: [{ id: `${s.key}|drift`, severity: sev, property: 'version', expected: `v${s.latestApproved}`, actual: `v${s.version}`, message: `Screen "${s.key}" is pinned to v${s.version}, but v${s.latestApproved} is approved. Update the code to v${s.latestApproved}, then set check.screens.${s.key}.version to ${s.latestApproved} in .specimo.json.` }] });
  }
  targets = targets.filter((s) => byRoute(s) || snapsOf(s).length);
  // DSGN-205: --shard i/n takes every n-th screen (sorted by key, so every shard agrees); results merge into one run.
  if (o.shard) {
    const all = [...targets].sort((a, b) => a.key.localeCompare(b.key));
    targets = all.filter((_, i) => i % o.shard.total === o.shard.index - 1);
    log(`Shard ${o.shard.index}/${o.shard.total}: ${targets.length} of ${all.length} screens${targets.length ? ` (${targets.map((t) => t.key).join(', ')})` : ''}`);
  }
  if (!targets.length && selection?.mode === 'affected' && leadShard) results.push({ screen: '*', category: 'coverage', severity: 'info', findings: [{ severity: 'info', message: `No screen is affected by the changes since ${selection.base}, so none was checked` }] });
  else if (!targets.length && !results.length && !o.shard) results.push({ screen: '*', category: 'coverage', severity: 'warning', findings: [{ severity: 'warning', message: 'No screens to check: give screens a route in Specimo, or list them with --screen' }] });

  // 3. Render and compare.
  const chromium = o.chromium ?? (await import('playwright-core')).chromium;
  let browser;
  try {
    browser = await chromium.launch();
  } catch (e) {
    infra('*', `Couldn't start Chromium: ${e.message.split('\n')[0]}. Run \`npx playwright install chromium\`.`);
    return finish();
  }
  const tokenVars = (bundle.tokens ?? []).map((t) => t.cssVar);
  try {
    // DSGN-205: build every scenario first (in a stable order), run them on bounded workers sharing one browser,
    // each in its own isolated context, then add the results in that same order so reports never depend on timing.
    for (const s of targets) {
      const cks = cfg[s.key]?.checks ? effectiveChecks(o.checks ?? {}, bundle.policy?.minimum ?? {}, cfg[s.key].checks) : checks;
      if (cfg[s.key]?.checks) screenOverrides[s.key] = cfg[s.key].checks;
      // DSGN-192: an adapter reproduces the screen's states in the app; without one only the default state is checked.
      const variantOf = (state, own) => own ?? s.fixtures?.[state] ?? (state === 'empty' ? 'empty' : 'typical');
      const scenarioOf = (state, own, theme, vpName, vp, locale) => ({ state, ...(s.dataSets?.length ? { fixture: variantOf(state, own) } : {}), theme, viewport: vpName, ...(locale ? { locale } : {}), width: vp.width, height: vp.height });
      const captured = new Set();
      for (const x of snapsOf(s)) {
        if (!(s.states ?? ['default']).includes(x.state)) {
          results.push({ screen: s.key, version: s.version, category: 'coverage', severity: 'warning', findings: [{ id: `${s.key}|snapshot:${x.state}`, severity: 'warning', message: `${x.file} shows state "${x.state}", but the design has no such state (it has ${(s.states ?? ['default']).join(', ')}); it wasn't checked` }] });
          continue;
        }
        const vp = { width: x.width, height: x.height };
        const vpName = Object.keys(VIEWPORTS).find((k) => VIEWPORTS[k].width === vp.width && VIEWPORTS[k].height === vp.height) ?? `web-${vp.width}x${vp.height}`;
        // The same scenario as a route's, so accepted differences keep applying when a screen moves to snapshots.
        const scenario = scenarioOf(x.state, x.fixture, x.theme, vpName, vp, x.locale);
        captured.add(fingerprintOf(0, scenario, '', ''));
        jobs.push({ s, cks, sc: { state: x.state, run: null }, variant: variantOf(x.state, x.fixture), vpName, vp, theme: x.theme, locale: x.locale ?? null, scenario, taken: x });
      }
      if (!byRoute(s)) continue;
      let scenarios = [{ state: 'default', run: null }];
      const adapterFile = cfg[s.key]?.adapter;
      if (adapterFile) {
        try {
          const def = await loadAdapter(adapterFile, o.configDir ?? process.cwd());
          if (def.screen !== s.key) throw new Error(`the adapter is for screen "${def.screen}", not "${s.key}"`);
          const all = scenariosOf(def);
          const unknown = all.filter((x) => !(s.states ?? ['default']).includes(x.state));
          if (unknown.length) results.push({ screen: s.key, version: s.version, category: 'coverage', severity: 'info', findings: unknown.map((x) => ({ id: `${s.key}|adapter:${x.state}`, severity: 'info', message: `The adapter has a "${x.state}" scenario, but the design has no such state; it wasn't checked` })) });
          scenarios = all.filter((x) => (s.states ?? ['default']).includes(x.state));
        } catch (e) {
          infra(s.key, e.message.split('\n')[0]);
          continue;
        }
      }
      for (const sc of scenarios) {
        for (const vpName of viewports) for (const theme of themes) for (const locale of locales) {
          const vp = VIEWPORTS[vpName];
          const scenario = scenarioOf(sc.state, sc.fixture, theme, vpName, vp, locale);
          // A snapshot of the same scenario wins: the team chose how to reach it.
          if (!captured.has(fingerprintOf(0, scenario, '', ''))) jobs.push({ s, cks, sc, variant: variantOf(sc.state, sc.fixture), vpName, vp, theme, locale, scenario });
        }
      }
    }
    const runJob = async ({ s, cks, sc, variant, vp, theme, locale, scenario, taken }, out) => {
      // DSGN-220: per-locale runs give the app the locale through the browser and Accept-Language (or a route prefix).
      const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: taken?.scale ?? 1, locale: locale ?? 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce', colorScheme: theme === 'dark' ? 'dark' : 'light', ...(locale ? { extraHTTPHeaders: { 'accept-language': locale } } : {}) });
      try {
        const capture = async (page, holding) => {
          // A held request (loading state) never lets the network go idle; don't wait for it. --hide leaves overlays out
          // of both sides, the same way `specimo import screens --hide` leaves them out of the capture.
          const shot = await capturePage(page, { width: vp.width, tokenVars, hide: [...(o.hide ?? []), ...(taken?.hide ?? [])], axe: cks.accessibility.severity !== 'off', settleMs: holding ? 500 : readyTimeout });
          // DSGN-219: stress passes (opt-in: checks.accessibility.stress = true or ["focus","text","rtl"]). They run last:
          // text and RTL change the page, so the snapshot and screenshot above are taken first.
          const want = taken || cks.accessibility.severity === 'off' ? [] : cks.accessibility.stress === true ? ['focus', 'text', 'rtl'] : Array.isArray(cks.accessibility.stress) ? cks.accessibility.stress : [];
          const stress = {};
          if (want.includes('focus')) stress.focus = await focusWalk(page).catch(() => null);
          if (want.includes('rtl')) stress.rtl = await layoutStress(page, { rtl: true }).catch(() => null);
          if (want.includes('text')) stress.text = await layoutStress(page, { textScale: 2, rtl: false }).catch(() => null);
          return { ...shot, stress };
        };
        const shoot = async (url, what) => {
          const page = await ctx.newPage();
          page.setDefaultTimeout(readyTimeout * 3);
          const res = await page.goto(url, { waitUntil: 'load', timeout: readyTimeout * 3 });
          if (res && res.status() >= 400) throw new Error(`${what} answered HTTP ${res.status()}`);
          const out = await capture(page, false);
          await page.close();
          return out;
        };
        const shootApp = async () => {
          const page = await ctx.newPage();
          page.setDefaultTimeout(readyTimeout * 3);
          const mock = makeMock(page);
          let held = false, asked = null;
          const hold = mock.hold;
          mock.hold = (pattern) => { held = true; return hold(pattern); };
          const goto = async (p = routeOf(s)) => {
            const localized = locale && o.localePath ? o.localePath.replace('{locale}', locale).replace('{route}', p.replace(/^\//, '')) : p;
            const target = new URL(localized, o.baseURL).toString();
            const res = await page.goto(target, { waitUntil: 'load', timeout: readyTimeout * 3 });
            if (res && res.status() >= 400) throw new Error(`${target} answered HTTP ${res.status()}`);
            asked = target;
            return res;
          };
          // DSGN-221: in adapter scenarios, the app's own API calls that no mock handled are listed (or blocked in strict
          // mode), so a state never renders with real or missing data unnoticed. Registered first: the adapter's own
          // routes, added later, take precedence, so only unhandled calls reach this one.
          const unmocked = [];
          if (sc.run) {
            const strict = !!o.adapterConfig?.strict;
            const origins = new Set([new URL(o.baseURL).origin, ...(o.adapterConfig?.apis ?? []).map((u) => { try { return new URL(u).origin; } catch { return null; } }).filter(Boolean)]);
            await page.route('**/*', (route) => {
              const req = route.request();
              let u;
              try { u = new URL(req.url()); } catch { return route.continue(); }
              if (!['fetch', 'xhr'].includes(req.resourceType()) || !origins.has(u.origin)) return route.continue();
              const what = `${req.method()} ${u.pathname}`;
              if (!unmocked.includes(what) && unmocked.length < 50) unmocked.push(what);
              return strict ? route.abort('blockedbyclient') : route.continue();
            });
          }
          try {
            if (sc.run) await sc.run({ page, goto, mock, fixture: fixtureFor(bundle.data, variant), ready: (sel) => page.locator(sel).first().waitFor({ timeout: readyTimeout }), baseURL: o.baseURL, route: routeOf(s), scenario });
            else await goto();
            if (page.url() === 'about:blank') throw new Error('the scenario never opened a page (call goto())');
            const shot = await capture(page, held);
            // DSGN-480: compare only what is the right screen. An adapter may click on from the route: then the marker
            // decides, and moving to another path isn't a redirect.
            const landed = page.url();
            const at = verifyScreen({ key: s.key, markers: await screenMarkers(page), asked: sc.run ? landed : asked, landed, locales: (bundle.locales ?? []).map((l) => l.locale) });
            return { ...shot, at, unmocked };
          } finally {
            mock.release();
            await page.close().catch(() => undefined);
          }
        };
        let design, impl;
        try {
          design = await shoot(referenceUrl(s, scenario, bundle), 'The approved design');
        } catch (e) {
          out.push(infraResult(s.key, `Couldn't render the approved design: ${e.message.split('\n')[0]}`, scenario));
          return;
        }
        try {
          // Only the project's own token variables count, as on a page the runner opened itself.
          impl = taken ? { snap: { page: taken.page, elements: taken.elements, tokens: Object.fromEntries(tokenVars.filter((v) => taken.tokens[v]).map((v) => [v, taken.tokens[v]])) }, png: taken.png, axe: taken.axe, stress: {}, at: { status: 'ok' } } : await shootApp();
        } catch (e) {
          out.push(infraResult(s.key, sc.run ? `The "${sc.state}" scenario failed: ${e.message.split('\n')[0]}` : `Couldn't load the app at ${new URL(routeOf(s), o.baseURL)}: ${e.message.split('\n')[0]}`, scenario));
          return;
        }
        if (impl.at.status === 'wrong') {
          out.push(infraResult(s.key, impl.at.message, scenario));
          return;
        }
        (testedStates[s.key] ??= new Set()).add(sc.state);
        if (impl.unmocked?.length) {
          const strict = !!o.adapterConfig?.strict;
          const uf = applyPolicy(impl.unmocked.map((w) => ({ id: `${s.key}|unmocked:${sc.state}:${w}`, element: `scenario "${sc.state}"`, property: 'request', expected: 'mocked', actual: strict ? 'blocked' : 'real app', severity: 'warning', message: `${w} wasn't mocked by the "${sc.state}" scenario${strict ? ' and was blocked' : ', so it reached the real app'}: add mock.json/status/hold for it, or the state may render with real or missing data` })), cks.coverage.severity);
          if (uf.length) out.push({ screen: s.key, version: s.version, scenario, category: 'coverage', severity: worstSeverity(uf), findings: uf });
        }
        // Text content legitimately differs until fixtures are bound (Phase 2), so text is not compared here.
        const cmp = compareSnapshots({ design: design.snap, impl: impl.snap, bundleTokens: bundle.tokens, tolerances: cks.parity.tolerances, copy: cks.copy.severity === 'off' ? false : sc.run ? 'all' : 'static', components: cks.components.severity !== 'off' });
        const px = await pixelCompare(ctx, design.png, impl.png, { tolerance: cks.parity.pixelTolerance });
        const visualFindings = cmp.findings.filter((f) => f.property !== 'specimo-id' && !f.category);
        for (const cat of ['copy', 'components']) {
          const cf = applyWaivers(applyComponentPolicy(cmp.findings.filter((f) => f.category === cat).map(({ category: _c, ...f }) => f), cat, cks[cat].severity, { components: o.componentConfig, base: o.checks ?? {}, minimum: bundle.policy?.minimum ?? {}, screen: cfg[s.key]?.checks }), bundle.waivers, s.key, s.version, scenario, cat);
          if (cf.length) out.push({ screen: s.key, version: s.version, scenario, category: cat, severity: worstSeverity(cf), findings: cf.slice(0, 200) });
        }
        if (cks.tokens.severity !== 'off') {
          const tf = applyWaivers(applyPolicy(tokenDrift(design.snap, impl.snap, bundle.tokens), cks.tokens.severity), bundle.waivers, s.key, s.version, scenario, 'tokens');
          if (tf.length) out.push({ screen: s.key, version: s.version, scenario, category: 'tokens', severity: worstSeverity(tf), findings: tf });
        }
        if (cks.accessibility.severity !== 'off') {
          const af = applyWaivers(applyPolicy([...a11yFindings(s.key, impl.axe ?? [], design.axe ?? [], cmp.findings.filter((f) => f.category === 'a11y').map(({ category: _c, ...f }) => f)), ...stressFindings(s.key, design.stress ?? {}, impl.stress ?? {})], cks.accessibility.severity), bundle.waivers, s.key, s.version, scenario, 'a11y');
          if (af.length) out.push({ screen: s.key, version: s.version, scenario, category: 'a11y', severity: worstSeverity(af), findings: af.slice(0, 200) });
        }
        // Another browser engine draws text differently everywhere, so there the pixel diff is evidence, not a finding.
        if (px.mismatchRatio > cks.parity.maxDiffRatio && (!taken || taken.engine === 'chromium')) visualFindings.push({ id: `${s.key}|pixels`, element: 'page', property: 'pixels', expected: `≤ ${cks.parity.maxDiffRatio * 100}%`, actual: `${Math.round(px.mismatchRatio * 1000) / 10}%`, severity: 'warning', message: `${Math.round(px.mismatchRatio * 1000) / 10}% of pixels differ (allowed ${cks.parity.maxDiffRatio * 100}%)${px.sizes ? `; page height ${px.sizes.impl[1]}px vs design ${px.sizes.design[1]}px` : ''}` });
        const compCtx = { components: o.componentConfig, base: o.checks ?? {}, minimum: bundle.policy?.minimum ?? {}, screen: cfg[s.key]?.checks };
        const vf = applyWaivers(applyComponentPolicy(visualFindings, 'parity', cks.parity.severity, compCtx), bundle.waivers, s.key, s.version, scenario, 'visual');
        if (cks.parity.severity !== 'off') {
          out.push({ screen: s.key, version: s.version, scenario, category: 'visual', severity: worstSeverity(vf), mismatchRatio: px.mismatchRatio, threshold: cks.parity.maxDiffRatio, findings: vf.slice(0, 200) });
          out.at(-1).images = { expected: design.png, actual: impl.png, diff: px.diff };
        }
        const idHints = cmp.findings.filter((f) => f.property === 'specimo-id');
        const cf = applyPolicy([
          ...(impl.at.status === 'ok' ? [] : [{ id: `${s.key}|screen`, element: 'page', property: 'screen', expected: s.key, actual: impl.at.status === 'redirected' ? 'redirected' : 'not marked', severity: impl.at.status === 'redirected' ? 'warning' : 'info', message: impl.at.message }]),
          ...(impl.axe ? [] : [{ id: `${s.key}|axe`, element: 'page', property: 'accessibility', expected: 'checked', actual: 'not checked', severity: 'warning', message: "The accessibility check couldn't run on this page (a Content-Security-Policy that blocks inline scripts, or a test that paused the clock?), so its problems are not listed" }]),
          ...idHints.map((f) => ({ ...f, severity: 'info' })),
        ], cks.coverage.severity);
        if (cf.length) out.push({ screen: s.key, version: s.version, scenario, category: 'coverage', severity: worstSeverity(cf), findings: cf.slice(0, 200) });
      } finally {
        await ctx.close().catch(() => undefined);
      }
    };
    const outs = jobs.map(() => []);
    let next = 0;
    const worker = async () => {
      while (next < jobs.length) {
        const i = next++;
        const j = jobs[i];
        await runJob(j, outs[i]);
        log(`  ${j.s.key} · ${j.sc.state} · ${j.vpName} · ${j.theme}${j.locale ? ` · ${j.locale}` : ''}: ${describe(outs[i])}`);
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(workers, jobs.length)) }, worker));
    for (const out of outs) for (const { images: imgs, ...r } of out) {
      results.push(r);
      if (imgs) images.set(results.length - 1, imgs);
    }
  } finally {
    await browser.close().catch(() => undefined);
  }
  coverageChecks(targets);
  return finish();

  /** What the design defines but this run didn't exercise: states (DSGN-194), dark theme and phone width (DSGN-199). */
  function coverageChecks(screens) {
    for (const s of screens) {
      const done = new Set(['default', ...(testedStates[s.key] ?? [])]);
      const missing = (s.states ?? []).filter((st) => !done.has(st));
      const sc2 = cfg[s.key]?.checks ? effectiveChecks(o.checks ?? {}, bundle.policy?.minimum ?? {}, cfg[s.key].checks) : checks;
      const sf = applyPolicy(missing.map((st) => ({ id: `${s.key}|state:${st}`, element: `state "${st}"`, property: 'state', expected: 'checked', actual: 'not checked', severity: 'warning', message: `The "${st}" state is in the design but wasn't checked: add a scenario adapter that reproduces it (see write_parity_adapters)` })), sc2.states.severity);
      if (sf.length) results.push({ screen: s.key, version: s.version, category: 'coverage', severity: worstSeverity(sf), findings: sf });
    }
    if (!screens.length || !(!o.shard || o.shard.index === 1)) return;
    const hasDark = (bundle.modes ?? []).some((c) => c.modes?.includes('dark'));
    const tf = [];
    if (hasDark && !jobs.some((j) => j.theme === 'dark')) tf.push({ id: '*|theme:dark', property: 'theme', expected: 'dark checked', actual: 'not checked', severity: 'warning', message: 'The design has a dark theme, but only the light theme was checked: add "dark" to check.themes' });
    if (jobs.length && !jobs.some((j) => j.vp.width < 1024)) tf.push({ id: '*|viewport:mobile', property: 'viewport', expected: 'mobile checked', actual: 'not checked', severity: 'info', message: 'Only desktop width was checked: add "mobile" to check.viewports to catch small-screen layouts' });
    const pf = applyPolicy(tf, checks.themes.severity);
    if (pf.length) results.push({ screen: '*', category: 'coverage', severity: worstSeverity(pf), findings: pf });
  }

  async function finish() {
    const exitCode = exitCodeFor(results);
    // DSGN-223: the fix prompt travels with each result, so the API stores and the CI log prints the same text.
    for (const r of results) if (!r.fixPrompt && r.severity !== 'info' && r.category !== 'infra') { const fp = fixPromptFor(r.screen, r.version, r); if (fp) r.fixPrompt = fp; }
    const run = { source: 'ci', ...gitContext(o.env), policy: { ...checks, ...(selection ? { selection } : {}), ...(Object.keys(o.componentConfig ?? {}).length ? { componentOverrides: o.componentConfig } : {}), ...(pinned.size ? { pins: Object.fromEntries(pinned) } : {}), ...(Object.keys(screenOverrides ?? {}).length ? { screens: screenOverrides } : {}), ...(Object.keys(bundle?.policy?.minimum ?? {}).length ? { projectMinimum: bundle.policy.minimum } : {}) }, runner: { name: '@specimo/check', version: o.runnerVersion ?? '0.0.0' }, ...(o.shard ? { shard: o.shard } : {}), startedAt, finishedAt: new Date(), results };
    let uploaded = null;
    if (o.upload !== false && (results.length || o.shard) && api.token) {
      try {
        uploaded = await api.req('POST', `/api/v1/projects/${o.project}/parity/runs`, run);
        for (const [i, imgs] of images) {
          const r = results[i];
          if (r.severity === 'info') continue; // only evidence for what needs attention
          const id = uploaded.results[i]?.id;
          if (!id) continue;
          for (const [kind, buf] of Object.entries(imgs)) await api.req('PUT', `/api/v1/projects/${o.project}/parity/results/${id}/images/${kind}`, { image: buf.toString('base64') }).catch((e) => log(`  (image upload failed: ${e.message})`));
        }
      } catch (e) {
        log(`Couldn't upload the results to Specimo: ${e.message}`);
      }
    }
    const report = { status: statusOf(results), exitCode, selection, runId: uploaded?.id ?? null, runUrl: uploaded && o.appUrl ? `${o.appUrl.replace(/\/+$/, '')}/projects/${o.project}/screens` : null, ...run };
    const screenUrl = uploaded && o.appUrl ? (key) => `${o.appUrl.replace(/\/+$/, '')}/projects/${o.project}/screens/${encodeURIComponent(key)}?mode=shipped` : null;
    const table = renderMarkdown({ ...report, screenUrl: screenUrl && ((k) => (k === '*' ? report.runUrl : screenUrl(k))) });
    const agent = renderAgentBlock(report);
    // The job summary and report.md keep the short table first, the agent block collapsed; the log prints it in full.
    const md = agent ? `${table}\n\n<details><summary>For coding agents: findings and fix prompts</summary>\n\n${agent}\n\n</details>\n` : table;
    const logText = agent ? `${table}\n\n${agent}\n` : table;
    if (o.outDir) {
      fs.mkdirSync(o.outDir, { recursive: true });
      fs.writeFileSync(path.join(o.outDir, 'report.json'), JSON.stringify(report, null, 2));
      fs.writeFileSync(path.join(o.outDir, 'report.md'), md);
      for (const [i, imgs] of images) for (const [kind, buf] of Object.entries(imgs)) fs.writeFileSync(path.join(o.outDir, `${results[i].screen}${results[i].scenario.state === 'default' ? '' : `-${results[i].scenario.state}`}-${results[i].scenario.viewport}-${results[i].scenario.theme}${results[i].scenario.locale ? `-${results[i].scenario.locale}` : ''}-${kind}.png`), buf);
    }
    const summaryFile = (o.env ?? process.env).GITHUB_STEP_SUMMARY;
    if (summaryFile) fs.appendFileSync(summaryFile, `${md}\n`);
    return { ...report, markdown: md, logText };
  }
}

function statusOf(results) {
  if (results.some((r) => r.category === 'infra' && r.severity === 'error')) return 'error';
  if (results.some((r) => r.severity === 'error')) return 'failed';
  if (results.some((r) => r.severity === 'warning')) return 'warnings';
  return 'passed';
}

function describe(rs) {
  if (!rs.length) return 'nothing to report';
  const worst = rs.reduce((w, r) => (SEVERITY_RANK[r.severity] > SEVERITY_RANK[w] ? r.severity : w), 'info');
  const n = rs.reduce((k, r) => k + (r.findings?.filter((f) => f.severity !== 'info').length ?? 0), 0);
  return worst === 'info' ? 'matches the design' : `${n} finding${n === 1 ? '' : 's'} (${worst})`;
}
