/**
 * DSGN-318: `specimo lint screen` — which platforms a screen exports to exactly (the portable profile), without
 * saving anything. A saved screen by key, or local markup. Exit 1 when a finding hits a platform the project ships on.
 */
import fs from 'node:fs';

const LABEL = { web: 'Web', 'react-native': 'React Native', ios: 'iOS', android: 'Android' };

/** The lines to print for a lint response. */
export function lintScreenLines(r) {
  const lines = [];
  const what = r.screen ? `${r.screen} v${r.version}` : 'screen';
  if (r.report.origin === 'captured') return [`${what}: captured from the app, kept as shipped. Not checked: rebuild it with the design system to get a portable screen.`];
  if (!r.report.checked) return [`${what}: the check could not run. ${r.report.error ?? ''}`.trim()];
  const targets = new Set(r.targets.filter((t) => t !== 'web'));
  for (const f of r.report.findings) {
    const blocking = f.level === 'finding' && f.platforms.some((p) => targets.has(p));
    const mark = f.level === 'advice' ? '·' : blocking ? '✗' : '!';
    const where = f.elements.map((e) => e.id ?? e.label).slice(0, 3).join(', ');
    const more = f.count > Math.min(3, f.elements.length) ? ` +${f.count - Math.min(3, f.elements.length)} more` : '';
    lines.push(`${mark} ${f.level === 'advice' ? 'suggestion' : f.platforms.map((p) => LABEL[p] ?? p).join(', ')} · ${f.title} · ${f.count} element${f.count === 1 ? '' : 's'} (${where}${more})`);
    lines.push(`    ${f.fix}`);
  }
  for (const p of ['web', 'react-native', 'ios', 'android']) {
    const state = r.report.platforms[p];
    const target = p === 'web' || targets.has(p) ? '' : ' (not a target of this project)';
    lines.push(`${state === 'ok' ? '✓' : '✗'} ${LABEL[p]}: ${state === 'ok' ? 'exact' : 'not exact'}${target}`);
  }
  if (!r.targets.length) lines.push('No target platforms are set for this project (Project settings), so nothing blocks.');
  return lines;
}

/** 0: fine for the project's targets · 1: a finding hits a target platform · 2: the check could not run. */
export const lintScreenExit = (r) => (r.report.origin === 'captured' ? 0 : !r.report.checked ? 2 : r.summary.blocking ? 1 : 0);

/** @param {{ api: string, token: string, userAgent: string, screen?: string, version?: string, html?: string, css?: string }} o */
export async function lintScreen(o) {
  const h = { authorization: `Bearer ${o.token}`, 'user-agent': o.userAgent, 'content-type': 'application/json' };
  const who = await fetch(`${o.api}/api/v1/whoami`, { headers: h });
  if (!who.ok) throw new Error(who.status === 401 ? 'the token was rejected.' : `Specimo answered ${who.status}.`);
  const { projectId } = await who.json();
  const body = o.html
    ? { html: fs.readFileSync(o.html, 'utf8'), ...(o.css ? { css: fs.readFileSync(o.css, 'utf8') } : {}) }
    : { screen: o.screen, ...(o.version ? { version: /^\d+$/.test(o.version) ? Number(o.version) : o.version } : {}) };
  const res = await fetch(`${o.api}/api/v1/projects/${projectId}/screens/lint`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(json?.message ?? `Specimo answered ${res.status}.`);
  return json;
}
