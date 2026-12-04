/**
 * Native import (DSGN-256, E13): a native snapshot — elements with role, label, text and frame in pt/dp, plus a 1×
 * image, as written by the iOS, Android and React Native helpers for shipped parity — becomes the platform-neutral
 * capture tree that the import API converts into a Specimo screen.
 *
 * The frame-to-layout engine nests elements by containment, groups side-by-side elements into rows, and turns the
 * real gaps into padding and margins, so the screen reflows instead of being absolutely positioned. Colours are
 * sampled from the image (background: the most common colour; text: the most common colour that differs from it),
 * text sizes are estimated from frame heights, and images are cropped from the screenshot.
 */
import { readNativeSnapshots, splitComponent } from './native.js';
import { resolveId } from './components-file.js';
import { treeToCapture, treeImages } from './tree-import.js';

const LEAF = new Set(['text', 'heading', 'link', 'textbox', 'checkbox', 'switch', 'radio', 'image', 'slider']);
const SIZED = new Set(['button', 'textbox', 'image', 'checkbox', 'switch', 'radio', 'slider']);
const TAG = { button: 'button', link: 'a', heading: 'h2', image: 'img', textbox: 'input', checkbox: 'input', switch: 'input', radio: 'input', text: 'p' };

const px = (n) => `${Math.round(n * 10) / 10}px`;
const right = (f) => f[0] + f[2];
const bottom = (f) => f[1] + f[3];
const contains = (a, b, tol = 1) => b[0] >= a[0] - tol && b[1] >= a[1] - tol && right(b) <= right(a) + tol && bottom(b) <= bottom(a) + tol && a[2] * a[3] > b[2] * b[3];
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const rgb = (c) => c?.match(/\d+/g)?.slice(0, 3).map(Number) ?? null;
const differs = (a, b) => { const x = rgb(a), y = rgb(b); return !!x && (!y || Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) > 14); };

/**
 * Text size from a frame: picks the line count whose implied size best explains the frame's width for this many
 * characters (an average glyph is ~0.5em wide; a line is ~1.25em tall).
 */
export function estimateFontSize(h, w = 0, chars = 0) {
  let best = { fs: h / 1.25, err: Infinity };
  for (let n = 1; n <= 6; n++) {
    const fs = h / (n * 1.25);
    if (fs < 9) break;
    const err = chars && w ? Math.abs((chars * 0.5 * fs) / n - w) : n === 1 ? 0 : Infinity;
    if (err < best.err) best = { fs, err };
  }
  return Math.max(10, Math.min(56, Math.round(best.fs)));
}

const overlap = (a, b) => Math.max(0, Math.min(right(a), right(b)) - Math.max(a[0], b[0])) * Math.max(0, Math.min(bottom(a), bottom(b)) - Math.max(a[1], b[1]));

/** Visible, de-duplicated elements: one control reported twice keeps the first; text mostly covered by bigger text is a leftover. */
function prepare(elements, file = null) {
  const out = [];
  for (const raw of elements) {
    let e = splitComponent(raw);
    // DSGN-316: an id the app already has can be mapped to a component in specimo.components.json.
    const mapped = !e.component ? resolveId(file, e.id) : null;
    if (mapped) e = { ...e, ...mapped };
    const f = e.frame;
    if (!f || f[2] <= 0 || f[3] <= 0) continue;
    const dup = out.find((o) => o.role === e.role && Math.abs(o.frame[0] - f[0]) < 3 && Math.abs(o.frame[1] - f[1]) < 3 && Math.abs(o.frame[2] - f[2]) < 4 && Math.abs(o.frame[3] - f[3]) < 4);
    if (!dup) out.push({ ...e });
  }
  const isText = (e) => (e.role === 'text' || e.role === 'heading' || !e.role) && (e.text || e.label);
  return out.filter((e) => !(isText(e) && out.some((o) => o !== e && isText(o) && o.frame[2] * o.frame[3] > e.frame[2] * e.frame[3] && overlap(o.frame, e.frame) > 0.5 * e.frame[2] * e.frame[3])));
}

