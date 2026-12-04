/**
 * `specimo import screens` (DSGN-250, E13): capture what a running web app renders, as Specimo's platform-neutral
 * capture tree (format 1), and send it to the import API, which maps values to tokens and builds the screen.
 *
 * captureInPage runs inside the page (it must stay self-contained): it walks the DOM from <body>, keeps visible
 * elements, their text, ids (data-specimo-id, data-testid, id), accessible names, class names (for component
 * recognition on the server) and only the computed styles that matter: those that differ from the browser's default
 * for that tag, and inherited ones only where they change from the parent.
 */
import { applyIdentity } from './components-file.js';

/** In the page. Returns { width, height, title, root } or throws. */
export function captureInPage(opts = {}) {
  const maxNodes = opts.maxNodes ?? 4000;
  const maxImageBytes = opts.maxImageBytes ?? 120_000;
  // Screens are limited to 1 MB: images share a budget, the rest keep their alt text.
  let imageBudget = opts.imageBudget ?? 600_000;
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'LINK', 'META', 'HEAD', 'IFRAME', 'OBJECT', 'EMBED', 'CANVAS', 'VIDEO', 'AUDIO']);
  const ROOT_DEFAULTS = { 'font-weight': '400', 'font-style': 'normal', 'letter-spacing': 'normal', 'text-align': 'start', 'text-transform': 'none', 'white-space': 'normal' };
  const INHERITED = ['color', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'text-align', 'text-transform', 'white-space'];
  const OWN = ['display', 'flex-direction', 'flex-wrap', 'align-items', 'align-self', 'justify-content', 'flex-grow', 'flex-shrink', 'flex-basis', 'gap', 'row-gap', 'column-gap', 'grid-template-columns', 'grid-template-rows', 'grid-column', 'grid-row',
    'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
    'background-color', 'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width', 'border-top-style', 'border-top-color',
    'border-top-left-radius', 'box-shadow', 'opacity', 'overflow', 'position', 'top', 'right', 'bottom', 'left', 'z-index', 'object-fit', 'text-decoration-line', 'max-width', 'list-style-type'];
  const SIZED = new Set(['IMG', 'SVG', 'INPUT', 'SELECT', 'TEXTAREA', 'BUTTON', 'HR', 'PICTURE']);
  const defaults = new Map();
  // Browser defaults come from a blank document: the app's own reset (e.g. Tailwind preflight) must count as a style,
  // or a fresh page would fall back to the browser's margins, underlines and fonts.
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:absolute;left:-99999px;top:0;width:1200px;height:800px;visibility:hidden;border:0';
  document.documentElement.appendChild(frame);
  const blank = frame.contentDocument;
  blank.open();
  blank.write('<!doctype html><html><head></head><body></body></html>');
  blank.close();
  const sandbox = blank.body;
  // Elements whose browser styles don't inherit (links, form controls, headings…): always keep their text styles.
  const UA_TEXT = new Set(['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'SMALL', 'STRONG', 'B', 'EM', 'I', 'TH', 'CODE', 'PRE', 'SUMMARY', 'MARK', 'SUB', 'SUP', 'LEGEND', 'OPTION']);
  const defaultsFor = (tag) => {
    if (!defaults.has(tag)) {
      const el = blank.createElement(tag);
      if (tag === 'a') el.setAttribute('href', '#');
      sandbox.appendChild(el);
      const cs = frame.contentWindow.getComputedStyle(el);
      const d = {};
      for (const p of OWN) d[p] = cs.getPropertyValue(p);
      defaults.set(tag, d);
      el.remove();
    }
    return defaults.get(tag);
  };
  const rootDefault = (p) => frame.contentWindow.getComputedStyle(blank.body).getPropertyValue(p);
  let count = 0;
  // Most apps set border-box on everything (Tailwind's preflight does); record it once instead of per element.
  const sample = [...document.querySelectorAll('body *')].slice(0, 400);
  const borderBox = sample.filter((e) => getComputedStyle(e).boxSizing === 'border-box').length;
  const baseBoxSizing = sample.length && borderBox / sample.length > 0.6 ? 'border-box' : 'content-box';
  const idOf = (el) => el.getAttribute('data-specimo-id') || el.getAttribute('data-testid') || el.getAttribute('data-test-id') || (el.id && !/^[:_]|^\d|^radix-|^headlessui-/.test(el.id) ? el.id : null);
  const visible = (el, cs) => cs.display !== 'none' && cs.visibility !== 'hidden' && !(el.getClientRects().length === 0 && el.tagName !== 'BR');
  const imageData = (img) => {
    try {
      if (!img.complete || !img.naturalWidth) return null;
      const c = document.createElement('canvas');
      const scale = Math.min(1, 800 / Math.max(img.naturalWidth, img.naturalHeight));
      c.width = Math.max(1, Math.round(img.naturalWidth * scale));
      c.height = Math.max(1, Math.round(img.naturalHeight * scale));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      const url = c.toDataURL('image/webp', 0.82);
      if (url.length > maxImageBytes || url.length > imageBudget) return null;
      imageBudget -= url.length;
      return url;
    } catch { return null; } // cross-origin images taint the canvas
  };

  const walk = (el, parentCs) => {
    if (count >= maxNodes || SKIP.has(el.tagName)) return null;
    const cs = getComputedStyle(el);
    if (!visible(el, cs)) return null;
    count++;
    const tag = el.tagName.toLowerCase();
    const node = { tag: tag === 'body' ? 'main' : tag };
    const style = {};
    const def = defaultsFor(tag === 'svg' ? 'span' : tag);
    for (const p of OWN) {
      const v = cs.getPropertyValue(p);
      if (!v || v === def[p]) continue;
      if (p.startsWith('border-') && p.endsWith('-width') && v === '0px') continue;
      if ((p === 'border-top-style' || p === 'border-top-color') && cs.getPropertyValue('border-top-width') === '0px') continue;
      if (p === 'background-color' && /rgba\(0, 0, 0, 0\)|transparent/.test(v)) continue;
      if (p === 'box-shadow' && v === 'none') continue;
      // Flex and grid items are blockified by the browser; that isn't a style the app set.
      if (p === 'display' && v === 'block' && parentCs && /flex|grid/.test(parentCs.display)) continue;
      style[p === 'border-top-left-radius' ? 'border-radius' : p === 'border-top-style' ? 'border-style' : p === 'border-top-color' ? 'border-color' : p] = v;
    }
    for (const p of INHERITED) {
      const v = cs.getPropertyValue(p);
      if (!parentCs ? (ROOT_DEFAULTS[p] ?? rootDefault(p)) !== v : v !== parentCs.getPropertyValue(p) || (UA_TEXT.has(el.tagName) && p !== 'text-align' && p !== 'white-space')) style[p] = v;
    }
    if (cs.boxSizing !== baseBoxSizing) style['box-sizing'] = cs.boxSizing;
    if (SIZED.has(el.tagName)) {
      const r = el.getBoundingClientRect();
      style.width = `${Math.round(r.width)}px`;
      if (el.tagName !== 'HR' || r.height) style.height = `${Math.round(r.height)}px`;
    }
    if (Object.keys(style).length) node.style = style;
    const id = idOf(el);
    if (id) node.id = id.slice(0, 120);
    const role = el.getAttribute('role');
    if (role) node.role = role;
    const label = el.getAttribute('aria-label') || (el.tagName === 'IMG' ? el.getAttribute('alt') : null) || (el.tagName === 'svg' ? el.querySelector('title')?.textContent : null);
    if (label) node.label = label.trim().slice(0, 500);
    const cls = [...el.classList].filter((c) => c.length <= 120).slice(0, 40);
    if (cls.length) node.classes = cls;
    const comp = el.getAttribute('data-specimo-component');
    if (comp) node.component = comp;
    const attrs = {};
    for (const a of ['href', 'type', 'placeholder', 'name', 'for', 'alt']) {
      const v = el.getAttribute(a);
      if (v !== null) attrs[a] = a === 'href' && /^https?:/i.test(v) && new URL(v, location.href).origin === location.origin ? new URL(v, location.href).pathname : v;
    }
    if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio') && el.checked) attrs.checked = '';
    if (el.tagName === 'IMG') {
      const data = imageData(el);
      if (data) attrs.src = data;
    }
    if (el.tagName === 'svg' || el.tagName === 'SVG') {
      // Icons: keep them as images (inline SVG markup isn't screen HTML).
      const xml = new XMLSerializer().serializeToString(el);
      node.tag = 'img';
      node.style = { width: style.width ?? `${Math.round(el.getBoundingClientRect().width)}px`, height: style.height ?? `${Math.round(el.getBoundingClientRect().height)}px` };
      if (xml.length <= Math.min(maxImageBytes, imageBudget)) {
        attrs.src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(xml)))}`;
        imageBudget -= attrs.src.length;
      }
      if (Object.keys(attrs).length) node.attrs = attrs;
      return node;
    }
    if (Object.keys(attrs).length) node.attrs = attrs;
    // Children: ::before, elements and text in order, ::after. A lone text child becomes `text`.
    const kids = [];
    const pseudo = (which) => {
      const ps = getComputedStyle(el, which);
      const content = ps.content;
      if (!content || content === 'none' || content === 'normal' || ps.display === 'none') return null;
      const text = /^["'](.*)["']$/.test(content) ? content.slice(1, -1) : '';
      const pst = {};
      for (const p of ['display', 'position', 'top', 'right', 'bottom', 'left', 'width', 'height', 'background-color', 'border-top-width', 'border-top-style', 'border-top-color', 'border-top-left-radius', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'flex-grow', 'flex-basis', 'color', 'font-size', 'font-weight']) {
        const v = ps.getPropertyValue(p);
        if (v && v !== 'auto' && v !== 'normal' && v !== '0px' && v !== 'none' && !/rgba\(0, 0, 0, 0\)/.test(v) && !(p === 'display' && v === 'inline')) pst[p === 'border-top-left-radius' ? 'border-radius' : p] = v;
      }
      if (!text && !Object.keys(pst).some((k) => /width|height|background|border/.test(k))) return null;
      return { tag: 'span', ...(text ? { text } : {}), style: { display: 'inline-block', ...pst } };
    };
    const before = pseudo('::before');
    if (before) kids.push(before);
    for (const c of el.childNodes) {
      if (c.nodeType === 3) {
        const t = c.textContent.replace(/\s+/g, ' ');
        if (t.trim()) kids.push({ tag: '#text', text: t.slice(0, 5000) });
      } else if (c.nodeType === 1) {
        const k = walk(c, cs);
        if (k) kids.push(k);
      }
    }
    const after = pseudo('::after');
    if (after) kids.push(after);
    if (kids.length === 1 && kids[0].tag === '#text') node.text = kids[0].text.trim();
    else if (kids.length) node.children = kids.map((k, i) => (k.tag === '#text' ? { ...k, text: i === 0 ? k.text.replace(/^\s+/, '') : i === kids.length - 1 ? k.text.replace(/\s+$/, '') : k.text } : k));
    return node;
  };

  /**
   * A component is what it is, not where it stood: its place on the page (position, offsets, margins, flex placement)
   * belongs to the screen that used it. And a size is kept only when the app set one: the element is asked for its
   * natural size, and a width or height that does not change is the browser's layout, not a style.
   */
  const standAlone = (el, node) => {
    const s = node.style ?? {};
    for (const p of ['position', 'top', 'right', 'bottom', 'left', 'z-index', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'align-self', 'flex-grow', 'flex-shrink', 'flex-basis']) delete s[p];
    const before = el.getBoundingClientRect();
    const natural = (prop) => {
      const prev = el.style.getPropertyValue(prop), priority = el.style.getPropertyPriority(prop);
      el.style.setProperty(prop, 'auto', 'important');
      const r = el.getBoundingClientRect();
      if (prev) el.style.setProperty(prop, prev, priority); else el.style.removeProperty(prop);
      return prop === 'width' ? r.width : r.height;
    };
    if (s.width !== undefined) {
      if (Math.abs(natural('width') - before.width) < 1) delete s.width;
      else {
        const parent = el.parentElement, pcs = parent ? getComputedStyle(parent) : null;
        const inner = parent ? parent.clientWidth - parseFloat(pcs.paddingLeft) - parseFloat(pcs.paddingRight) : NaN;
        s.width = Math.abs(inner - before.width) <= 1 ? '100%' : `${Math.round(before.width)}px`;
      }
    }
    if (s.height !== undefined && Math.abs(natural('height') - before.height) < 1) delete s.height;
    if (Object.keys(s).length) node.style = s; else delete node.style;
  };

  try {
    if (opts.components) {
      // Component mode: each matching element is a variant candidate, captured as if it stood alone.
      const found = [];
      const selectors = { ...opts.components };
      for (const el of document.querySelectorAll('[data-specimo-component]')) {
        const key = el.getAttribute('data-specimo-component');
        if (!(key in selectors)) selectors[key] = `[data-specimo-component="${key}"]`;
      }
      for (const [key, selector] of Object.entries(selectors)) {
        let els = [];
        try { els = [...document.querySelectorAll(selector)].slice(0, 12); } catch { found.push({ key, error: `invalid selector ${selector}` }); continue; }
        for (const el of els) {
          count = 0;
          const node = walk(el, null);
          if (!node) continue;
          delete node.component;
          standAlone(el, node);
          const variant = el.getAttribute('data-specimo-variant') || [...el.classList].map((c) => c.split('--')[1]).find(Boolean) || null;
          found.push({ key, variant, node });
        }
      }
      return { components: found };
    }
    const root = walk(document.body, null) ?? { tag: 'main' };
    // Web fonts the page actually uses (same-origin stylesheets; next/font and self-hosted fonts are), so the import
    // can carry the files and the screen renders in the app's typography.
    const used = new Set();
    const collect = (n) => { const f = n.style?.['font-family']; if (f) used.add(f.split(',')[0].trim().replace(/^["']|["']$/g, '')); (n.children ?? []).forEach(collect); };
    collect(root);
    const fontFaces = [];
    for (const sheet of document.styleSheets) {
      let rules;
      try { rules = sheet.cssRules; } catch { continue; }
      for (const r of rules) {
        if (r.type !== CSSRule.FONT_FACE_RULE) continue;
        const family = r.style.getPropertyValue('font-family').trim().replace(/^["']|["']$/g, '');
        if (!used.has(family)) continue;
        const srcs = [...r.style.getPropertyValue('src').matchAll(/url\(["']?([^"')]+)["']?\)\s*(?:format\(["']?([a-z0-9-]+)["']?\))?/gi)].map((m) => ({ url: new URL(m[1], sheet.href || location.href).href, format: m[2] || '' }));
        const best = srcs.find((x) => /woff2/.test(x.format) || /\.woff2(\?|$)/.test(x.url)) || srcs[0];
        if (best && fontFaces.length < 16) fontFaces.push({ family, url: best.url, weight: r.style.getPropertyValue('font-weight') || '400', style: r.style.getPropertyValue('font-style') || 'normal', unicodeRange: r.style.getPropertyValue('unicode-range') || '', display: r.style.getPropertyValue('font-display') || 'swap' });
      }
    }
    return { width: window.innerWidth, height: Math.max(document.documentElement.scrollHeight, window.innerHeight), title: document.title, truncated: count >= maxNodes, boxSizing: baseBoxSizing, fontFaces, root };
  } finally {
    frame.remove();
  }
}

/** Groups captured elements into components: identical captures collapse, variants are named and unique. */
export function groupComponents(found) {
  const byKey = new Map();
  for (const f of found) {
    if (f.error || !f.node) continue;
    const list = byKey.get(f.key) ?? [];
    const sig = JSON.stringify({ ...f.node, text: undefined, children: f.node.children?.filter((c) => c.tag !== '#text') });
    if (list.some((v) => v.sig === sig)) continue;
    let name = (f.variant || (list.length ? `variant-${list.length + 1}` : 'default')).toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 64) || 'default';
    for (let i = 2; list.some((v) => v.name === name); i++) name = `${name}-${i}`;
    list.push({ name, sig, capture: f.node });
    byKey.set(f.key, list);
  }
  return [...byKey.entries()].map(([key, vs]) => ({ key, name: key.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase()), variants: vs.map(({ name, capture }) => ({ name, capture })) }));
}

/**
 * Captures components from pages of a running app (selectors per key, plus anything marked data-specimo-component)
 * and imports them. @param {{ baseURL: string, routes: string[], components: Record<string,string>, viewport?: object,
 * storageState?: string, api: string, token: string, dryRun?: boolean, source?: string, chromium?: any, log?: (s: string) => void, userAgent?: string }} o
 */
export async function importComponents(o) {
  const log = o.log ?? (() => {});
  const h = { authorization: `Bearer ${o.token}`, 'content-type': 'application/json', 'user-agent': o.userAgent ?? 'specimo-check' };
  const who = await fetch(`${o.api}/api/v1/whoami`, { headers: h });
  if (!who.ok) throw new Error(who.status === 401 ? 'the token was rejected' : `Specimo answered ${who.status}`);
  const { projectId } = await who.json();
  const chromium = o.chromium ?? (await import('playwright-core')).chromium;
  const browser = await chromium.launch();
  const found = [];
  const problems = [];
  try {
    const ctx = await browser.newContext({ viewport: o.viewport ?? { width: 1280, height: 800 }, deviceScaleFactor: 1, reducedMotion: 'reduce', ...(o.storageState ? { storageState: o.storageState } : {}) });
    const page = await ctx.newPage();
    for (const route of o.routes) {
      try {
        const res = await page.goto(new URL(route, o.baseURL).href, { waitUntil: 'load', timeout: 45_000 });
        await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => {});
        if (res && res.status() >= 400) throw new Error(`HTTP ${res.status()}`);
        const r = await page.evaluate(captureInPage, { components: o.components ?? {} });
        for (const f of r.components) if (f.node) for (const child of f.node.children ?? []) applyIdentity(o.componentsFile ?? null, child); // DSGN-316: instances inside a component
        found.push(...r.components);
        for (const e of r.components.filter((x) => x.error)) problems.push({ route, error: e.error });
      } catch (e) {
        problems.push({ route, error: e.message.split('\n')[0] });
        log(`  ✗ ${route}: ${e.message.split('\n')[0]}`);
      }
    }
  } finally {
    await browser.close();
  }
  const components = groupComponents(found);
  for (const c of components) log(`  ${c.key}: ${c.variants.map((v) => v.name).join(', ')}`);
  if (!components.length) return { projectId, applied: false, problems, plan: null, error: 'no components found (pass --component key=selector, or mark elements with data-specimo-component)' };
  const res = await fetch(`${o.api}/api/v1/projects/${projectId}/import`, { method: 'POST', headers: h, body: JSON.stringify({ platform: o.platform === 'react-native' ? 'react-native' : 'web', source: o.source, dryRun: !!o.dryRun, components }) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) return { projectId, applied: false, problems, error: errorText(body, res.status), plan: body.plan ?? null };
  return { projectId, problems, ...body };
}

/** The API's error, with the first validation issue when there is one. */
function errorText(body, status) {
  const issue = body.issues?.[0] ?? body.errors?.[0];
  return `${body.message ?? `Specimo answered ${status}`}${issue ? ` (${[issue.path].flat().join('.')}: ${issue.message})` : ''}`;
}

/** `/` → home, `/events/123` → events-123, `/dashboard?as=specialist` → dashboard-as-specialist (DSGN-311: the query is kept). */
export function keyForRoute(route) {
  const [p0, q = ''] = route.split('#')[0].split('?');
  const p = p0.replace(/^\/+|\/+$/g, '') || 'home';
  return `${p}${q ? `-${q}` : ''}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64).replace(/-$/, '') || 'home';
}

