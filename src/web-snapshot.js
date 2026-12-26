/**
 * Reads the web snapshots `specimoSnapshot()` wrote (DSGN-481). A file that can't be used is an error, never skipped
 * silently. When several browsers captured the same scenario (Playwright's default projects do), the Chromium one is
 * compared, because the design is rendered in Chromium too.
 */
import fs from 'node:fs';
import path from 'node:path';

const isRect = (r) => r && ['x', 'y', 'w', 'h'].every((k) => Number.isFinite(r[k]));
const optional = (v, name) => { if (v !== undefined && typeof v !== 'string') throw new Error(`"${name}" must be text`); };

function parse(dir, file) {
  const s = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  if (s.platform !== 'web') return null;
  if (s.format !== 1) throw new Error(`snapshot format ${s.format} isn't supported by this version of @specimo/check`);
  if (typeof s.screen !== 'string' || !s.screen) throw new Error('"screen" is missing');
  for (const k of ['state', 'theme', 'locale', 'fixture', 'commit']) optional(s[k], k);
  for (const k of ['width', 'height']) if (!Number.isInteger(s[k]) || s[k] < 1 || s[k] > 10000) throw new Error(`"${k}" must be between 1 and 10000`);
  if (!Array.isArray(s.elements) || !s.elements.every((e) => e && isRect(e.rect) && e.styles && typeof e.styles === 'object')) throw new Error('"elements" is missing or damaged');
  if (typeof s.image !== 'string' || path.basename(s.image) !== s.image) throw new Error('"image" must be a file next to the snapshot');
  const png = fs.readFileSync(path.join(dir, s.image));
  const scale = Number(s.scale) >= 0.5 && Number(s.scale) <= 5 ? Number(s.scale) : 1;
  return { ...s, state: s.state ?? 'default', theme: s.theme ?? 'light', scale, engine: s.browser?.name ?? 'unknown', file, png, hide: Array.isArray(s.hide) ? s.hide : [], axe: Array.isArray(s.axe) ? s.axe : null, tokens: s.tokens ?? {} };
}

/** @returns {{ snapshots: object[], errors: string[], notes: string[] }} */
export function readWebSnapshots(dir) {
  let files;
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.specimo.json')).sort();
  } catch (e) {
    return { snapshots: [], notes: [], errors: [`Couldn't read the snapshot folder ${dir}: ${e.code === 'ENOENT' ? 'it doesn\'t exist. Did the tests that call specimoSnapshot() run?' : e.message}`] };
  }
  const errors = [], notes = [], byScenario = new Map();
  let web = 0;
  for (const f of files) {
    try {
      const s = parse(dir, f);
      if (!s) continue;
      web++;
      const key = [s.screen, s.state, s.fixture ?? '', s.theme, s.width, s.height, s.locale ?? ''].join('|');
      byScenario.set(key, [...(byScenario.get(key) ?? []), s]);
    } catch (e) {
      web++;
      errors.push(`${f}: ${e.message.split('\n')[0]}`);
    }
  }
  if (!web) errors.push(`No web snapshots in ${dir}: call specimoSnapshot() in your Playwright tests and run them first`);
  const snapshots = [], ignored = new Set();
  for (const same of byScenario.values()) {
    const engines = new Set(same.map((s) => s.engine));
    if (engines.size < same.length) { errors.push(`${same.map((s) => s.file).join(' and ')} are the same screen, state, theme and size: keep one`); continue; }
    const pick = same.find((s) => s.engine === 'chromium') ?? same[0];
    snapshots.push(pick);
    for (const s of same) if (s !== pick) ignored.add(s.engine);
  }
  if (ignored.size) notes.push(`Snapshots of the same screens from ${[...ignored].sort().join(' and ')} were not compared: the design is rendered in Chromium, so Chromium's are used`);
  return { snapshots, errors, notes };
}
