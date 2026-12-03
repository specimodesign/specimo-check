/**
 * DSGN-316 (E15): `specimo.components.json` tells Specimo which design-system component an element of the app is,
 * for apps that don't write `id@component:variant` into their ids, and where each component lives in code.
 *
 *   { "version": 1,
 *     "ids":  { "login-submit": "button:primary", "*-card": "card" },
 *     "code": { "button": { "ios": { "path": "Sources/UI/PrimaryButton.swift", "import": "", "props": { "primary": { "style": ".primary" } }, "notes": "" } } } }
 *
 * `ids` keys are exact ids or patterns with `*` (any run of characters); values are `key` or `key:variant`.
 * `types` (DSGN-317) maps the names components have in the app's code, which a measured tree reports:
 *   "types": { "PrimaryButton": { "component": "button", "variantProp": "variant", "defaultVariant": "primary" }, "EventCard": "card" }
 */
import { existsSync, readFileSync } from 'node:fs';

export const COMPONENTS_FILE = 'specimo.components.json';
export const CODE_PLATFORMS = ['web', 'react-native', 'ios', 'android', 'vue', 'angular'];
const KEY = /^[a-z0-9][a-z0-9-]*$/;
const VALUE = /^([a-z0-9][a-z0-9-]*)(?::([a-z0-9][a-z0-9-]*))?$/;
const WRITTEN = /^(.*)@([a-z0-9][a-z0-9-]*)(?::([a-z0-9][a-z0-9-]*))?$/;
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** Reads and validates the file. Returns null when it doesn't exist; throws `<path>: <reason>` when it is invalid. */
export function readComponentsFile(path) {
  if (!existsSync(path)) return null;
  const fail = (reason) => { throw new Error(`${path}: ${reason}`); };
  const text = readFileSync(path, 'utf8');
  let json;
  try {
    json = JSON.parse(text);
  } catch (e) {
    const line = lineOfJsonError(text, e.message);
    fail(`invalid JSON${line ? ` at line ${line}` : ''} (${e.message.replace(/ \(line \d+ column \d+\)/, '')})`);
  }
  if (!isObject(json)) fail('expected a JSON object with "version", "ids" and "code"');
  if (json.version !== 1) fail(`"version" must be 1 (found ${JSON.stringify(json.version)})`);
  const ids = json.ids ?? {};
  if (!isObject(ids)) fail('"ids" must be an object of id → "component" or "component:variant"');
  for (const [id, value] of Object.entries(ids)) {
    if (!id || id.length > 120) fail(`ids: "${id.slice(0, 40)}" must be 1 to 120 characters`);
    if (typeof value !== 'string' || !VALUE.test(value)) fail(`ids.${id}: ${JSON.stringify(value)} must be "component" or "component:variant" in lowercase letters, digits and dashes`);
  }
  const types = json.types ?? {};
  if (!isObject(types)) fail('"types" must be an object of code name → component');
  for (const [name, t] of Object.entries(types)) {
    const at = `types.${name}`;
    if (!/^[A-Za-z_$][\w$.]*$/.test(name)) fail(`${at}: a type name is the component's name in your code (letters, digits, _ and .)`);
    const entry = typeof t === 'string' ? { component: t } : t;
    if (!isObject(entry) || typeof entry.component !== 'string' || !KEY.test(entry.component)) fail(`${at}: must be a component key, or { "component": key, "variantProp"?, "defaultVariant"? }`);
    if (entry.variantProp !== undefined && (typeof entry.variantProp !== 'string' || !entry.variantProp)) fail(`${at}.variantProp must be the name of a prop`);
    if (entry.defaultVariant !== undefined && (typeof entry.defaultVariant !== 'string' || !KEY.test(entry.defaultVariant))) fail(`${at}.defaultVariant must use lowercase letters, digits and dashes`);
  }
  const code = json.code ?? {};
  if (!isObject(code)) fail('"code" must be an object of component key → platform → mapping');
  for (const [key, platforms] of Object.entries(code)) {
    if (!KEY.test(key)) fail(`code.${key}: a component key uses lowercase letters, digits and dashes`);
    if (!isObject(platforms)) fail(`code.${key} must be an object of platform → mapping`);
    for (const [platform, m] of Object.entries(platforms)) {
      const at = `code.${key}.${platform}`;
      if (!CODE_PLATFORMS.includes(platform)) fail(`${at}: unknown platform "${platform}" (use ${CODE_PLATFORMS.join(', ')})`);
      if (!isObject(m)) fail(`${at} must be an object with "path"`);
      if (typeof m.path !== 'string' || !m.path.trim()) fail(`${at}.path is required: the file the component lives in`);
      for (const f of ['import', 'notes']) if (m[f] !== undefined && typeof m[f] !== 'string') fail(`${at}.${f} must be a string`);
      if (m.props !== undefined && (!isObject(m.props) || Object.values(m.props).some((v) => !isObject(v)))) fail(`${at}.props must be an object of variant → props`);
    }
  }
  return { version: 1, ids, types, code };
}

