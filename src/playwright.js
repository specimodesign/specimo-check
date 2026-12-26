/**
 * `specimoSnapshot(page, { screen, state })` (DSGN-481): call it in your own Playwright test once the screen shows what
 * you want to check. It writes a screenshot and the measured elements to `specimo-snapshots/`; `specimo-check
 * --snapshots specimo-snapshots` compares them with the approved design. How the test got there (login, mocks, clicks)
 * is up to the test. Needs no token and no network, and leaves the page as it found it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { capturePage, FREEZE_CSS, hideCss } from './page.js';
import { screenMarkers } from './marker.js';

const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const slug = (s) => String(s).replace(/[^A-Za-z0-9_-]+/g, '-');

/** `check.hide` of the nearest .specimo.json: the design leaves those elements out too. */
function configuredHide() {
  for (let d = process.cwd(); ; d = path.dirname(d)) {
    try { return JSON.parse(fs.readFileSync(path.join(d, '.specimo.json'), 'utf8')).check?.hide ?? []; } catch { /* not here */ }
    if (path.dirname(d) === d) return [];
  }
}

function commit() {
  const env = process.env.GITHUB_SHA || process.env.CI_COMMIT_SHA;
  if (env) return env;
  try { return execFileSync('git', ['rev-parse', 'HEAD'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return undefined; }
}

/** Runs in the page: names of the custom properties its readable stylesheets declare, viewport, scale and scheme. */
function pageFacts() {
  const vars = new Set();
  const walk = (rules) => {
    for (const r of rules) {
      for (const p of r.style ?? []) if (p.startsWith('--')) vars.add(p);
      if (r.cssRules) walk(r.cssRules);
    }
  };
  for (const sheet of [...document.styleSheets, ...(document.adoptedStyleSheets ?? [])]) { try { walk(sheet.cssRules); } catch { /* another origin */ } }
  for (const p of document.documentElement.style) if (p.startsWith('--')) vars.add(p);
  return { tokenVars: [...vars].slice(0, 5000), width: innerWidth, height: innerHeight, scale: devicePixelRatio, dark: matchMedia('(prefers-color-scheme: dark)').matches };
}

/**
 * @param {import('playwright-core').Page} page
 * @param {{ screen: string, state?: string, theme?: 'light' | 'dark', locale?: string, fixture?: string, hide?: string[], dir?: string }} o
 * @returns {Promise<{ file: string, image: string }>}
 */
export async function specimoSnapshot(page, o) {
  if (!o || typeof o.screen !== 'string' || !o.screen) throw new Error('specimoSnapshot: "screen" (the Specimo screen key) is required');
  const markers = await screenMarkers(page);
  if (markers.length && !markers.includes(o.screen)) throw new Error(`specimoSnapshot: the page shows screen ${markers.map((m) => `"${m}"`).join(', ')}, not "${o.screen}"`);
  const hide = o.hide ?? configuredHide();
  const facts = await page.evaluate(pageFacts);
  const size = page.viewportSize() ?? { width: facts.width, height: facts.height };
  let shot;
  try {
    // The test already waited for its screen; a held request (a loading state) would never let the network go idle.
    shot = await capturePage(page, { width: size.width, tokenVars: facts.tokenVars, hide, axe: true, settleMs: 1000 });
  } finally {
    await page.evaluate((css) => { for (const s of document.querySelectorAll('style')) if (s.textContent === css) s.remove(); }, `${FREEZE_CSS}${hideCss(hide)}`).catch(() => undefined);
  }
  const browser = page.context().browser();
  const engine = browser?.browserType().name() ?? 'unknown';
  const state = o.state ?? 'default', theme = o.theme ?? (facts.dark ? 'dark' : 'light');
  const dir = path.resolve(o.dir ?? process.env.SPECIMO_SNAPSHOTS_DIR ?? 'specimo-snapshots');
  const name = [o.screen, state, theme, `${size.width}x${size.height}`, o.locale, engine].filter(Boolean).map(slug).join('.');
  const file = path.join(dir, `${name}.specimo.json`), image = path.join(dir, `${name}.png`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(image, shot.png);
  fs.writeFileSync(file, JSON.stringify({
    format: 1, platform: 'web', screen: o.screen, state, theme, ...(o.locale ? { locale: o.locale } : {}), ...(o.fixture ? { fixture: o.fixture } : {}),
    width: size.width, height: size.height, scale: facts.scale, image: path.basename(image), hide,
    browser: { name: engine, version: browser?.version() }, helper: VERSION, commit: commit(),
    page: shot.snap.page, tokens: shot.snap.tokens, elements: shot.snap.elements, axe: shot.axe,
  }));
  return { file, image };
}
