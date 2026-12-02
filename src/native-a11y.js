/**
 * Accessibility on native apps (DSGN-282, E13). Web runs axe-core on the real app; native apps are checked from the
 * snapshot their Specimo tests write (elements with role, label, text and frame in accessibility order, plus a 1×
 * screenshot):
 *
 * - controls without an accessibility label (error)
 * - touch targets below WCAG 2.2 AA's 24×24 (error) or the platform guideline: 44 pt on iOS, 48 dp on Android (warning)
 * - text contrast below 4.5:1 (3:1 for large text), with colours sampled from the screenshot (warning: sampled)
 * - reading order: an element read before one that sits clearly above it (warning)
 */
const CONTROLS = new Set(['button', 'link', 'textbox', 'checkbox', 'switch', 'radio', 'slider', 'combobox', 'searchbox']);
const TEXTUAL = new Set(['text', 'heading', 'link', 'button']);

const lum = ([r, g, b]) => {
  const c = [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const rgb = (s) => s?.match(/\d+/g)?.slice(0, 3).map(Number) ?? null;
/** WCAG contrast ratio of two rgb() strings. */
export function contrastRatio(a, b) {
  const x = rgb(a), y = rgb(b);
  if (!x || !y) return null;
  const [hi, lo] = [lum(x), lum(y)].sort((p, q) => q - p);
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

const nameOf = (e) => (e.label || e.text || e.placeholder || '').trim();
const describe = (e) => `${e.role ?? 'element'}${nameOf(e) ? ` “${nameOf(e).slice(0, 50)}”` : ''}${e.id ? ` [${e.id}]` : ''}`;

/**
 * @param snapshot native snapshot (format 1)
 * @param palettes optional per-element { bg, fg } sampled from the screenshot (same order as snapshot.elements)
 * @param fontSizeOf optional (element) → estimated font size in pt
 */
export function nativeA11yFindings(snapshot, palettes = [], fontSizeOf = () => null, only = null) {
  const findings = [];
  const guideline = snapshot.platform === 'android' ? 48 : 44;
  const unit = snapshot.platform === 'android' ? 'dp' : 'pt';
  // `only`: the elements to check (duplicates and covered leftovers removed by the caller); default all.
  const els = snapshot.elements.map((e, i) => ({ ...e, i })).filter((e) => e.frame && e.frame[2] > 0 && e.frame[3] > 0 && (!only || only.has(snapshot.elements[e.i])));
  for (const e of els) {
    const [, , w, h] = e.frame;
    if (CONTROLS.has(e.role) && !nameOf(e)) {
      findings.push({ id: `${e.id ?? e.i}|label`, element: describe(e), property: 'accessibility-label', expected: 'a label screen readers announce', actual: '(none)', severity: 'error', message: `${describe(e)} has no accessibility label: screen readers announce it without a name` });
    }
    // Text fields report their inner editing area on iOS; their touch area is the field around it.
    if (CONTROLS.has(e.role) && e.role !== 'textbox' && e.role !== 'searchbox') {
      const min = Math.min(w, h);
      if (min < 24) findings.push({ id: `${e.id ?? e.i}|target`, element: describe(e), property: 'touch-target', expected: '≥ 24×24 (WCAG 2.2 AA)', actual: `${Math.round(w)}×${Math.round(h)} ${unit}`, severity: 'error', message: `${describe(e)} is ${Math.round(w)}×${Math.round(h)} ${unit}: too small to tap reliably (WCAG 2.2 needs at least 24×24)` });
      else if (min < guideline) findings.push({ id: `${e.id ?? e.i}|target`, element: describe(e), property: 'touch-target', expected: `≥ ${guideline}×${guideline} ${unit}`, actual: `${Math.round(w)}×${Math.round(h)} ${unit}`, severity: 'warning', message: `${describe(e)} is ${Math.round(w)}×${Math.round(h)} ${unit}, under the ${snapshot.platform === 'android' ? 'Material' : 'Apple'} guideline of ${guideline}×${guideline}` });
    }
    const p = palettes[e.i];
    if (TEXTUAL.has(e.role ?? 'text') && (e.text || e.label) && p?.bg && p?.fg) {
      const ratio = contrastRatio(p.fg, p.bg);
      const fs = fontSizeOf(e);
      const large = fs !== null && (fs >= 24 || (fs >= 18.5 && e.role === 'heading'));
      const need = large ? 3 : 4.5;
      if (ratio !== null && ratio < need) findings.push({ id: `${e.id ?? e.i}|contrast`, element: describe(e), property: 'contrast', expected: `≥ ${need}:1`, actual: `${ratio}:1 (${p.fg} on ${p.bg})`, severity: 'warning', message: `${describe(e)} has a contrast of about ${ratio}:1 (${need}:1 needed), sampled from the screenshot` });
    }
  }
  // Reading order: the elements that break the visual order (top to bottom, then left to right). Elements in the longest
  // run that already follows it are fine; the rest are out of place. Rows count as one line (tops within 6 pt).
  const named = els.filter((e) => nameOf(e));
  const visual = [...named].sort((a, b) => (Math.abs(a.frame[1] - b.frame[1]) <= 6 ? a.frame[0] - b.frame[0] : a.frame[1] - b.frame[1]));
  const rank = new Map(visual.map((e, k) => [e, k]));
  const seq = named.map((e) => rank.get(e));
  const tails = [], prev = new Array(seq.length).fill(-1), at = [];
  seq.forEach((r, k) => {
    let lo = 0, hi = tails.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (seq[tails[mid]] < r) lo = mid + 1; else hi = mid; }
    prev[k] = lo ? tails[lo - 1] : -1;
    tails[lo] = k;
    at[k] = lo;
  });
  const keep = new Set();
  for (let k = tails.length ? tails[tails.length - 1] : -1; k >= 0; k = prev[k]) keep.add(k);
  named.forEach((e, k) => {
    if (keep.has(k)) return;
    const after = visual[rank.get(e) - 1];
    findings.push({ id: `${e.id ?? e.i}|order`, element: describe(e), property: 'reading-order', expected: after ? `read after ${describe(after)}` : 'read first', actual: 'out of reading order', severity: 'warning', message: `${describe(e)} is out of reading order: screen readers reach it at a different point than it appears on screen${after ? ` (it sits after ${describe(after)})` : ''}` });
  });
  return findings;
}
