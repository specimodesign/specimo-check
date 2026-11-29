// DSGN-203 · Affected screens: which screens a change can touch, and when to fall back to a full run (with the reason).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectAffected, globToRegExp, routeOfFile, referencedKeys } from '../src/affected.js';

const screens = [
  { key: 'checkout', route: '/checkout', version: 3, approvedAt: '2026-11-01T00:00:00Z' },
  { key: 'order', route: '/orders/:id', version: 2, approvedAt: '2026-11-20T00:00:00Z' },
  { key: 'settings', route: '/settings', version: 1, approvedAt: null },
];
const sel = (changed, extra = {}) => selectAffected({ changed, base: 'origin/main', baseDate: '2026-11-10T00:00:00Z', screens, ...extra });

test('globs and routes', () => {
  assert.ok(globToRegExp('src/checkout/**').test('src/checkout/a/b.tsx'));
  assert.ok(globToRegExp('*.css').test('deep/x.css'));
  assert.ok(globToRegExp('src/**/*.{ts,tsx}').test('src/a.tsx'));
  assert.ok(!globToRegExp('src/*.ts').test('src/a/b.ts'));
  assert.equal(routeOfFile('src/app/(shop)/checkout/page.tsx'), '/checkout');
  assert.equal(routeOfFile('pages/orders/[id].tsx'), '/orders/*');
  assert.equal(routeOfFile('src/routes/settings/+page.svelte'), '/settings');
  assert.equal(routeOfFile('src/lib/money.ts'), null);
  assert.deepEqual(referencedKeys('Pay button\n\nImplements design:checkout and design:order@2.'), ['checkout', 'order']);
});

test('route files, paths and adapters select their screens; approvals after the base commit too', () => {
  const r = sel(['src/app/checkout/page.tsx', 'src/features/settings/Form.tsx', 'parity/order.mjs'], { cfg: { settings: { paths: ['src/features/settings/**'] }, order: { adapter: './parity/order.mjs' } } });
  assert.equal(r.mode, 'affected');
  assert.deepEqual(Object.keys(r.screens).sort(), ['checkout', 'order', 'settings']);
  assert.match(r.screens.checkout[0], /serves \/checkout/);
  assert.match(r.screens.settings[0], /check\.screens\.settings\.paths/);
  assert.ok(r.screens.order.some((w) => /adapter/.test(w)));
  assert.ok(r.screens.order.some((w) => /approved after origin\/main/.test(w)), 'v2 approved after the base');
});

test('dynamic routes match; the pull request can name screens', () => {
  const r = sel(['pages/orders/[id].tsx'], { prText: 'Fix spacing (design:settings)', baseDate: null });
  assert.deepEqual(Object.keys(r.screens).sort(), ['order', 'settings']);
});

test('non-UI and ignored files never trigger; nothing affected is a valid answer', () => {
  const r = sel(['README.md', 'src/app/checkout/page.test.tsx', '.github/workflows/ci.yml', 'docs/x.png'], { baseDate: null, cfg: {}, affectedCfg: { ignore: ['docs/**'] } });
  assert.equal(r.mode, 'affected');
  assert.deepEqual(r.screens, {});
  assert.equal(r.ignored, 4);
});

test('fallbacks: unknown changes, global inputs, shared code', () => {
  let r = sel(null, { error: "couldn't compare with origin/main (unknown revision)" });
  assert.equal(r.mode, 'full');
  assert.match(r.reason, /unknown revision/);
  assert.deepEqual(Object.keys(r.screens).sort(), ['checkout', 'order', 'settings']);
  for (const f of ['src/styles/tokens.css', 'package-lock.json', 'src/app/layout.tsx', 'public/fonts/Inter.woff2', 'tailwind.config.ts', '.specimo.json']) {
    r = sel([f]);
    assert.equal(r.mode, 'full', f);
    assert.match(r.reason, new RegExp(`${f.replace(/[.]/g, '\\.')} affects every screen`));
  }
  r = sel(['src/components/Button.tsx', 'src/app/checkout/page.tsx']);
  assert.equal(r.mode, 'full');
  assert.match(r.reason, /src\/components\/Button\.tsx doesn't belong to a screen/);
  r = sel(['src/components/Button.tsx'], { affectedCfg: { global: ['src/components/**'] } });
  assert.match(r.reason, /affects every screen/);
  r = sel(['src/components/Button.tsx'], { affectedCfg: { ignore: ['src/components/**'] }, baseDate: null });
  assert.equal(r.mode, 'affected', 'teams can opt a folder out');
});
