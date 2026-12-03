/**
 * Faithful web capture (DSGN-312, E13): `specimo import screens` keeps the page as the app renders it — its own
 * stylesheets and DOM — instead of rebuilding each element from computed styles. Rebuilding lost CSS-set SVG fills,
 * styled form controls, sticky headers and responsive layout; the page's own CSS keeps all of that.
 *
 * captureFaithfulInPage runs inside the page (self-contained: no imports, no closures). It returns the page's CSS per
 * stylesheet (with the URL relative paths resolve against), the DOM as a full <html> document without scripts, and the
 * URLs of every font and image it references, so Node can upload each once as an asset.
 */

/** In the page. */
export function captureFaithfulInPage(opts = {}) {
  const SKIP = [...(opts.hide ?? []), 'script', 'noscript', 'template', 'link', 'meta', 'base', 'style[data-specimo-freeze]', 'nextjs-portal', 'next-route-announcer', '[data-nextjs-toast]', '#__next-build-watcher', 'vite-error-overlay', '[data-specimo-skip]'];
  const abs = (u, base) => { try { return new URL(u, base).href; } catch { return null; } };

  // 1. CSS as written, in document order. Cross-origin sheets can't be read here: Node fetches them.
  const sheets = [];
  const external = [];
  const rulesOf = (sheet, base) => {
    const out = [];
    for (const r of sheet.cssRules) {
      if (r.type === 3 /* CSSImportRule */) {
        const href = abs(r.href, base);
        try {
          if (r.styleSheet) out.push(rulesOf(r.styleSheet, href ?? base));
        } catch {
          if (href) external.push(href);
        }
        continue;
      }
      out.push(r.cssText);
    }
    return out.join('\n');
  };
  for (const sheet of document.styleSheets) {
    const owner = sheet.ownerNode;
    if (owner && owner.hasAttribute && owner.hasAttribute('data-specimo-freeze')) continue;
    if (sheet.disabled) continue;
    const base = sheet.href || location.href;
    let text;
    try {
      text = rulesOf(sheet, base);
    } catch {
      if (sheet.href) external.push(sheet.href);
      continue;
    }
    const media = sheet.media && sheet.media.mediaText;
    sheets.push({ text: media && media !== 'all' ? `@media ${media} {\n${text}\n}` : text, base });
  }

  // 2. The DOM, with live state carried into the clone (the clone is taken before anything is removed, so lists line up).
  const live = document.documentElement;
  const clone = live.cloneNode(true);
  const pair = (sel) => [Array.from(live.querySelectorAll(sel)), Array.from(clone.querySelectorAll(sel))];
  const [liveFields, cloneFields] = pair('input, textarea, select');
  liveFields.forEach((el, i) => {
    const c = cloneFields[i];
    if (!c) return;
    if (el.tagName === 'SELECT') {
      Array.from(c.options).forEach((o, j) => { if (el.options[j] && el.options[j].selected) o.setAttribute('selected', ''); else o.removeAttribute('selected'); });
    } else if (el.tagName === 'TEXTAREA') c.textContent = el.value;
    else if (el.type === 'checkbox' || el.type === 'radio') { if (el.checked) c.setAttribute('checked', ''); else c.removeAttribute('checked'); }
    else if (el.type !== 'password' && el.type !== 'file') c.setAttribute('value', el.value);
  });
  const urls = new Set();
  const [liveImgs, cloneImgs] = pair('img');
  liveImgs.forEach((el, i) => {
    const c = cloneImgs[i];
    if (!c) return;
    const src = el.currentSrc || el.src;
    for (const a of ['srcset', 'sizes', 'loading', 'fetchpriority']) c.removeAttribute(a);
    if (src && !src.startsWith('data:')) { c.setAttribute('src', src); urls.add(src); }
  });
  for (const s of Array.from(clone.querySelectorAll('picture source'))) s.remove();
  // Canvases can't be serialized: keep what they show as an image.
  const [liveCanvas, cloneCanvas] = pair('canvas');
  liveCanvas.forEach((el, i) => {
    const c = cloneCanvas[i];
    if (!c) return;
    try {
      const img = document.createElement('img');
      img.src = el.toDataURL('image/png');
      img.setAttribute('width', String(el.width));
      img.setAttribute('height', String(el.height));
      if (el.className) img.className = el.className;
      if (el.getAttribute('style')) img.setAttribute('style', el.getAttribute('style'));
      c.replaceWith(img);
    } catch {}
  });
  for (const sel of SKIP) for (const el of Array.from(clone.querySelectorAll(sel))) el.remove();
  // Embedded pages can't load in a sandboxed preview: keep the space they take.
  for (const f of Array.from(clone.querySelectorAll('iframe, object, embed'))) {
    const d = document.createElement('div');
    d.setAttribute('data-specimo-embed', f.getAttribute('title') || f.tagName.toLowerCase());
    d.setAttribute('style', `${f.getAttribute('style') || ''};width:${f.getAttribute('width') ? `${f.getAttribute('width')}px` : '100%'};height:${f.getAttribute('height') ? `${f.getAttribute('height')}px` : '150px'};background:#f1f1f3`);
    if (f.className) d.className = f.className;
    f.replaceWith(d);
  }
  for (const el of Array.from(clone.querySelectorAll('*'))) {
    for (const a of Array.from(el.attributes)) {
      if (/^on/i.test(a.name)) el.removeAttribute(a.name);
      else if ((a.name === 'href' || a.name === 'src' || a.name === 'xlink:href') && /^\s*javascript:/i.test(a.value)) el.removeAttribute(a.name);
    }
    const st = el.getAttribute('style');
    if (st && st.includes('url(')) {
      el.setAttribute('style', st.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (m, q, u) => {
        if (/^(data:|#|blob:|about:)/i.test(u)) return m;
        const a = abs(u, location.href);
        if (!a) return m;
        urls.add(a);
        return `url("${a}")`;
      }));
    }
  }
  const attrs = (el) => Array.from(el.attributes).filter((a) => !/^on/i.test(a.name)).map((a) => ` ${a.name}="${a.value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`).join('');
  const body = clone.querySelector('body');
  const html = `<html${attrs(live)}><body${attrs(document.body)}>${body ? body.innerHTML : ''}</body></html>`;
  return {
    html,
    sheets,
    external: [...new Set(external)],
    urls: [...urls],
    title: document.title,
    width: window.innerWidth,
    height: Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0),
  };
}