/** The line a JSON.parse error points at: from its position, or from the snippet newer Node versions quote. */
function lineOfJsonError(text, message) {
  let pos = Number(message.match(/position (\d+)/)?.[1]);
  if (!Number.isFinite(pos)) {
    const snippet = message.match(/(?:\.\.\.|, )"(.*)"(?:\.\.\.)? is not valid JSON/s)?.[1] ?? null;
    const at = snippet ? text.indexOf(snippet) : -1;
    if (at < 0) return null;
    pos = at + Math.min(10, Math.floor(snippet.length / 2));
  }
  return text.slice(0, pos).split('\n').length;
}

const parseValue = (value) => { const m = value.match(VALUE); return m[2] ? { component: m[1], variant: m[2] } : { component: m[1] }; };
const literal = (pattern) => pattern.replace(/\*/g, '').length;
const toRegExp = (pattern) => new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);

/** The component (and variant) an id maps to: the exact entry, else the most specific pattern. Null when none matches. */
export function resolveId(file, id) {
  if (!file || typeof id !== 'string' || !id) return null;
  if (Object.hasOwn(file.ids, id)) return parseValue(file.ids[id]);
  const hits = Object.keys(file.ids).filter((p) => p.includes('*') && toRegExp(p).test(id)).sort((a, b) => literal(b) - literal(a));
  if (!hits.length) return null;
  if (hits.length > 1 && literal(hits[0]) === literal(hits[1])) throw new Error(`${COMPONENTS_FILE}: the id "${id}" matches both "${hits[0]}" and "${hits[1]}"; make one more specific or add the id itself`);
  return parseValue(file.ids[hits[0]]);
}

/** The component a code name maps to (`types`), with the variant read from a prop when the entry names one. */
export function resolveType(file, source) {
  const t = source?.name && file?.types && Object.hasOwn(file.types, source.name) ? file.types[source.name] : null;
  if (!t) return null;
  const entry = typeof t === 'string' ? { component: t } : t;
  const prop = entry.variantProp ? source.props?.[entry.variantProp] : undefined;
  const variant = typeof prop === 'string' && KEY.test(prop) ? prop : entry.defaultVariant;
  return variant ? { component: entry.component, variant } : { component: entry.component };
}

/**
 * One element (a native snapshot element or a capture node). In order: a component that is already set is left
 * alone; an id the app wrote as `id@component[:variant]` is split (the id is the part before `@`, as shipped parity
 * reads it); the `ids` section; then `source` — the component's name and props in the app's code, when a measured
 * tree reports them — through the `types` section.
 */
export function identify(file, e, source) {
  if (e.component) return e;
  if (typeof e.id === 'string') {
    const m = e.id.match(WRITTEN);
    if (m) {
      if (m[1]) e.id = m[1]; else delete e.id;
      e.component = m[2];
      if (m[3]) e.variant = m[3];
      return e;
    }
    const hit = resolveId(file, e.id);
    if (hit) return Object.assign(e, hit);
  }
  const typed = resolveType(file, source);
  if (typed) Object.assign(e, typed);
  return e;
}

/** Walks a capture tree and identifies every node. */
export function applyIdentity(file, node) {
  identify(file, node);
  for (const c of node.children ?? []) applyIdentity(file, c);
  return node;
}
