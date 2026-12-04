/**
 * Native shipped parity (DSGN-215/216, ADR-025): iOS and Android apps can't be loaded in a browser, so each platform's
 * test target renders the screen with Specimo's helper (SwiftUI in XCTest, Compose in a JVM test) and writes a
 * snapshot: elements with their ids (accessibilityIdentifier / testTag), role, label, text and frame in pt/dp, plus a
 * 1× PNG. The runner renders the approved design at the same size and compares with the shared engine.
 *
 * Snapshot file (`<dir>/*.specimo.json`):
 *   { "format": 1, "platform": "ios"|"android", "screen": "checkout", "state": "default", "theme": "light",
 *     "width": 393, "height": 790, "image": "checkout.default.light.png",
 *     "elements": [{ "id": "pay", "role": "button"|"heading"|"link"|"image"|"text"|"textbox"|null, "label": "Pay now",
 *                    "text": "Pay now", "frame": [x, y, w, h], "component": "button"? }] }
 * Format 2 (DSGN-317) is the same plus an optional "tree": the measured tree described in snapshot-tree.js. Shipped
 * parity keeps reading "elements"; imports use the tree when it is there.
 */
import fs from 'node:fs';
import { validateTree } from './snapshot-tree.js';
import path from 'node:path';

const ROLE_TAG = { button: 'button', heading: 'h2', link: 'a', image: 'img', textbox: 'input', text: 'span' };

/** Reads every snapshot in `dir` (and its PNG). Bad files are reported, never skipped silently. */
export function readNativeSnapshots(dir, platform) {
  const out = [];
  const errors = [];
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.specimo.json')).sort();
  } catch (e) {
    return { snapshots: [], errors: [`Couldn't read the snapshot folder ${dir}: ${e.message}`] };
  }
  for (const f of files) {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if ((s.format !== 1 && s.format !== 2) || !s.screen || !Array.isArray(s.elements) || !(s.width > 0) || !(s.height > 0)) throw new Error('not a Specimo snapshot (format 1 or 2 with screen, width, height and elements)');
      // DSGN-317: format 2 may carry the screen as the app declares it; a tree that is wrong stops this snapshot.
      if (s.tree !== undefined) { try { validateTree(s.tree); } catch (e) { throw new Error(`tree: ${e.message}`); } }
      if (platform && s.platform !== platform) continue;
      const png = s.image ? fs.readFileSync(path.join(dir, s.image)) : null;
      out.push({ ...s, file: f, png });
    } catch (e) {
      errors.push(`${f}: ${e.message.split('\n')[0]}`);
    }
  }
  if (!files.length) errors.push(`No *.specimo.json snapshots in ${dir}: run your app's Specimo snapshot tests first`);
  return { snapshots: out, errors };
}

/**
 * A native capture is one screenful; the design may scroll on for pages. Only what starts on that first screen can be
 * compared: the rest is counted, so the report can say how much was not looked at, and nothing below the fold is
 * called missing.
 * @param {{ elements: any[] }} design the design's snapshot @param {number} height the capture's height in design px
 */
export function firstScreenful(design, height) {
  const on = design.elements.filter((e) => !e.rect || e.rect.y < height);
  return { snap: { ...design, elements: on }, below: design.elements.filter((e) => e.visible !== false).length - on.filter((e) => e.visible !== false).length };
}

/** The native snapshot in the shape collectInPage gives for a web page, so compareSnapshots can pair and compare. */
export function toEngineSnapshot(s) {
  return {
    viewport: { w: s.width, h: s.height },
    tokens: {},
    elements: dedupe(s.elements).map(splitComponent).map((e, i) => {
      // A native switch is the design's checkbox; text has no role.
      const role = e.role === 'switch' ? 'checkbox' : e.role && e.role !== 'text' ? e.role : null;
      const [x, y, w, h] = e.frame ?? [0, 0, 0, 0];
      return {
        id: e.id || null,
        tag: ROLE_TAG[e.role] ?? 'div',
        role,
        name: e.label || e.placeholder || e.text || '',
        text: e.text ?? (role === 'heading' || !role ? e.label ?? '' : ''),
        component: e.component ?? null,
        specimoComponent: e.component ?? null,
        path: `native/${i}`,
        visible: w > 0 && h > 0,
        rect: { x, y, w, h },
        styles: {},
      };
    }),
  };
}

/**
 * DSGN-284 / DSGN-316: component roots carry `id@component` or `id@component:variant` (written by Specimo's native
 * exports, the helpers, or the app itself); split it back into id, component and variant.
 */
export function splitComponent(e) {
  const m = typeof e.id === 'string' ? e.id.match(/^(.*)@([a-z0-9][a-z0-9-]*)(?::([a-z0-9][a-z0-9-]*))?$/) : null;
  if (!m) return e;
  return { ...e, id: m[1] || null, component: e.component ?? m[2], ...(m[3] && !e.variant ? { variant: m[3] } : {}) };
}

/** Platforms sometimes report one control twice (a Toggle and its switch): keep the first of same-role, same-frame pairs. */
function dedupe(elements) {
  const out = [];
  for (const e of elements) {
    const [x, y, w, h] = e.frame ?? [0, 0, 0, 0];
    const dup = out.find((o) => o.role === e.role && !o.id === !e.id && Math.abs(o.frame[0] - x) < 4 && Math.abs(o.frame[1] - y) < 4 && Math.abs(o.frame[2] - w) < 6 && Math.abs(o.frame[3] - h) < 6);
    if (!dup) out.push(e);
  }
  return out;
}

/** In the page: the most common colour (quantized) inside each rect of a PNG, as rgb(), or null for an empty rect. */
export function dominantColorsInPage({ png, rects }) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      resolve(rects.map(([x, y, w, h]) => {
        const X = Math.max(0, Math.round(x + w * 0.15)), Y = Math.max(0, Math.round(y + h * 0.15));
        const W = Math.min(img.width - X, Math.round(w * 0.7)), H = Math.min(img.height - Y, Math.round(h * 0.7));
        if (W < 2 || H < 2) return null;
        const d = g.getImageData(X, Y, W, H).data;
        const counts = new Map();
        for (let i = 0; i < d.length; i += 4) {
          const k = `${d[i] >> 3},${d[i + 1] >> 3},${d[i + 2] >> 3}`;
          counts.set(k, (counts.get(k) ?? 0) + 1);
        }
        const [best] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
        const [r, gg, b] = best.split(',').map((v) => (Number(v) << 3) + 4);
        return `rgb(${r}, ${gg}, ${b})`;
      }));
    };
    img.onerror = () => resolve(rects.map(() => null));
    img.src = `data:image/png;base64,${png}`;
  });
}
