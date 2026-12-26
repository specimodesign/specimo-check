/**
 * Accessibility on the real app (DSGN-195): axe-core on the shipped page and on the approved design, so a violation the
 * design doesn't have is called out as a regression; plus accessible names the design gave and the app lost.
 * Automated checks catch only part of WCAG: keyboard and screen-reader testing still matter.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';

let axeSource;
const axe = () => (axeSource ??= fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8'));

/** Runs axe in the page and takes it out again; returns [{ rule, impact, help, targets: [selector] }]. */
export async function axeViolations(page) {
  const own = await page.evaluateHandle(() => window.axe);
  try {
    await page.addScriptTag({ content: axe() });
    return await page.evaluate(async () => {
      const r = await window.axe.run(document, { resultTypes: ['violations'], runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
      return r.violations.map((v) => ({ rule: v.id, impact: v.impact, help: v.help, targets: v.nodes.map((n) => String(n.target?.[0] ?? '')).slice(0, 20) }));
    });
  } finally {
    // Also when a Content-Security-Policy refused to run it: the tag is in the page then too.
    await page.evaluate((prev) => {
      for (const s of document.querySelectorAll('script:not([src])')) if (s.textContent.startsWith('/*! axe v')) s.remove();
      if (prev) window.axe = prev; else delete window.axe;
    }, own).catch(() => undefined);
  }
}

const SEV = { critical: 'error', serious: 'error', moderate: 'warning', minor: 'info' };

/**
 * Findings for the app: every violation (severity from its impact), marked as a regression when the design passes that
 * rule; plus lost accessible names from the element comparison.
 */
export function a11yFindings(screenKey, appViolations, designViolations, lostNames = []) {
  const designRules = new Set(designViolations.map((v) => v.rule));
  const out = appViolations.map((v) => {
    const regression = !designRules.has(v.rule);
    return {
      id: `${screenKey}|a11y:${v.rule}`,
      element: v.targets.slice(0, 3).join(', ') || 'page',
      property: v.rule,
      expected: regression ? 'passes, as in the design' : 'passes',
      actual: `${v.targets.length} element${v.targets.length === 1 ? '' : 's'} fail`,
      severity: SEV[v.impact] ?? 'warning',
      message: `${v.help} (${v.impact ?? 'unknown impact'}, ${v.targets.length} element${v.targets.length === 1 ? '' : 's'})${regression ? ' — the approved design passes this' : ''}`,
    };
  });
  return [...out, ...lostNames];
}

// ── DSGN-219: stress checks — keyboard order, 200 % text, right-to-left ─────────────────────────────────────────────

/** Tabs through the page (up to `max` stops) and records each focused element's key and whether focus is visible. */
export async function focusWalk(page, max = 40) {
  await page.evaluate(() => { document.activeElement?.blur?.(); window.scrollTo(0, 0); });
  const stops = [];
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    const s = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body || el === document.documentElement) return null;
      const label = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('title') || el.getAttribute('placeholder') || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
      const key = el.getAttribute('data-specimo-id') || `${el.tagName.toLowerCase()}:${label}`;
      const cs = getComputedStyle(el);
      const visible = (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || (cs.boxShadow && cs.boxShadow !== 'none');
      return { key, label, visible };
    });
    if (!s) break;
    if (stops.length && stops[0].key === s.key) break; // wrapped around
    stops.push(s);
  }
  return stops;
}

/**
 * Text at 200 % (each text element's font size doubled, like a reader's text-size setting) and/or right-to-left; then
 * lists elements whose text is clipped (overflow hidden/clip with content larger than the box) and page overflow.
 * Mutates the page: run it last.
 */