/** The `url(...)` references of a CSS text, resolved against its base: [{ raw, url }]. data:, #fragment and blob: are left alone. */
export function cssUrls(text, base) {
  const out = [];
  for (const m of text.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)) {
    const u = m[2].trim();
    if (/^(data:|#|blob:|about:)/i.test(u)) continue;
    try { out.push({ raw: m[0], url: new URL(u, base).href }); } catch {}
  }
  return out;
}

/** Keeps the first copy of each stylesheet text, in order (pages of one app share most of their CSS). */
export function unionSheets(chunks) {
  const seen = new Set();
  const out = [];
  for (const c of chunks) {
    const t = c.trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out.join('\n\n');
}

/** Entrance animations start hidden: the stored screen shows every element at its end state. */
export const FREEZE_CSS = '*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;animation-iteration-count:1!important;transition-duration:0s!important;transition-delay:0s!important;caret-color:transparent}';

const EXT = { 'font/woff2': 'woff2', 'font/woff': 'woff', 'font/ttf': 'ttf', 'font/otf': 'otf', 'application/font-woff': 'woff', 'application/font-woff2': 'woff2', 'application/x-font-ttf': 'ttf', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/avif': 'avif', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico' };

/** An asset name from its content: the same file on every page and every run gets the same name. */
export function assetFor(buf, contentType, url, hash) {
  const mime = (contentType || '').split(';')[0].trim().toLowerCase();
  const fromUrl = (url.split(/[?#]/)[0].match(/\.([a-z0-9]{2,5})$/i)?.[1] ?? '').toLowerCase();
  const ext = EXT[mime] ?? (fromUrl || 'bin');
  const kind = /^font\/|font-woff|x-font/.test(mime) || ['woff', 'woff2', 'ttf', 'otf'].includes(ext) ? 'font' : 'img';
  const name = `${kind}-${hash.slice(0, 16)}`;
  const mimeType = mime || (kind === 'font' ? `font/${ext}` : `image/${ext === 'jpg' ? 'jpeg' : ext}`);
  return { name, filename: `${name}.${ext}`, mimeType };
}

/** Replaces every occurrence of each URL (raw and HTML-escaped) in a text. */
export function replaceUrls(text, map) {
  let out = text;
  // Longest first, so "/a.png" never rewrites part of "/a.png?w=2".
  for (const [url, name] of [...map].sort((x, y) => y[0].length - x[0].length)) {
    for (const v of new Set([url, url.replace(/&/g, '&amp;')])) out = out.split(v).join(`asset:${name}`);
  }
  return out;
}

/**
 * Captures each route faithfully and imports the screens (DSGN-312). Fonts and images are fetched through the page's
 * browser context (so signed-in assets work), uploaded once each by content hash, and referenced as asset:<name>.
 * @param {{ baseURL: string, routes: { route: string, key?: string, name?: string }[], viewport?: { width: number, height: number },
 *   storageState?: string, api: string, token: string, dryRun?: boolean, source?: string, chromium?: any, log?: (s: string) => void,
 *   allowStatus?: number[], hide?: string[], userAgent?: string, keyForRoute: (r: string) => string, routeOf: (r: string) => string }} o
 */
export async function importScreensFaithful(o) {
  const { createHash } = await import('node:crypto');
  const log = o.log ?? (() => {});
  const h = { authorization: `Bearer ${o.token}`, 'content-type': 'application/json', 'user-agent': o.userAgent ?? 'specimo-check' };
  const who = await fetch(`${o.api}/api/v1/whoami`, { headers: h });
  if (!who.ok) throw new Error(who.status === 401 ? 'the token was rejected' : `Specimo answered ${who.status}`);
  const { projectId } = await who.json();
  const chromium = o.chromium ?? (await import('playwright-core')).chromium;
  const browser = await chromium.launch();
  const screens = [];
  const problems = [];
  const chunks = [];
  const assets = new Map(); // name -> { name, filename, mimeType, data }
  const byUrl = new Map(); // url -> asset name (or null when it couldn't be fetched)
  const skipped = [];
  const MAX_ASSET = 5 * 1024 * 1024;
  try {
    const ctx = await browser.newContext({ viewport: o.viewport ?? { width: 1280, height: 800 }, deviceScaleFactor: 1, reducedMotion: 'reduce', ...(o.storageState ? { storageState: o.storageState } : {}) });
    const page = await ctx.newPage();
    const fetchAsset = async (url) => {
      if (byUrl.has(url)) return byUrl.get(url);
      let name = null;
      try {
        const res = await ctx.request.get(url, { timeout: 20_000 });
        if (res.ok()) {
          const buf = Buffer.from(await res.body());
          if (buf.length > MAX_ASSET) skipped.push(`${url} (${Math.round(buf.length / 1024)} KB, over 5 MB)`);
          else {
            const a = assetFor(buf, res.headers()['content-type'], url, createHash('sha256').update(buf).digest('hex'));
            if (!assets.has(a.name)) assets.set(a.name, { ...a, data: buf.toString('base64') });
            name = a.name;
          }
        } else skipped.push(`${url} (HTTP ${res.status()})`);
      } catch (e) {
        skipped.push(`${url} (${e.message.split('\n')[0]})`);
      }
      byUrl.set(url, name);
      return name;
    };
    /** One stylesheet with every url() turned into an asset reference. */
    const inlineCss = async (text, base) => {
      let out = text;
      for (const { raw, url } of cssUrls(text, base)) {
        const name = await fetchAsset(url);
        if (name) out = out.split(raw).join(`url(asset:${name})`);
      }
      return out;
    };
    for (const r of o.routes) {
      const url = new URL(r.route, o.baseURL).href;
      try {
        const res = await page.goto(url, { waitUntil: 'load', timeout: 45_000 });
        await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => {}); // apps that keep polling never go idle
        if (res && res.status() >= 400 && !(o.allowStatus ?? []).includes(res.status())) throw new Error(`HTTP ${res.status()} (pass --allow-status ${res.status()} to import it anyway)`);
        await page.evaluate(() => document.fonts?.ready);
        // Entrance animations end at once, so what's captured is the final state.
        await page.evaluate((css) => { const s = document.createElement('style'); s.setAttribute('data-specimo-freeze', ''); s.textContent = css; document.head.appendChild(s); }, FREEZE_CSS);
        await page.waitForTimeout(400);
        const c = await page.evaluate(captureFaithfulInPage, { hide: o.hide ?? [] });
        for (const s of c.sheets) chunks.push(await inlineCss(s.text, s.base));
        for (const ext of c.external) {
          try {
            const res = await ctx.request.get(ext, { timeout: 20_000 });
            if (res.ok()) chunks.push(await inlineCss(await res.text(), ext));
            else skipped.push(`${ext} (HTTP ${res.status()})`);
          } catch (e) { skipped.push(`${ext} (${e.message.split('\n')[0]})`); }
        }
        const map = new Map();
        for (const u of c.urls) { const n = await fetchAsset(u); if (n) map.set(u, n); }
        const html = replaceUrls(c.html, map);
        const key = r.key ?? o.keyForRoute(r.route);
        const name = r.name ?? (c.title?.split(/\s[|·–—-]\s|\s\|\s?/)[0].replace(/[\s\W]+$/u, '').trim() || key);
        if (Buffer.byteLength(html) > 1024 * 1024) throw new Error(`the page is ${Math.round(Buffer.byteLength(html) / 1024)} KB of HTML after capture (the limit is 1 MB per screen)`);
        screens.push({ key, name, route: o.routeOf(r.route), html, captured: true });
        log(`  captured ${r.route} → ${key} (${Math.round(Buffer.byteLength(html) / 1024)} KB, ${c.urls.length} image(s))`);
      } catch (e) {
        problems.push({ route: r.route, error: e.message.split('\n')[0] });
        log(`  ✗ ${r.route}: ${e.message.split('\n')[0]}`);
      }
    }
  } finally {
    await browser.close();
  }
  if (!screens.length) return { projectId, applied: false, problems, plan: null };
  const css = `${unionSheets(chunks)}\n\n/* Specimo: animations shown at their end state */\n${FREEZE_CSS}\n`;
  const all = [...assets.values()];
  log(`  app stylesheet ${Math.round(Buffer.byteLength(css) / 1024)} KB · ${all.length} asset(s)${skipped.length ? ` · ${skipped.length} not fetched` : ''}`);
  for (const sk of skipped.slice(0, 5)) log(`    not fetched: ${sk}`);
  const post = async (body) => {
    const res = await fetch(`${o.api}/api/v1/projects/${projectId}/import`, { method: 'POST', headers: h, body: JSON.stringify({ platform: 'web', source: o.source, ...body }) });
    return { res, body: await res.json().catch(() => ({})) };
  };
  // Assets go ahead in batches (the import takes 40 at a time); a dry run uploads nothing.
  let batch = [];
  let size = 0;
  const flush = async () => {
    if (!batch.length) return null;
    const r = await post({ dryRun: false, assets: batch });
    batch = [];
    size = 0;
    return r.res.ok ? null : errorText(r.body, r.res.status);
  };
  if (!o.dryRun) {
    for (const a of all) {
      if (batch.length >= 40 || size + a.data.length > 40_000_000) { const err = await flush(); if (err) return { projectId, applied: false, problems, error: err, plan: null }; }
      batch.push(a);
      size += a.data.length;
    }
    const err = await flush();
    if (err) return { projectId, applied: false, problems, error: err, plan: null };
  }
  const { res, body } = await post({ dryRun: !!o.dryRun, stylesheet: { css }, screens });
  if (!res.ok) return { projectId, applied: false, problems, error: errorText(body, res.status), plan: body.plan ?? null };
  return { projectId, problems, skipped, assets: all.length, ...body };
}

function errorText(body, status) {
  const issue = body.issues?.[0] ?? body.errors?.[0];
  return `${body.message ?? `Specimo answered ${status}`}${issue ? ` (${[issue.path].flat().join('.')}: ${issue.message})` : ''}`;
}
