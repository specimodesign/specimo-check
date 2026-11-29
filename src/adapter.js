/**
 * Scenario adapters (DSGN-192): reproduce a screen's states (loading, empty, error…) in the real app with the same data
 * the design uses. One small ESM file per screen, written by your coding agent:
 *
 *   import { defineScreen } from '@specimo/check';
 *   export default defineScreen({
 *     screen: 'checkout',
 *     scenarios: {
 *       default: async ({ goto, mock, fixture }) => { await mock.json('**\/api/cart', { items: fixture.items }); await goto(); },
 *       empty:   async ({ goto, mock }) => { await mock.json('**\/api/cart', { items: [] }); await goto(); },
 *       loading: async ({ goto, mock }) => { mock.hold('**\/api/cart'); await goto(); },
 *       error:   async ({ goto, mock }) => { await mock.status('**\/api/cart', 500, { message: 'Server error' }); await goto(); },
 *     },
 *   });
 *
 * Register mocks before navigating, and wait for something real (`ready('[data-specimo-ready]')`), never a sleep.
 * A scenario that throws is reported as "could not run" (exit 2), never as a pass.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Validates and returns the adapter definition (identity at runtime, a typed shape for editors). */
export function defineScreen(def) {
  if (!def || typeof def.screen !== 'string' || !def.screen) throw new Error('defineScreen: "screen" (the Specimo screen key) is required');
  if (!def.scenarios || typeof def.scenarios !== 'object' || !Object.keys(def.scenarios).length) throw new Error(`defineScreen(${def.screen}): add at least one scenario`);
  for (const [state, sc] of Object.entries(def.scenarios)) {
    const run = typeof sc === 'function' ? sc : sc?.run;
    if (typeof run !== 'function') throw new Error(`defineScreen(${def.screen}): scenario "${state}" must be a function or { fixture?, run }`);
  }
  return def;
}

/** Normalised scenarios: { state, fixture?, run }. */
export function scenariosOf(def) {
  return Object.entries(def.scenarios).map(([state, sc]) => (typeof sc === 'function' ? { state, run: sc } : { state, fixture: sc.fixture, run: sc.run }));
}

/** Loads an adapter module relative to the config file's folder. TypeScript adapters need Node's type stripping. */
export async function loadAdapter(file, baseDir) {
  const abs = path.resolve(baseDir, file);
  let mod;
  try {
    mod = await import(pathToFileURL(abs).href);
  } catch (e) {
    const ts = /\.(c|m)?ts$/.test(abs);
    throw new Error(`Couldn't load the adapter ${file}: ${e.message.split('\n')[0]}${ts ? ' (TypeScript adapters need Node 22.6+ with --experimental-strip-types, or use .mjs)' : ''}`);
  }
  return defineScreen(mod.default ?? mod);
}

/** Request mocks for one page; holds stay pending until the page closes (loading states). */
export function makeMock(page) {
  const holds = [];
  const json = (pattern, body, opts = {}) => page.route(pattern, (route) => route.fulfill({ status: opts.status ?? 200, contentType: 'application/json', headers: opts.headers, body: JSON.stringify(body) }));
  return {
    json,
    status: (pattern, status, body = {}) => json(pattern, body, { status }),
    hold: (pattern) => page.route(pattern, () => new Promise((resolve) => holds.push(resolve))),
    route: (pattern, handler) => page.route(pattern, handler),
    release: () => holds.splice(0).forEach((r) => r()),
  };
}

/** Fixture data for a scenario: each data set's rows for the variant ({ items: [...] } style). */
export function fixtureFor(data, variant) {
  if (!data || !variant) return {};
  return Object.fromEntries(Object.entries(data).map(([key, variants]) => [key, variants?.[variant] ?? variants?.typical ?? null]));
}