/**
 * The layout engine. `palette[i]` = { bg, fg, image } sampled for element i (optional); `rootBg` the screen colour.
 * Returns a capture root node.
 */
export function buildLayout(snapshot, palette = [], rootBg = null, file = null) {
  const els = prepare(snapshot.elements, file).map((e, i) => ({ ...e, i, kids: [] }));
  const root = { frame: [0, 0, snapshot.width, snapshot.height], kids: [], root: true, bg: rootBg };
  // Containment: biggest first, each element goes into the smallest earlier element (or the screen) that contains it.
  const placed = [root];
  for (const e of [...els].sort((a, b) => b.frame[2] * b.frame[3] - a.frame[2] * a.frame[3])) {
    let parent = root;
    for (const p of placed) if (p !== e && !LEAF.has(p.role) && contains(p.frame, e.frame) && p.frame[2] * p.frame[3] <= parent.frame[2] * parent.frame[3]) parent = p;
    // A button's own label (same text, inside it) is the button's text, not a child.
    if (parent.role === 'button' && (e.role === 'text' || !e.role) && (e.text || e.label) && !(parent.text || parent.label)) { parent.text = e.text || e.label; continue; }
    if (parent.role === 'button' && (e.role === 'text' || !e.role) && (e.text || e.label) === (parent.text || parent.label)) continue;
    parent.kids.push(e);
    placed.push(e);
  }

  const node = (e, parentBg, inRow) => {
    const role = e.role === 'switch' ? 'switch' : e.role;
    const pal = palette[e.i] ?? {};
    const text = e.text || (role !== 'image' && role !== 'textbox' ? e.label : '') || '';
    let tag = TAG[role] ?? (e.kids.length ? 'div' : text ? (inRow ? 'span' : 'p') : 'div');
    if (role === 'text' && inRow) tag = 'span';
    const n = { tag, style: {} };
    if (e.id) n.id = e.id;
    if (e.component) n.component = e.component;
    if (e.component && e.variant) n.variant = e.variant;
    if (role === 'checkbox' || role === 'switch' || role === 'radio') { n.role = role; n.attrs = { type: role === 'radio' ? 'radio' : 'checkbox', ...(e.value === true || e.checked ? { checked: '' } : {}) }; }
    if (role === 'textbox') n.attrs = { type: 'text', placeholder: e.placeholder || e.label || e.text || '' };
    if (role === 'image') { n.label = e.label || ''; if (pal.image) n.attrs = { src: pal.image }; }
    if (e.label && role !== 'image' && role !== 'textbox' && e.label !== text) n.label = e.label;
    const bg = pal.bg && differs(pal.bg, parentBg) && role !== 'text' && role !== 'heading' && role !== 'link' ? pal.bg : null;
    if (bg) n.style['background-color'] = bg;
    if (pal.radius && (bg || pal.border)) n.style['border-radius'] = px(pal.radius);
    if (pal.border && role !== 'text') Object.assign(n.style, { 'border-width': '1px', 'border-style': 'solid', 'border-color': pal.border });
    if (SIZED.has(role)) { n.style.width = px(e.frame[2]); n.style.height = px(e.frame[3]); }
    if ((text || role === 'button' || role === 'link') && !e.kids.length) {
      if (text) n.text = text;
      if (pal.fg && role !== 'textbox') n.style.color = pal.fg;
      const fs = estimateFontSize(e.frame[3], e.frame[2], text.length);
      if (role !== 'button' && role !== 'textbox') n.style['font-size'] = px(fs);
      if (role === 'heading' || (role === 'text' && fs >= 22)) n.style['font-weight'] = '700';
      if (role === 'button') Object.assign(n.style, { display: 'flex', 'align-items': 'center', 'justify-content': 'center', 'white-space': 'nowrap', ...(n.style['background-color'] ? {} : { 'background-color': 'transparent' }), ...(n.style['border-width'] ? {} : { 'border-width': '0px' }) });
    }
    if (e.kids.length) {
      const layout = layoutKids(e, bg ?? parentBg);
      Object.assign(n.style, layout.style);
      n.children = layout.children;
    }
    if (!Object.keys(n.style).length) delete n.style;
    return n;
  };

  /** Rows of side-by-side children; padding from the first/last child; margins from the real gaps. */
  const layoutKids = (p, bg) => {
    const kids = [...p.kids].sort((a, b) => a.frame[1] - b.frame[1] || a.frame[0] - b.frame[0]);
    const rows = [];
    for (const k of kids) {
      const row = rows.find((r) => { const top = Math.max(r.top, k.frame[1]), bot = Math.min(r.bottom, bottom(k.frame)); return bot - top > 0.5 * Math.min(r.bottom - r.top, k.frame[3]); });
      if (row) { row.items.push(k); row.top = Math.min(row.top, k.frame[1]); row.bottom = Math.max(row.bottom, bottom(k.frame)); }
      else rows.push({ items: [k], top: k.frame[1], bottom: bottom(k.frame) });
    }
    rows.sort((a, b) => a.top - b.top);
    for (const r of rows) { r.items.sort((a, b) => a.frame[0] - b.frame[0]); r.left = Math.min(...r.items.map((k) => k.frame[0])); r.right = Math.max(...r.items.map((k) => right(k.frame))); }
    const f = p.frame;
    const padLeft = Math.max(0, Math.min(...rows.map((r) => r.left)) - f[0]);
    const padRight = Math.max(0, right(f) - Math.max(...rows.map((r) => r.right)));
    const padTop = Math.max(0, rows[0].top - f[1]);
    const padBottom = p.root ? 0 : Math.max(0, bottom(f) - rows[rows.length - 1].bottom);
    const style = { display: 'flex', 'flex-direction': 'column' };
    const pads = [padTop, Math.min(padRight, 64), padBottom, Math.min(padLeft, 64)];
    if (pads.some((v) => v > 0.5)) style.padding = pads.map(px).join(' ');
    if (!p.root && p.frame[3] - (padTop + padBottom + (rows[rows.length - 1].bottom - rows[0].top)) > 2) style.height = px(p.frame[3]);
    const children = rows.map((r, idx) => {
      const gapAbove = idx === 0 ? 0 : r.top - rows[idx - 1].bottom;
      const leftOff = r.left - (f[0] + Math.min(padLeft, 64));
      const rightOff = right(f) - Math.min(padRight, 64) - r.right;
      const centered = leftOff > 4 && Math.abs(leftOff - rightOff) < 3;
      let child;
      if (r.items.length === 1) child = node(r.items[0], bg, false);
      else {
        const gaps = r.items.slice(1).map((k, j) => k.frame[0] - right(r.items[j].frame));
        const spread = r.items.length === 2 && gaps[0] > 24;
        child = { tag: 'div', style: { display: 'flex', 'flex-direction': 'row', 'align-items': 'center', ...(spread ? { 'justify-content': 'space-between' } : { gap: px(Math.max(0, median(gaps))) }) }, children: r.items.map((k) => node(k, bg, true)) };
      }
      child.style = child.style ?? {};
      if (gapAbove > 0.5) child.style['margin-top'] = px(gapAbove);
      if (centered) child.style['align-self'] = 'center';
      else if (leftOff > 2 && r.items.length === 1 && !SIZED.has(r.items[0].role)) child.style['margin-left'] = px(leftOff);
      if (!Object.keys(child.style).length) delete child.style;
      return child;
    });
    return { style, children };
  };

  const top = node(root, null, false);
  top.tag = 'main';
  top.style = { ...(top.style ?? {}), ...(rootBg ? { 'background-color': rootBg } : {}), 'min-height': px(snapshot.height) };
  return top;
}

