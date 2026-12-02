/**
 * `specimo lint tokens` (DSGN-196): hard-coded colours and pixel values in source files that should be design tokens.
 * Static (no browser), so it runs anywhere, on every plan. A value equal to a token is reported with that token's name
 * (use the variable instead); other values get the nearest token. Ignore a line with `specimo-ignore`.
 */
import fs from 'node:fs';
import path from 'node:path';

// DSGN-283: plus Swift, Kotlin/Compose and Android layout XML; React Native styles are found inside JS/TS files.
const EXT = /\.(css|scss|sass|less|tsx|jsx|ts|js|vue|svelte|html|astro|swift|kt|xml)$/i;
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

// ── native (DSGN-283) ────────────────────────────────────────────────────────
const channel = (s) => { const t = String(s).trim(); const div = t.match(/^([\d.]+)\s*\/\s*255(\.0)?$/); if (div) return parseFloat(div[1]); const n = parseFloat(t); return n <= 1 ? n * 255 : n; };
const argb = (h) => { const x = h.replace(/^(0x|#)/i, ''); if (x.length === 8) return [parseInt(x.slice(2, 4), 16), parseInt(x.slice(4, 6), 16), parseInt(x.slice(6, 8), 16), parseInt(x.slice(0, 2), 16) / 255]; if (x.length === 6) return [parseInt(x.slice(0, 2), 16), parseInt(x.slice(2, 4), 16), parseInt(x.slice(4, 6), 16), 1]; return null; };

function colorFinding(file, i, col, value, rgb, tv, how) {
  let best = null;
  for (const t of tv.colors) { const d = dist(rgb, t.rgb); if (!best || d < best.d) best = { ...t, d }; }
  if (best && best.d < 1) return { file, line: i + 1, col, value, token: best.name, exact: true, message: `${value} is the token ${best.name}: ${how(best)}` };
  return { file, line: i + 1, col, value, token: best && best.d < 40 ? best.name : undefined, exact: false, message: `${value} matches no design token${best && best.d < 40 ? ` (nearest: ${best.name})` : ''}` };
}
/**
 * `kind`: 'text' (a font size: typography and untyped tokens), 'radius' (corner radii: radius tokens, when the design
 * has any) or 'space' (everything else: never typography, never radius when the design has radius tokens). DSGN-286.
 */
function lengthFinding(file, i, col, value, n, tv, how, kind = 'space') {
  if (kind === true) kind = 'text';
  if (kind === false) kind = 'space';
  const hasRadius = tv.lengths.some((t) => t.type === 'radius');
  const pool = tv.lengths.filter((t) => (kind === 'text' ? t.type === 'typography' || t.type === 'other' || !t.type : kind === 'radius' && hasRadius ? t.type === 'radius' : t.type !== 'typography' && !(hasRadius && t.type === 'radius')));
  const exact = pool.find((t) => Math.abs(t.px - n) < 0.01);
  if (exact) return { file, line: i + 1, col, value, token: exact.name, exact: true, message: `${value} is the token ${exact.name}: ${how(exact)}` };
  let best = null;
  for (const t of pool) { const d = Math.abs(t.px - n); if (!best || d < best.d) best = { ...t, d }; }
  const near = best && best.d <= Math.max(4, n * 0.25);
  return { file, line: i + 1, col, value, token: near ? best.name : undefined, exact: false, message: `${value} matches no design token${near ? ` (nearest: ${best.name})` : ''}` };
}
const camel = (name) => name.replace(/[._-]+(\w)/g, (_, c) => c.toUpperCase());
const skipLine = (line) => /specimo-ignore/.test(line) || /^\s*(\/\/|\*|\/\*)/.test(line);
/** A source line without its trailing // comment (not inside a URL). */
const code = (line) => line.replace(/(^|[^:])\/\/.*$/, '$1');

/** Swift: Color(red:green:blue:), Color(hex:), #colorLiteral, and literal sizes in SwiftUI modifiers. */
export function lintSwift(text, file, tv) {
  const out = [];
  const use = (t) => `use DesignTokens.${camel(t.name)}`;
  text.split('\n').forEach((raw, i) => {
    if (skipLine(raw)) return;
    const line = code(raw);
    for (const m of line.matchAll(/(?:Color|UIColor|NSColor)\s*\(\s*red:\s*([^,]+),\s*green:\s*([^,]+),\s*blue:\s*([^,)]+)(?:,\s*(?:opacity|alpha):\s*([^)]+))?\)|#colorLiteral\(\s*red:\s*([^,]+),\s*green:\s*([^,]+),\s*blue:\s*([^,]+),\s*alpha:\s*([^)]+)\)/g)) {
      const [r, g, b, a] = m[1] !== undefined ? [m[1], m[2], m[3], m[4]] : [m[5], m[6], m[7], m[8]];
      out.push(colorFinding(file, i, m.index + 1, m[0], [channel(r), channel(g), channel(b), a ? parseFloat(a) : 1], tv, use));
    }
    for (const m of line.matchAll(/(?:Color|UIColor)\s*\(\s*hex:\s*(?:"#?([0-9a-fA-F]{6,8})"|0x([0-9a-fA-F]{6,8}))/g)) {
      const h = (m[1] ?? m[2]);
      const rgb = h.length === 8 ? [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), parseInt(h.slice(6, 8), 16) / 255] : argb(h);
      out.push(colorFinding(file, i, m.index + 1, m[0], rgb, tv, use));
    }
    for (const m of line.matchAll(/(?:\.padding\((?:\.\w+,\s*)?|cornerRadius:\s*|\.cornerRadius\(|spacing:\s*|\.frame\((?:[^)]*?)(?:width|height|minHeight|minWidth):\s*|\.system\(size:\s*|\.offset\((?:x|y):\s*)(-?\d+(?:\.\d+)?)\b/g)) {
      const n = parseFloat(m[1]);
      if (n === 0 || Math.abs(n) === 1) continue;
      out.push(lengthFinding(file, i, m.index + 1, m[1], n, tv, use, /\.system\(size:/.test(m[0]) ? 'text' : /cornerRadius|Radius:/.test(m[0]) ? 'radius' : 'space'));
    }
  });
  return out;
}

/** Kotlin / Compose: Color(0xAARRGGBB), 16.dp, 14.sp. */
export function lintKotlin(text, file, tv) {
  const out = [];
  const use = (t) => `use DesignTokens.${camel(t.name)}`;
  text.split('\n').forEach((raw, i) => {
    if (skipLine(raw)) return;
    const line = code(raw);
    for (const m of line.matchAll(/Color\s*\(\s*0x([0-9a-fA-F]{8})\s*\)/g)) out.push(colorFinding(file, i, m.index + 1, m[0], argb(m[1]), tv, use));
    // Shadow blur/offset/spread come from a shadow (or are visual effects): not spacing (DSGN-286).
    const shadows = [...line.matchAll(/(?:\bShadow|\.shadow|\.dropShadow)\(/g)].map((s) => { let depth = 0, j = s.index + s[0].length - 1; for (; j < line.length; j++) { if (line[j] === '(') depth++; else if (line[j] === ')' && --depth === 0) break; } return [s.index, j]; });
    for (const m of line.matchAll(/(?<![\w.])(-?\d+(?:\.\d+)?)\.(dp|sp)\b/g)) {
      const n = parseFloat(m[1]);
      if (n === 0 || Math.abs(n) === 1) continue;
      if (shadows.some(([a, b]) => m.index > a && m.index < b)) continue;
      const before = line.slice(0, m.index);
      const radius = /(RoundedCornerShape|CornerSize|cornerRadius)\([^()]*$/.test(before) || /Radius\s*=\s*$/.test(before);
      out.push(lengthFinding(file, i, m.index + 1, m[0], n, tv, use, m[2] === 'sp' ? 'text' : radius ? 'radius' : 'space'));
    }
  });
  return out;
}

/** Android layout and drawable XML: #AARRGGBB colours and dp/sp sizes in attributes (resource files themselves are the tokens). */
export function lintAndroidXml(text, file, tv) {
  if (/[\\/]values[^\\/]*[\\/]/.test(file) || !/<\w+[^>]*android:/.test(text)) return [];
  const out = [];
  const use = (t) => `use @color/ or @dimen/ for ${t.name}`;
  text.split('\n').forEach((line, i) => {
    if (/specimo-ignore/.test(line)) return;
    for (const m of line.matchAll(/="(#[0-9a-fA-F]{6,8})"/g)) out.push(colorFinding(file, i, m.index + 3, m[1], argb(m[1]), tv, use));
    for (const m of line.matchAll(/="(-?\d+(?:\.\d+)?)(dp|sp|dip)"/g)) {
      const n = parseFloat(m[1]);
      if (n === 0 || Math.abs(n) === 1) continue;
      out.push(lengthFinding(file, i, m.index + 3, `${m[1]}${m[2]}`, n, tv, use, m[2] === 'sp'));
    }
  });
  return out;
}

const RN_KEYS = /^(padding|margin|gap|rowGap|columnGap|top|right|bottom|left|borderRadius|border\w*Radius|fontSize|lineHeight|letterSpacing|width|height|minWidth|minHeight|maxWidth)\w*$/;
/** React Native styles: unitless numbers on spacing, radius and size keys. */
export function lintReactNative(text, file, tv) {
  if (!/from ['"]react-native['"]|StyleSheet\.create/.test(text)) return [];
  const out = [];
  text.split('\n').forEach((raw, i) => {
    if (skipLine(raw)) return;
    const line = code(raw);
    for (const m of line.matchAll(/\b([a-zA-Z]+)\s*:\s*(-?\d+(?:\.\d+)?)\s*[,}\n]/g)) {
      if (!RN_KEYS.test(m[1])) continue;
      const n = parseFloat(m[2]);
      if (n === 0 || Math.abs(n) === 1) continue;
      out.push(lengthFinding(file, i, m.index + 1, `${m[1]}: ${m[2]}`, n, tv, (t) => `use theme value ${t.name}`, /^(fontSize|lineHeight|letterSpacing)$/.test(m[1]) ? 'text' : /Radius$/.test(m[1]) ? 'radius' : 'space'));
    }
  });
  return out;
}

/** The linter for a file, by extension and content. */
export function lintFile(text, file, tv) {
  // Specimo's own exports define the tokens (DesignTokens.*, tokens.css, SpecimoSupport.*): nothing to lint there.
  const head = text.split('\n', 4).join('\n');
  if (/Generated from "[^"]*" design tokens|helpers for Specimo's [\w ]+exports/i.test(head)) return [];
  if (/\.swift$/i.test(file)) return lintSwift(text, file, tv);
  if (/\.kt$/i.test(file)) return lintKotlin(text, file, tv);
  if (/\.xml$/i.test(file)) return lintAndroidXml(text, file, tv);
  const web = /\.(tsx|jsx|ts|js)$/i.test(file) ? [...lintText(text, file, tv), ...lintReactNative(text, file, tv)] : lintText(text, file, tv);
  return web;
}

export function lintPaths(paths, tokens) {
  const tv = tokenValues(tokens);
  const findings = [];
  let files = 0;
  for (const p of paths) for (const f of walk(p)) { files++; findings.push(...lintFile(fs.readFileSync(f, 'utf8'), f, tv)); }
  return { files, findings };
}