export async function layoutStress(page, { textScale = 1, rtl = false } = {}) {
  return page.evaluate(({ textScale, rtl }) => {
    const root = document.documentElement;
    if (rtl) { if (!('specimoDir' in root.dataset)) root.dataset.specimoDir = root.getAttribute('dir') ?? ''; root.setAttribute('dir', 'rtl'); }
    else if ('specimoDir' in root.dataset) { if (root.dataset.specimoDir) root.setAttribute('dir', root.dataset.specimoDir); else root.removeAttribute('dir'); delete root.dataset.specimoDir; }
    if (textScale !== 1) {
      const els = [...document.body.querySelectorAll('*')].filter((el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()));
      // Like a reader's text-size setting: the font and a fixed line height grow together (a px line height that stayed put
      // would make every line overflow and hide the real clipping).
      const cur = els.map((el) => { const cs = getComputedStyle(el); return { fs: parseFloat(cs.fontSize), lh: cs.lineHeight.endsWith('px') ? parseFloat(cs.lineHeight) : null }; });
      els.forEach((el, i) => {
        el.style.setProperty('font-size', `${cur[i].fs * textScale}px`, 'important');
        if (cur[i].lh) el.style.setProperty('line-height', `${cur[i].lh * textScale}px`, 'important');
      });
    }
    const keyOf = (el) => el.getAttribute('data-specimo-id') || `${el.tagName.toLowerCase()}:${(el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40)}`;
    const clipped = [];
    for (const el of document.body.querySelectorAll('*')) {
      const cs = getComputedStyle(el);
      const hides = /(hidden|clip)/.test(cs.overflow + cs.overflowX + cs.overflowY) || cs.textOverflow === 'ellipsis';
      if (!hides || !(el.textContent || '').trim()) continue;
      if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) clipped.push(keyOf(el));
      if (clipped.length >= 50) break;
    }
    return { clipped: [...new Set(clipped)], overflowX: document.documentElement.scrollWidth > window.innerWidth + 1 };
  }, { textScale, rtl });
}

/** Findings from the stress results: only what the app gets wrong and the approved design doesn't. */
export function stressFindings(screenKey, design, app) {
  const out = [];
  if (design.focus && app.focus) {
    const appKeys = app.focus.map((s) => s.key);
    const shared = design.focus.map((s) => s.key).filter((k) => appKeys.includes(k));
    const appOrder = appKeys.filter((k) => shared.includes(k));
    if (shared.join('\u0000') !== appOrder.join('\u0000')) out.push({ id: `${screenKey}|a11y:focus-order`, element: 'page', property: 'focus order', expected: shared.slice(0, 6).join(' → '), actual: appOrder.slice(0, 6).join(' → '), severity: 'warning', regression: true, message: `Keyboard (Tab) order differs from the design: design ${shared.slice(0, 6).join(' → ')}, app ${appOrder.slice(0, 6).join(' → ')}` });
    for (const s of design.focus) if (s.key && !s.key.includes(':') && !appKeys.includes(s.key)) out.push({ id: `${screenKey}|a11y:unreachable:${s.key}`, element: s.label, property: 'keyboard', expected: 'reachable with Tab', actual: 'not reachable', severity: 'error', regression: true, message: `${s.label} can't be reached with the keyboard in the app (it can in the design)` });
    const designVisible = new Map(design.focus.map((s) => [s.key, s.visible]));
    for (const s of app.focus) if (!s.visible && designVisible.get(s.key) === true) out.push({ id: `${screenKey}|a11y:focus-visible:${s.key}`, element: s.label, property: 'focus indicator', expected: 'visible', actual: 'none', severity: 'warning', regression: true, message: `${s.label} shows no focus indicator in the app (the design has one)` });
  }
  for (const [kind, label] of [['text', 'at 200% text size'], ['rtl', 'right-to-left']]) {
    if (!design[kind] || !app[kind]) continue;
    const ok = new Set(design[kind].clipped);
    for (const k of app[kind].clipped.filter((x) => !ok.has(x)).slice(0, 20)) out.push({ id: `${screenKey}|a11y:${kind}-clipped:${k}`, element: k, property: kind === 'text' ? 'text resize' : 'right-to-left', expected: 'not clipped', actual: 'clipped', severity: 'warning', regression: true, message: `${k} is clipped ${label} in the app (not in the design)` });
    if (app[kind].overflowX && !design[kind].overflowX) out.push({ id: `${screenKey}|a11y:${kind}-overflow`, element: 'page', property: kind === 'text' ? 'text resize' : 'right-to-left', expected: 'no sideways scrolling', actual: 'scrolls sideways', severity: 'warning', regression: true, message: `The page scrolls sideways ${label} in the app (the design doesn't)` });
  }
  return out;
}