/** In the page: per rect, the most common colour, the most common colour that differs from it, and (when asked) a crop. */
export function samplePalettesInPage({ png, rects, crops, maxCropBytes }) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      const out = rects.map(([x, y, w, h], i) => {
        const X = Math.max(0, Math.round(x)), Y = Math.max(0, Math.round(y));
        const W = Math.min(img.width - X, Math.round(w)), H = Math.min(img.height - Y, Math.round(h));
        if (W < 2 || H < 2) return {};
        const d = g.getImageData(X, Y, W, H).data;
        const counts = new Map();
        for (let p = 0; p < d.length; p += 4) { const k = `${d[p] >> 3},${d[p + 1] >> 3},${d[p + 2] >> 3}`; counts.set(k, (counts.get(k) ?? 0) + 1); }
        const total = d.length / 4;
        const entries = [...counts.entries()].sort((a, b) => b[1] - a[1]);
        const sorted = entries.map(([k]) => k.split(',').map((v) => (Number(v) << 3) + 4));
        const bg = sorted[0];
        // Text colour: the strongest common colour (glyph cores), not the most common one (anti-aliased edges).
        const dist = (col) => Math.hypot(col[0] - bg[0], col[1] - bg[1], col[2] - bg[2]);
        const common = entries.filter(([, n]) => n >= Math.max(3, total * 0.015)).map(([k]) => k.split(',').map((v) => (Number(v) << 3) + 4)).filter((col) => dist(col) > 90);
        const fg = common.sort((a, b) => dist(b) - dist(a))[0] ?? sorted.find((col) => dist(col) > 90);
        const res = { bg: `rgb(${bg.join(', ')})`, ...(fg ? { fg: `rgb(${fg.join(', ')})` } : {}) };
        const at = (px, py) => { const q = ((py - Y) * W + (px - X)) * 4; return [d[q], d[q + 1], d[q + 2]]; };
        const near = (a, b, t = 40) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < t;
        // Rounded corners: walk the diagonal from the top-left corner until the element's own colour starts.
        if (W > 12 && H > 12) {
          let k = 0;
          while (k < Math.min(W, H) / 2 && !near(at(X + k, Y + k), bg, 30)) k++;
          if (k > 0 && k < Math.min(W, H) / 2) res.radius = Math.round(k / 0.293);
          // A 1px border: the middle of the left edge differs from the inside but the inside matches the background.
          const edge = at(X, Y + Math.floor(H / 2)), inside = at(X + 3, Y + Math.floor(H / 2));
          if (!near(edge, inside, 30) && near(inside, bg, 30)) res.border = `rgb(${edge.join(', ')})`;
        }
        if (crops[i]) {
          const cc = document.createElement('canvas');
          cc.width = W; cc.height = H;
          cc.getContext('2d').drawImage(c, X, Y, W, H, 0, 0, W, H);
          const url = cc.toDataURL('image/webp', 0.82);
          if (url.length <= maxCropBytes) res.image = url;
        }
        return res;
      });
      resolve(out);
    };
    img.onerror = () => resolve(rects.map(() => ({})));
    img.src = `data:image/png;base64,${png}`;
  });
}