/**
 * DSGN-311: `--route` values: `/events`, `/events=key`, `/dashboard?as=specialist`, `/dashboard?as=specialist=key`.
 * Query parameters use "=" too, so a trailing "=key" counts only when there is one "=" more than the parameters need.
 */
export function parseRouteArg(arg) {
  const q = arg.indexOf('?');
  if (q < 0) {
    const i = arg.indexOf('=');
    return i < 0 ? { route: arg } : { route: arg.slice(0, i), key: arg.slice(i + 1) };
  }
  const query = arg.slice(q + 1);
  const params = query.split('&').filter(Boolean).length;
  const eq = (query.match(/=/g) ?? []).length;
  if (eq <= params) return { route: arg };
  const i = arg.lastIndexOf('=');
  return { route: arg.slice(0, i), key: arg.slice(i + 1) };
}

/** The route a screen keeps: path and query (the same page for two roles is two routes), never the #fragment. */
export const routeOf = (route) => route.split('#')[0] || '/';

/**
 * DSGN-318: what an agent needs to rebuild a screen by hand — a full-page picture and the values the browser measured
 * (every element's box and computed styles) — written to a folder. Nothing is sent to Specimo.
 * @param {{ baseURL: string, routes: { route: string, key?: string }[], dir: string, viewport?: { width: number, height: number },
 *   storageState?: string, hide?: string[], allowStatus?: number[], chromium?: any, log?: (s: string) => void }} o
 */
