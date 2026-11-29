/**
 * Accessibility on the real app (DSGN-195): axe-core on the shipped page and on the approved design, so a violation the
 * design doesn't have is called out as a regression; plus accessible names the design gave and the app lost.
 * Automated checks catch only part of WCAG: keyboard and screen-reader testing still matter.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';

let axeSource;
const axe = () => (axeSource ??= fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8'));

/** Runs axe in the page; returns [{ rule, impact, help, targets: [selector] }]. */
export async function axeViolations(page) {
  await page.addScriptTag({ content: axe() });
  return page.evaluate(async () => {
    const r = await window.axe.run(document, { resultTypes: ['violations'], runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
    return r.violations.map((v) => ({ rule: v.id, impact: v.impact, help: v.help, targets: v.nodes.map((n) => String(n.target?.[0] ?? '')).slice(0, 20) }));
  });
}

const SEV = { critical: 'error', serious: 'error', moderate: 'warning', minor: 'info' };

/**
 * Findings for the app: every violation (severity from its impact), marked as a regression when the design passes that
 * rule; plus lost accessible names from the element comparison.
 */
export function a11yFindings(screenKey, appViolations, designViolations, lostNames = []) {
  const designRules = new Set(designViolations.map((v) => v.rule));
  const out = appViolations.map((v) => {
    const regression = !designRules.has(v.rule);
    return {
      id: `${screenKey}|a11y:${v.rule}`,
      element: v.targets.slice(0, 3).join(', ') || 'page',
      property: v.rule,
      expected: regression ? 'passes, as in the design' : 'passes',
      actual: `${v.targets.length} element${v.targets.length === 1 ? '' : 's'} fail`,
      severity: SEV[v.impact] ?? 'warning',
      message: `${v.help} (${v.impact ?? 'unknown impact'}, ${v.targets.length} element${v.targets.length === 1 ? '' : 's'})${regression ? ' — the approved design passes this' : ''}`,
    };
  });
  return [...out, ...lostNames];
}
