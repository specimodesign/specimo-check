/**
 * `specimo lint tokens` (DSGN-196): hard-coded colours and pixel values in source files that should be design tokens.
 * Static (no browser), so it runs anywhere, on every plan. A value equal to a token is reported with that token's name
 * (use the variable instead); other values get the nearest token. Ignore a line with `specimo-ignore`.
 */
import fs from 'node:fs';
import path from 'node:path';

const EXT = /\.(css|scss|sass|less|tsx|jsx|ts|js|vue|svelte|html|astro)$/i;
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'out', 'coverage', 'specimo-report', '.turbo', '.vercel']);

export function* walk(target) {
  const st = fs.statSync(target, { throwIfNoEntry: false });
  if (!st) return;
  if (st.isFile()) { if (EXT.test(target)) yield target; return; }
  for (const e of fs.readdirSync(target, { withFileTypes: true })) {
    if (SKIP.has(e.name) || e.name.startsWith('.')) continue;
    yield* walk(path.join(target, e.name));
  }
}

const hexToRgb = (h) => {
  let x = h.slice(1);
  if (x.length === 3 || x.length === 4) x = [...x].map((c) => c + c).join('');
  const n = (i) => parseInt(x.slice(i, i + 2), 16);
  return [n(0), n(2), n(4), x.length === 8 ? n(6) / 255 : 1];
};
export function colorOf(v) {
  v = v.trim().toLowerCase();
  if (/^#[0-9a-f]{3,8}$/.test(v) && [4, 5, 7, 9].includes(v.length)) return hexToRgb(v);
  const m = v.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)$/);
  return m ? [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]] : null;
}
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) + Math.abs(a[3] - b[3]) * 255;

/** Token values from the bundle: resolves var() aliases between tokens. */
export function tokenValues(tokens) {
  const byVar = new Map(tokens.map((t) => [t.cssVar, t]));
  const resolve = (v, depth = 0) => {
    const m = String(v).match(/^var\((--[\w-]+)(?:,\s*(.+))?\)$/);
    if (!m || depth > 10) return String(v);
    const t = byVar.get(m[1]);
    return t ? resolve(t.value, depth + 1) : (m[2] ?? String(v));
  };
  const colors = [], lengths = [];
  for (const t of tokens) {
    const v = resolve(t.value);
    const c = colorOf(v);
    if (c) colors.push({ name: t.name, cssVar: t.cssVar, rgb: c });
    const px = v.match(/^(-?[\d.]+)px$/) ? parseFloat(v) : v.match(/^(-?[\d.]+)rem$/) ? parseFloat(v) * 16 : null;
    if (px !== null) lengths.push({ name: t.name, cssVar: t.cssVar, px, type: t.type });
  }
  return { colors, lengths };
}

const COLOR_RE = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g;
const PX_RE = /(?<![\w.-])(-?\d+(?:\.\d+)?)px\b/g;
const CSS_LENGTH_PROPS = /(padding|margin|gap|inset|top|right|bottom|left|border-radius|radius|font-size|width|height|letter-spacing|line-height)[\w-]*\s*[:=]/i;

/** Findings for one file's text. */
export function lintText(text, file, tv) {
  const out = [];
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    if (/specimo-ignore/.test(line) || /^\s*(\/\/|\*|\/\*)/.test(line) && !/:/.test(line)) return;
    for (const m of line.matchAll(COLOR_RE)) {
      const c = colorOf(m[0]);
      if (!c || c[3] === 0) continue;
      if (/^#[0-9a-fA-F]+$/.test(m[0]) && /(href|url|#\w+-|id=|=\s*["']#)/.test(line.slice(Math.max(0, m.index - 6), m.index))) continue;
      let best = null;
      for (const t of tv.colors) { const d = dist(c, t.rgb); if (!best || d < best.d) best = { ...t, d }; }
      if (best && best.d < 1) out.push({ file, line: i + 1, col: m.index + 1, value: m[0], token: best.name, exact: true, message: `${m[0]} is the token ${best.name}: use var(${best.cssVar})` });
      else out.push({ file, line: i + 1, col: m.index + 1, value: m[0], token: best && best.d < 40 ? best.name : undefined, exact: false, message: `${m[0]} matches no design token${best && best.d < 40 ? ` (nearest: ${best.name})` : ''}` });
    }
    if (!CSS_LENGTH_PROPS.test(line)) return;
    for (const m of line.matchAll(PX_RE)) {
      const n = parseFloat(m[1]);
      if (n === 0 || Math.abs(n) === 1) continue;
      const exact = tv.lengths.find((t) => Math.abs(t.px - n) < 0.01);
      if (exact) { out.push({ file, line: i + 1, col: m.index + 1, value: m[0], token: exact.name, exact: true, message: `${m[0]} is the token ${exact.name}: use var(${exact.cssVar})` }); continue; }
      let best = null;
      for (const t of tv.lengths) { const d = Math.abs(t.px - n); if (!best || d < best.d) best = { ...t, d }; }
      out.push({ file, line: i + 1, col: m.index + 1, value: m[0], token: best && best.d <= Math.max(4, n * 0.25) ? best.name : undefined, exact: false, message: `${m[0]} matches no design token${best && best.d <= Math.max(4, n * 0.25) ? ` (nearest: ${best.name})` : ''}` });
    }
  });
  return out;
}

export function lintPaths(paths, tokens) {
  const tv = tokenValues(tokens);
  const findings = [];
  let files = 0;
  for (const p of paths) for (const f of walk(p)) { files++; findings.push(...lintText(fs.readFileSync(f, 'utf8'), f, tv)); }
  return { files, findings };
}