export async function captureReference(o) {
  const log = o.log ?? (() => {});
  const fs = await import('node:fs');
  const path = await import('node:path');
  const chromium = o.chromium ?? (await import('playwright-core')).chromium;
  const viewport = o.viewport ?? { width: 1280, height: 800 };
  const hidden = (o.hide ?? []).filter((x) => typeof x === 'string' && x.trim() && !/[{}<>]/.test(x));
  fs.mkdirSync(o.dir, { recursive: true });
  const browser = await chromium.launch();
  const files = [];
  const problems = [];
  try {
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: 'reduce', ...(o.storageState ? { storageState: o.storageState } : {}) });
    const page = await ctx.newPage();
    for (const r of o.routes) {
      try {
        const res = await page.goto(new URL(r.route, o.baseURL).href, { waitUntil: 'load', timeout: 45_000 });
        await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => {});
        if (res && res.status() >= 400 && !(o.allowStatus ?? []).includes(res.status())) throw new Error(`HTTP ${res.status()} (pass --allow-status ${res.status()} to capture it anyway)`);
        if (hidden.length) await page.addStyleTag({ content: `${hidden.join(',')}{display:none!important}` });
        await page.evaluate(() => document.fonts?.ready);
        // Images stay out of the file: the picture shows them, and their size and source are on the element.
        const c = await page.evaluate(captureInPage, { maxImageBytes: 0, imageBudget: 0 });
        const key = r.key ?? keyForRoute(r.route);
        const base = path.join(o.dir, `${key}.${viewport.width}`);
        await page.screenshot({ path: `${base}.png`, fullPage: true });
        fs.writeFileSync(`${base}.json`, JSON.stringify({ route: routeOf(r.route), key, title: c.title, width: c.width, height: c.height, truncated: c.truncated, fonts: (c.fontFaces ?? []).map((f) => ({ family: f.family, weight: f.weight, style: f.style, url: f.url })), root: c.root }, null, 1));
        files.push({ key, route: r.route, image: `${base}.png`, values: `${base}.json`, height: c.height });
        log(`  ${r.route} → ${base}.png, ${base}.json (${c.width} x ${c.height})`);
      } catch (e) {
        problems.push({ route: r.route, error: e.message.split('\n')[0] });
        log(`  ✗ ${r.route}: ${e.message.split('\n')[0]}`);
      }
    }
  } finally {
    await browser.close();
  }
  return { files, problems };
}