/** Turns native snapshots (default state) into captures and imports them. */
export async function importNative(o) {
  const log = o.log ?? (() => {});
  const { snapshots, errors } = readNativeSnapshots(o.dir, o.platform);
  for (const e of errors) log(`  ✗ ${e}`);
  const wanted = snapshots.filter((s) => (s.state ?? 'default') === 'default' && (s.theme ?? 'light') === 'light' && !s.locale && (!o.screens?.length || o.screens.includes(s.screen)));
  if (!wanted.length) return { applied: false, error: `no default-state snapshots in ${o.dir}`, plan: null };
  const h = { authorization: `Bearer ${o.token}`, 'content-type': 'application/json', 'user-agent': o.userAgent ?? 'specimo-check' };
  const who = await fetch(`${o.api}/api/v1/whoami`, { headers: h });
  if (!who.ok) throw new Error(who.status === 401 ? 'the token was rejected' : `Specimo answered ${who.status}`);
  const { projectId } = await who.json();
  const chromium = o.chromium ?? (await import('playwright-core')).chromium;
  const browser = await chromium.launch();
  const screens = [];
  const components = [];
  const skippedScreens = [];
  try {
    const page = await (await browser.newContext()).newPage();
    await page.setContent('<!doctype html><html><body></body></html>');
    for (const s of wanted) {
      // A component preview is one component on its own, named component.variant. A snapshot with no variant in its
      // name and a screenful of elements is a screen someone pointed the component import at: importing it would make
      // a "component" out of every screen.
      if (o.components && !s.screen.includes('.') && s.elements.length >= 15) {
        skippedScreens.push(s.screen);
        log(`  ✗ ${s.screen} looks like a screen (${s.elements.length} elements), not a component preview: capture each component on its own and name the snapshot component.variant, e.g. button.primary`);
        continue;
      }
      // DSGN-317: a format 2 snapshot carries the screen as the app declares it; nothing is estimated from frames.
      if (s.tree && !o.components) {
        const images = treeImages(s.tree);
        const crops = images.length && s.png ? await page.evaluate(samplePalettesInPage, { png: s.png.toString('base64'), rects: images.map((n) => n.frame), crops: images.map(() => true), maxCropBytes: 120_000 }) : [];
        let budget = 600_000;
        const srcOf = new Map(images.map((n, i) => [n, crops[i]?.image && (budget -= crops[i].image.length) >= 0 ? crops[i].image : null]));
        const { root, stats } = treeToCapture(s.tree, { width: s.width, height: s.height, file: o.componentsFile ?? null, image: (n) => srcOf.get(n) ?? null });
        screens.push({ key: s.screen, name: s.screen.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase()), capture: { format: 1, platform: s.platform, width: s.width, height: s.height, root } });
        const skipped = Object.entries(stats.untranslated).map(([k, n]) => `${k} ×${n}`).join(', ');
        log(`  ${s.screen}: measured tree, ${stats.nodes} elements${stats.inferred ? `, ${stats.inferred} value group(s) estimated` : ''}${skipped ? ` · not carried over: ${skipped}` : ''}`);
        continue;
      }
      const els = prepare(s.elements, o.componentsFile ?? null);
      const rects = [[0, 0, s.width, s.height], ...els.map((e) => e.frame)];
      const crops = [false, ...els.map((e) => e.role === 'image')];
      let budget = 600_000;
      const pal = s.png ? await page.evaluate(samplePalettesInPage, { png: s.png.toString('base64'), rects, crops, maxCropBytes: 120_000 }) : rects.map(() => ({}));
      const palette = pal.slice(1).map((p) => { if (p.image && (budget -= p.image.length) < 0) { const { image, ...rest } = p; return rest; } return p; });
      const root = buildLayout({ ...s, elements: els }, palette, pal[0]?.bg ?? null);
      if (o.components) {
        // A preview captured as "button.primary" is the button component's primary variant: its content, not the screen.
        const [key, ...rest] = s.screen.split('.');
        const content = root.children?.length === 1 ? root.children[0] : { tag: 'div', style: { display: 'flex', 'flex-direction': 'column' }, children: root.children ?? [] };
        const comp = components.find((c) => c.key === key) ?? (components.push({ key, name: key.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase()), variants: [] }), components[components.length - 1]);
        comp.variants.push({ name: rest.join('-') || 'default', capture: content });
        log(`  ${key}: ${rest.join('-') || 'default'}`);
        continue;
      }
      screens.push({ key: s.screen, name: s.screen.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase()), capture: { format: 1, platform: s.platform, width: s.width, height: s.height, root } });
      log(`  ${s.screen}: ${els.length} elements → layout`);
    }
  } finally {
    await browser.close();
  }
  if (o.components && !components.length) return { projectId, applied: false, plan: null, error: `no component previews in the snapshots${skippedScreens.length ? ` (${skippedScreens.join(', ')} ${skippedScreens.length === 1 ? 'is a screen' : 'are screens'})` : ''}: capture each component on its own, named component.variant (e.g. button.primary), or mark components in screens with id@component:variant and import the screens` };
  const res = await fetch(`${o.api}/api/v1/projects/${projectId}/import`, { method: 'POST', headers: h, body: JSON.stringify({ platform: wanted[0].platform, source: o.source, dryRun: !!o.dryRun, ...(o.components ? { components } : { screens }) }) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) return { projectId, applied: false, error: body.message ?? `Specimo answered ${res.status}`, plan: body.plan ?? null };
  return { projectId, ...body };
}

export { prepare as prepareNativeElements };
