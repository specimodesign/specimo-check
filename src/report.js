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

/**
 * DSGN-203… DSGN-223: the fix prompt for one result, the same text the API stores (parity.service defaultFixPrompt), from
 * the findings that still need work (accepted ones are info and left out).
 */
export function fixPromptFor(screen, version, result) {
  const open = (result.findings ?? []).filter((f) => f.severity === 'error' || f.severity === 'warning');
  if (!open.length || !result.scenario) return null;
  const s = result.scenario;
  const where = `state "${s.state}", ${s.theme} theme, ${s.viewport} viewport`;
  return [
    `The implemented screen "${screen}" doesn't match its approved design${version ? ` (version ${version})` : ''} (${result.category}, ${where}).`,
    `Call get_approved_screen with screen "${screen}" for the source, tokens and components, then fix:`,
    ...open.slice(0, 15).map((f, i) => `${i + 1}. ${f.element ? `${f.element}: ` : ''}${f.message}${f.token ? ` (use token ${f.token})` : ''}`),
    'Prefer design-system fixes (tokens, mapped components) over one-off CSS, keep data-specimo-id attributes, then run `specimo check --screen ' + screen + '` again.',
  ].join('\n');
}

const INFRA_HINTS = [
  [/couldn't load the app|ECONNREFUSED|answered HTTP 5|net::ERR/i, 'Start the app before the check and wait until it answers (the CI snippet has a "Wait for the app" step), and make sure --base-url points at it.'],
  [/chromium|browser/i, 'Install the browser first: npx -y playwright-core install --with-deps chromium-headless-shell'],
  [/approved design from Specimo|token was rejected|401|403/i, 'Check SPECIMO_TOKEN (a read & write project token from Specimo → Project → Connect agent) and SPECIMO_API.'],
  [/scenario|adapter/i, 'Fix the scenario adapter named above: it must register its mocks and call goto().'],
];

/**
 * DSGN-223: a self-contained block for a coding agent that only sees the CI log: every blocking finding, the fix prompt
 * per screen and scenario, and where the rest lives. Capped (findings and bytes) with a pointer to the report artifact.
 * Empty when nothing blocks.
 */
export function renderAgentBlock(r, { maxFindings = 200, maxBytes = 64_000 } = {}) {
  if (r.exitCode === 2) {
    const infra = r.results.filter((x) => x.category === 'infra' && x.severity === 'error');
    const msgs = [...new Set(infra.flatMap((x) => (x.findings ?? []).map((f) => `${x.screen === '*' ? '' : `${x.screen}: `}${f.message}`)))];
    const hints = [...new Set(msgs.flatMap((m) => INFRA_HINTS.filter(([re]) => re.test(m)).map(([, h]) => h)))];
    return ['## For coding agents: the check could not run', '', 'This is a setup problem, not a design difference. It never counts as a pass.', '', ...msgs.map((m) => `- ${m}`), '', ...(hints.length ? ['How to fix:', ...hints.map((h) => `- ${h}`), ''] : []), 'Then run the check again: npx @specimo/check --base-url <your app URL>'].join('\n');
  }
  if (r.exitCode !== 1) return '';
  const blocking = r.results.filter((x) => x.category !== 'infra' && (x.findings ?? []).some((f) => f.severity === 'error'));
  const out = ['## For coding agents: blocking differences from the approved design', '', 'Fix these in the code (not in .specimo.json: never lower a severity to pass). Accepted differences are already left out.', ''];
  let shown = 0;
  let total = 0;
  let cut = false;
  const byScreen = new Map();
  for (const x of blocking) byScreen.set(x.screen, [...(byScreen.get(x.screen) ?? []), x]);
  for (const [screen, rs] of byScreen) {
    const lines = [`### ${screen}`];
    for (const x of rs) {
      const where = x.scenario ? `${x.scenario.state}, ${x.scenario.viewport}, ${x.scenario.theme}` : 'all scenarios';
      const fs = x.findings.filter((f) => f.severity === 'error');
      total += fs.length;
      for (const f of fs) {
        if (shown >= maxFindings || Buffer.byteLength([...out, ...lines].join('\n')) > maxBytes) { cut = true; break; }
        const detail = f.property ? `${f.property}: expected ${f.expected ?? '?'}, got ${f.actual ?? '?'}` : f.message;
        lines.push(`- [${x.category} · ${where}] ${f.element ? `${f.element} · ` : ''}${detail}${f.token ? ` (use token ${f.token})` : ''}${f.property ? ` — ${f.message}` : ''}`);
        shown++;
      }
      const prompt = x.fixPrompt ?? fixPromptFor(screen, x.version, x);
      if (prompt && !cut) lines.push('', `Fix prompt (${x.category} · ${where}):`, '```text', prompt, '```', '');
    }
    out.push(...lines, '');
    if (cut) break;
  }
  if (cut) out.push(`(${total - shown > 0 ? total - shown : 'More'} more blocking findings not shown: see specimo-report/report.json in the job artifacts.)`, '');
  const screens = [...byScreen.keys()];
  out.push('When done: run `npx @specimo/check --screen ' + (screens.length === 1 ? screens[0] : '<key>') + '` locally until it passes.', 'Designer decisions and every finding: MCP tool get_parity_results (screen key), or specimo-report/report.json.');
  return out.join('\n');
}