/**
 * Captures each route of a running app and imports the screens.
 * @param {{ baseURL: string, routes: { route: string, key?: string, name?: string }[], viewport?: { width: number, height: number },
 *   storageState?: string, api: string, token: string, dryRun?: boolean, source?: string, chromium?: any, log?: (s: string) => void, allowStatus?: number[],
 *   userAgent?: string }} o
 */
export async function importScreens(o) {
  // DSGN-312: web pages are captured faithfully (their own CSS and DOM). The element-tree rebuild below is kept for
  // React Native web apps, whose screens are converted for the native exports.
  if (o.platform !== 'react-native') {
    const { importScreensFaithful } = await import('./faithful.js');
    return importScreensFaithful({ ...o, keyForRoute, routeOf });
  }
  const log = o.log ?? (() => {});
  const h = { authorization: `Bearer ${o.token}`, 'content-type': 'application/json', 'user-agent': o.userAgent ?? 'specimo-check' };
  const who = await fetch(`${o.api}/api/v1/whoami`, { headers: h });
  if (!who.ok) throw new Error(who.status === 401 ? 'the token was rejected' : `Specimo answered ${who.status}`);
  const { projectId } = await who.json();
  const chromium = o.chromium ?? (await import('playwright-core')).chromium;
  const browser = await chromium.launch();
  const screens = [];
  const problems = [];
  const faces = new Map(); // url → face
  try {
    const ctx = await browser.newContext({ viewport: o.viewport ?? { width: 1280, height: 800 }, deviceScaleFactor: 1, reducedMotion: 'reduce', ...(o.storageState ? { storageState: o.storageState } : {}) });
    const page = await ctx.newPage();
    for (const r of o.routes) {
      const url = new URL(r.route, o.baseURL).href;
      try {
        const res = await page.goto(url, { waitUntil: 'load', timeout: 45_000 });
        await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => {}); // apps that keep polling never go idle
        // DSGN-311: error pages can be imported on purpose (--allow-status 404).
        if (res && res.status() >= 400 && !(o.allowStatus ?? []).includes(res.status())) throw new Error(`HTTP ${res.status()} (pass --allow-status ${res.status()} to import it anyway)`);
        await page.evaluate(() => document.fonts?.ready);
        const c = await page.evaluate(captureInPage, {});
        applyIdentity(o.componentsFile ?? null, c.root); // DSGN-316
        for (const f of c.fontFaces ?? []) if (!faces.has(f.url)) faces.set(f.url, f);
        const key = r.key ?? keyForRoute(r.route);
        screens.push({ faces: c.fontFaces ?? [], key, name: r.name ?? (c.title?.split(/\s[|·–—-]\s|\s\|\s?/)[0].replace(/[\s\W]+$/u, '').trim() || key), route: routeOf(r.route), capture: { format: 1, platform: o.platform === 'react-native' ? 'react-native' : 'web', width: c.width, height: c.height, boxSizing: c.boxSizing, root: c.root } });
        log(`  captured ${r.route} → ${key}${c.truncated ? ' (large page: first 4000 elements)' : ''}`);
      } catch (e) {
        problems.push({ route: r.route, error: e.message.split('\n')[0] });
        log(`  ✗ ${r.route}: ${e.message.split('\n')[0]}`);
      }
    }
  } finally {
    await browser.close();
  }
  if (!screens.length) return { projectId, applied: false, problems, plan: null };
  // Fonts: download each face once (≤ 400 KB), upload as an asset, point @font-face rules at it.
  const assets = [];
  const assetFor = new Map();
  for (const f of faces.values()) {
    try {
      const res = await fetch(f.url);
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 400_000) continue;
      const ext = (f.url.match(/\.(woff2|woff|ttf|otf)(\?|$)/i)?.[1] ?? 'woff2').toLowerCase();
      const slug = `${f.family}-${f.weight}-${f.style}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
      let name = `font-${slug}`;
      for (let i = 2; assets.some((a) => a.name === name); i++) name = `font-${slug}-${i}`;
      assets.push({ name, filename: `${name}.${ext}`, mimeType: `font/${ext}`, data: buf.toString('base64') });
      assetFor.set(f.url, { name, ext });
    } catch {}
  }
  const faceCss = (list) => list.filter((f) => assetFor.has(f.url)).map((f) => { const a = assetFor.get(f.url); return `@font-face { font-family: "${f.family}"; src: url(asset:${a.name}) format("${a.ext === 'ttf' ? 'truetype' : a.ext === 'otf' ? 'opentype' : a.ext}"); font-weight: ${f.weight}; font-style: ${f.style}; font-display: ${f.display};${f.unicodeRange ? ` unicode-range: ${f.unicodeRange};` : ''} }`; }).join('\n');
  const payloadScreens = screens.map(({ faces: list, ...s }) => ({ ...s, ...(faceCss(list) ? { headCss: faceCss(list) } : {}) }));
  if (assets.length) log(`  ${assets.length} font file(s) included`);
  const res = await fetch(`${o.api}/api/v1/projects/${projectId}/import`, { method: 'POST', headers: h, body: JSON.stringify({ platform: o.platform === 'react-native' ? 'react-native' : 'web', source: o.source, dryRun: !!o.dryRun, screens: payloadScreens, assets }) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) return { projectId, applied: false, problems, error: errorText(body, res.status), plan: body.plan ?? null };
  return { projectId, problems, ...body };
}
