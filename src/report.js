/** Markdown report for CI job summaries and the local report file (DSGN-182/183). */
const ICON = { passed: 'Passed', warnings: 'Warnings', failed: 'Failed', error: 'Could not run' };
const SEV = { error: 'error', warning: 'warning', info: 'info' };
const esc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** @param {{ status: string, exitCode: number, runUrl?: string|null, results: any[], repo?: string, prNumber?: number, commitSha?: string }} r */
export function renderMarkdown(r) {
  const lines = [`## Specimo shipped parity: ${ICON[r.status] ?? r.status}`, ''];
  const scope = [r.repo && r.prNumber ? `${r.repo}#${r.prNumber}` : r.repo, r.commitSha ? `commit ${String(r.commitSha).slice(0, 7)}` : null].filter(Boolean).join(' · ');
  if (scope) lines.push(scope, '');
  if (r.selection) {
    const sel = r.selection;
    if (sel.mode === 'full') lines.push(`**Affected screens:** all checked, because ${esc(sel.reason)}.`, '');
    else {
      const keys = Object.keys(sel.screens);
      lines.push(`**Affected screens** (changes since ${esc(sel.base)}): ${keys.length ? keys.map((k) => `${esc(k)} (${esc(sel.screens[k].join('; '))})`).join(', ') : 'none'}.${sel.ignored ? ` ${sel.ignored} changed file${sel.ignored === 1 ? '' : 's'} can't affect the UI.` : ''}`, '');
    }
  }
  if (!r.results.length) lines.push('Nothing was checked.');
  const byScreen = new Map();
  for (const x of r.results) byScreen.set(x.screen, [...(byScreen.get(x.screen) ?? []), x]);
  const rank = { error: 2, warning: 1, info: 0 };
  const rows = [...byScreen.entries()].map(([screen, rs]) => {
    const worst = rs.reduce((w, x) => (rank[x.severity] > rank[w] ? x.severity : w), 'info');
    const infra = rs.some((x) => x.category === 'infra' && x.severity === 'error');
    const findings = rs.flatMap((x) => (x.findings ?? []).filter((f) => f.severity !== 'info').map((f) => ({ ...f, where: x.scenario ? `${x.scenario.viewport}/${x.scenario.theme}` : '' })));
    findings.sort((a, b) => rank[b.severity] - rank[a.severity]);
    return { screen, worst, infra, findings, rs };
  });
  rows.sort((a, b) => Number(b.infra) - Number(a.infra) || rank[b.worst] - rank[a.worst]);
  // Run-wide notes (screen "*") only get a row when they need attention.
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i].screen === '*' && rows[i].worst === 'info' && !rows[i].infra) rows.splice(i, 1);
  if (rows.length) {
    lines.push('| Screen | Result | Top findings |', '| --- | --- | --- |');
    for (const row of rows) {
      const result = row.infra ? 'could not run' : row.worst === 'info' ? 'matches the design' : `${row.findings.length} ${row.worst === 'error' ? 'blocking' : 'warning'}${row.findings.length === 1 ? '' : 's'}`;
      const top = row.findings.slice(0, 3).map((f) => `${SEV[f.severity]}: ${esc(f.element && f.element !== 'page' ? `${f.element}: ` : '')}${esc(f.message)}${f.where ? ` (${f.where})` : ''}`).join('<br>') || '';
      const name = row.screen === '*' ? 'All screens' : r.screenUrl ? `[${esc(row.screen)}](${r.screenUrl(row.screen)})` : esc(row.screen);
      lines.push(`| ${name} | ${result} | ${top} |`);
    }
    lines.push('');
  }
  if (r.runUrl) lines.push(`Screen names link to their Shipped tab in Specimo, where designers can accept or flag each difference.`, '');
  if (r.results.some((x) => x.category === 'a11y')) lines.push('Accessibility findings come from automated checks (axe-core), which catch only part of WCAG; keyboard and screen-reader testing still matter.', '');
  lines.push(r.exitCode === 2 ? 'The check could not run completely: fix the setup above, it is never counted as a pass.' : r.exitCode === 1 ? 'Blocking findings: fix them, or ask a designer to accept the deviation in Specimo.' : 'No blocking findings.');
  return lines.join('\n');
}
