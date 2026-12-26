/**
 * Measuring one loaded page: freeze it, let it settle, then collect elements, screenshot and accessibility. The runner
 * (routes and designs) and the Playwright helper (DSGN-481) both use this, so the same page gives the same findings
 * whichever way it was reached.
 */
import { collectInPage } from './collect.js';
import { fullPageShot } from './pixel.js';
import { axeViolations } from './a11y.js';

export const FREEZE_CSS = '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}';

/** Overlays that are not part of the screen (cookie banners, chat widgets), as CSS that hides them. */
export const hideCss = (selectors) => (selectors ?? []).filter((x) => typeof x === 'string' && x.trim() && !/[{}<>]/.test(x)).map((x) => `${x}{display:none!important}`).join('');

/** Gives up on something that runs in the page after `ms`: a test that fakes the clock would never finish it. */
const within = (promise, ms, otherwise) => { let t; return Promise.race([promise, new Promise((r) => { t = setTimeout(() => r(otherwise), ms); })]).finally(() => clearTimeout(t)); };

export async function settle(page, readyTimeout) {
  await page.waitForLoadState('networkidle', { timeout: readyTimeout }).catch(() => undefined);
  await within(page.evaluate(() => document.fonts && document.fonts.ready.then(() => undefined)).catch(() => undefined), readyTimeout);
  if (await page.locator('[data-specimo-ready]').count().catch(() => 0)) await page.locator('[data-specimo-ready]').first().waitFor({ timeout: readyTimeout }).catch(() => undefined);
  // Layout stable for 300 ms (max 3 s).
  // false when the page's clock stands still (a test that fakes it): its timers and frames never fire.
  return within(page
    .evaluate(
      () =>
        new Promise((resolve) => {
          let last = '', stableSince = performance.now();
          const t0 = performance.now();
          const tick = () => {
            const h = `${document.documentElement.scrollHeight}x${document.documentElement.scrollWidth}x${document.body ? document.body.innerHTML.length : 0}`;
            if (h !== last) { last = h; stableSince = performance.now(); }
            if (performance.now() - stableSince > 300 || performance.now() - t0 > 3000) resolve(undefined);
            else requestAnimationFrame(tick);
          };
          tick();
        }),
    )
    .then(() => true, () => true), 4000, false);
}

/**
 * @param {import('playwright-core').Page} page
 * @param {{ width: number, tokenVars: string[], hide?: string[], axe?: boolean, settleMs: number }} o
 * @returns {Promise<{ snap: object, png: Buffer, axe: object[] | null }>} axe is null when it couldn't run (e.g. a strict CSP)
 */
export async function capturePage(page, o) {
  await page.addStyleTag({ content: `${FREEZE_CSS}${hideCss(o.hide)}` }).catch(() => undefined);
  const running = await settle(page, o.settleMs);
  const snap = await page.evaluate(collectInPage, { tokenVars: o.tokenVars });
  const png = await fullPageShot(page, o.width);
  const axe = o.axe ? await within(axeViolations(page).catch(() => null), running ? 30000 : 3000, null) : [];
  return { snap, png, axe };
}
