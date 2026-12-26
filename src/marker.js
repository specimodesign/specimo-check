/**
 * Is this page the screen we meant to check (DSGN-480)? A route can move, redirect or answer 200 with a "not found"
 * page, and comparing the wrong page only yields false differences. The root of a screen says what it is with
 * `data-specimo-screen="<key>"` (Specimo's web exports add it); a page may hold several, e.g. a page and an open dialog.
 */

/** Keys of the markers on the page. One inside `display: none` (a closed dialog) isn't what the page shows. */
export const screenMarkers = (page) =>
  page.evaluate(() => {
    const shown = (el) => { for (let e = el; e; e = e.parentElement) if (getComputedStyle(e).display === 'none') return false; return true; };
    return [...new Set([...document.querySelectorAll('[data-specimo-screen]')].filter(shown).map((e) => e.getAttribute('data-specimo-screen')).filter(Boolean))];
  });

const quoted = (keys) => keys.map((k) => `"${k}"`).join(', ');
const clean = (p) => p.replace(/\/+$/, '') || '/';

/** Same page apart from a trailing slash or a locale prefix the app added or dropped. */
function samePath(asked, landed, locales) {
  const a = clean(asked), b = clean(landed);
  if (a === b) return true;
  const known = new Set(locales.map((l) => l.toLowerCase()));
  const strip = (p) => { const m = p.match(/^\/([^/]+)(\/.*)?$/); return m && known.has(m[1].toLowerCase()) ? m[2] || '/' : p; };
  return strip(a) === strip(b);
}

/**
 * @param {{ key: string, markers: string[], asked: string, landed: string, locales?: string[] }} o asked/landed: URLs
 * @returns {{ status: 'ok' | 'wrong' | 'unverified' | 'redirected', message?: string }}
 */
export function verifyScreen({ key, markers, asked, landed, locales = [] }) {
  if (markers.includes(key)) return { status: 'ok' };
  const from = new URL(asked).pathname, to = new URL(landed).pathname;
  const at = from === to ? from : `${from} (redirected to ${to})`;
  if (markers.length) return { status: 'wrong', message: `${at} shows screen ${quoted(markers)}, not "${key}", so nothing was compared. Update the screen's route in Specimo or in .specimo.json → check.screens.${key}.route` };
  if (!samePath(from, to, locales)) return { status: 'redirected', message: `${from} redirected to ${to}, so this may not be screen "${key}". Add data-specimo-screen="${key}" to the screen's root element, or update its route` };
  return { status: 'unverified', message: `Couldn't verify that ${from} shows screen "${key}": add data-specimo-screen="${key}" to the screen's root element` };
}
