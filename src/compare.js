/**
 * Element-level parity (ADR-022): match design elements to implementation elements, compare what a designer cares about
 * (size, spacing, colour, type, radius, shadow, visibility) and name the design token for each expected value.
 * Pure and deterministic: takes two snapshots from collectInPage().
 */

/** @typedef {{ id: string|null, tag: string, role: string|null, name: string, text: string, component: string|null, path: string, visible: boolean, rect: {x:number,y:number,w:number,h:number}, styles: Record<string,string> }} El */
/** @typedef {{ elements: El[], tokens: Record<string, {raw:string,color:string|null,px:number|null}>, page: {width:number,height:number} }} Snapshot */

export const DEFAULT_TOLERANCES = { px: 1, sizePx: 2, sizeRatio: 0.01, colorDeltaE: 2.5, fontSizePx: 0.5 };

const IMPORTANT_ROLES = new Set(['button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'slider', 'heading', 'img']);

// ── colour ────────────────────────────────────────────────────────────────────
export function parseRgb(s) {
  if (!s) return null;
  if (s === 'transparent') return [0, 0, 0, 0];
  const m = s.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)/);
  if (!m) return null;
  const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
  return [+m[1], +m[2], +m[3], a];
}
const lin = (c) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
function oklab([r, g, b]) {
  const R = lin(r), G = lin(g), B = lin(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
/** OKLab distance × 100 (≈ 1 is a just-noticeable difference). Alpha differences count fully. */
export function deltaE(a, b) {
  const x = parseRgb(a), y = parseRgb(b);
  if (!x || !y) return a === b ? 0 : Infinity;
  if (x[3] === 0 && y[3] === 0) return 0;
  const [l1, a1, b1] = oklab(x), [l2, a2, b2] = oklab(y);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2) * 100 + Math.abs(x[3] - y[3]) * 100;
}

// ── tokens ────────────────────────────────────────────────────────────────────
/** cssVar → token name, built from the bundle's tokens. */
export function tokenIndex(bundleTokens = [], resolved = {}) {
  const byVar = new Map(bundleTokens.map((t) => [t.cssVar, t]));
  const colors = [], lengths = [];
  for (const [v, r] of Object.entries(resolved)) {
    const t = byVar.get(v);
    if (!t) continue;
    if (r.color && r.color !== 'transparent') colors.push({ name: t.name, color: r.color });
    else if (r.px !== null && r.px !== undefined) lengths.push({ name: t.name, type: t.type, px: r.px });
  }
  return {
    color(c) {
      let best = null;
      for (const t of colors) {
        const d = deltaE(c, t.color);
        if (d < 1 && (!best || d < best.d)) best = { name: t.name, d };
      }
      return best?.name ?? null;
    },
    length(px, prefer) {
      const hits = lengths.filter((t) => Math.abs(t.px - px) < 0.5);
      if (!hits.length) return null;
      return (hits.find((t) => prefer.includes(t.type)) ?? hits[0]).name;
    },
  };
}

// ── matching ──────────────────────────────────────────────────────────────────
const norm = (s) => (s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const meaningful = (e) => !!(e.id || e.role || e.text);
export const labelOf = (e) => {
  const what = e.role ? `${e.role}` : `<${e.tag}>`;
  const name = e.name || e.text;
  return `${what}${name ? ` “${name.slice(0, 50)}”` : ''}${e.id ? ` [${e.id}]` : ''}`;
};

/**
 * Pairs design elements with implementation elements: data-specimo-id, then role + accessible name, then tag + own text,
 * then component + position among same-component elements. Each implementation element is used once.
 */
export function matchElements(design, impl, opts = {}) {
  const used = new Set();
  const pairs = [];
  const missing = [];
  const take = (d, i, how) => {
    used.add(i);
    pairs.push({ design: d, impl: i, how });
  };
  const pending = design.filter((d) => meaningful(d) && d.visible);
  const byId = new Map(impl.filter((i) => i.id).map((i) => [i.id, i]));
  let rest = [];
  for (const d of pending) {
    const i = d.id ? byId.get(d.id) : null;
    if (i && !used.has(i)) take(d, i, 'id');
    else rest.push(d);
  }
  const strategies = [
    ['role-name', (e) => (e.role && e.name ? `${e.role}|${norm(e.name)}` : null)],
    ['tag-text', (e) => (e.text ? `${e.tag}|${norm(e.text)}` : null)],
    ['role-path', (e) => (e.role ? `${e.role}|${e.path}` : null)],
    // DSGN-215/216: native snapshots have no tags or paths: pair by visible text whatever the element, then by role in
    // order for input controls only (the second text field with the second text field); headings and buttons must match
    // by their text, so a changed label is reported.
    ...(opts.native ? [['text', (e) => (e.text || e.name ? norm(e.text || e.name) : null)], ['role-order', (e) => (['textbox', 'checkbox', 'switch', 'combobox', 'slider', 'radio', 'searchbox'].includes(e.role ?? '') ? e.role : null)]] : []),
  ];
  for (const [how, keyOf] of strategies) {
    const buckets = new Map();
    for (const i of impl) {
      if (used.has(i)) continue;
      const k = keyOf(i);
      if (k) buckets.set(k, [...(buckets.get(k) ?? []), i]);
    }
    const next = [];
    for (const d of rest) {
      const k = keyOf(d);
      // Same key several times (e.g. three "Save" buttons): pair them in document order.
      const i = k ? buckets.get(k)?.find((x) => !used.has(x)) : undefined;
      if (i) take(d, i, how);
      else next.push(d);
    }
    rest = next;
  }
  // An app wraps the screen (a #root, a layout, a router outlet), so an element's path from <body> is longer than in the
  // design. Elements with no id, name or text (lists, list items, landmarks) have only their place to go by: the same
  // role where one path ends with the other is the same element.
  {
    const tail = (a, b) => a === b || a.endsWith(`>${b}`) || b.endsWith(`>${a}`);
    const next = [];
    for (const d of rest) {
      const i = d.role && d.path ? impl.find((x) => !used.has(x) && x.role === d.role && x.path && tail(x.path, d.path)) : undefined;
      if (i) take(d, i, 'role-path');
      else next.push(d);
    }
    rest = next;
  }
  // DSGN-288: native, no id and a different text (a changed label, a wrong translation): the same kind of text element
  // at about the same place on screen is the same element, so the change is reported as copy, not as missing.
  if (opts.native) {
    const textual = (e) => !!(e.text || e.name) && !['textbox', 'checkbox', 'switch', 'combobox', 'slider', 'radio', 'searchbox', 'image'].includes(e.role ?? '');
    const kind = (e) => (['heading', 'button', 'link'].includes(e.role ?? '') ? e.role : 'text');
    const centre = (e) => [e.rect.x + e.rect.w / 2, e.rect.y + e.rect.h / 2];
    const next = [];
    for (const d of rest) {
      if (!textual(d) || !d.rect) { next.push(d); continue; }
      const [dx, dy] = centre(d);
      let best = null;
      for (const i of impl) {
        if (used.has(i) || !textual(i) || !i.rect || kind(i) !== kind(d)) continue;
        const [ix, iy] = centre(i);
        // Same row (vertical centres within the taller line) and horizontally overlapping.
        const sameRow = Math.abs(iy - dy) <= Math.max(d.rect.h, i.rect.h, 12) * 1.25;
        const overlapX = Math.min(d.rect.x + d.rect.w, i.rect.x + i.rect.w) - Math.max(d.rect.x, i.rect.x) > 0;
        if (!sameRow || !overlapX) continue;
        const dist = Math.hypot(ix - dx, iy - dy);
        if (!best || dist < best.dist) best = { i, dist };
      }
      if (best) take(d, best.i, 'position');
      else next.push(d);
    }
    rest = next;
  }
  for (const d of rest) {
    const sameComp = d.component ? impl.filter((i) => !used.has(i) && i.component === d.component && i.tag === d.tag) : [];
    if (sameComp.length) take(d, sameComp[0], 'component');
    else missing.push(d);
  }
  return { pairs, missing, extraIds: impl.filter((i) => i.id && !design.some((d) => d.id === i.id)).map((i) => i.id) };
}

// ── comparison ────────────────────────────────────────────────────────────────
const px = (v) => (/^-?[\d.]+px$/.test(v ?? '') ? parseFloat(v) : null);
const firstFamily = (v) => norm((v || '').split(',')[0].replace(/["']/g, ''));
const SIDES = ['top', 'right', 'bottom', 'left'];
const CORNERS = ['top-left', 'top-right', 'bottom-right', 'bottom-left'];

/**
 * Compare matched pairs. Returns findings: { id, element, property, expected, actual, token, severity, message }.
 * @param {{ design: Snapshot, impl: Snapshot, bundleTokens?: any[], tolerances?: Partial<typeof DEFAULT_TOLERANCES>, textAgnostic?: boolean }} o
 */
export function compareSnapshots(o) {
  const tol = { ...DEFAULT_TOLERANCES, ...(o.tolerances ?? {}) };
  const tokens = tokenIndex(o.bundleTokens, o.design.tokens ?? {});
  const { pairs, missing, extraIds } = matchElements(o.design.elements, o.impl.elements, { native: o.native });
  const findings = [];
  const keyOf = (d) => d.id ?? `${d.role ?? d.tag}:${norm(d.name || d.text).slice(0, 40)}:${d.path}`;
  const add = (d, property, expected, actual, extra = {}) => {
    const label = labelOf(d);
    findings.push({ id: `${keyOf(d)}|${property}`, element: label, component: d.specimoComponent || d.component || undefined, property, expected: String(expected), actual: String(actual), token: extra.token ?? undefined, severity: extra.severity ?? 'warning', message: extra.message ?? `${property} ${actual}, design ${expected}${extra.token ? ` = ${extra.token}` : ''}` });
  };

  for (const d of missing) {
    // Native apps have no accessibility element for a layout container without text (form, card, label wrapper).
    if (o.native && !IMPORTANT_ROLES.has(d.role) && !(d.text ?? '').trim()) continue;
    const important = !!d.id || IMPORTANT_ROLES.has(d.role);
    add(d, 'presence', 'present', 'missing', { severity: important ? 'error' : 'warning', message: `${labelOf(d)} is in the design but not in the implementation` });
  }

  for (const { design: d, impl: i, how } of pairs) {
    if (d.id && how !== 'id') add(d, 'specimo-id', d.id, 'none', { severity: 'info', message: `matched by ${how}; add data-specimo-id="${d.id}" so parity stays reliable` });
    if (!i.visible) {
      add(d, 'visibility', 'visible', 'hidden', { severity: d.id || IMPORTANT_ROLES.has(d.role) ? 'error' : 'warning', message: `${labelOf(d)} is hidden in the implementation` });
      continue;
    }
    // DSGN-195: a name the design gives (button, link, field, image…) must survive into the app.
    if (d.name && !i.name && IMPORTANT_ROLES.has(d.role)) findings.push({ id: `${keyOf(d)}|accessible-name`, element: labelOf(d), component: d.specimoComponent || d.component || undefined, property: 'accessible-name', expected: d.name, actual: '(none)', severity: 'error', message: `${labelOf(d)} has no accessible name in the app (the design calls it "${d.name.slice(0, 60)}")`, category: 'a11y' });
    // DSGN-198: the design uses a design-system component here; the app should render that component (marked), not look-alike markup.
    if (o.components && d.specimoComponent && i.specimoComponent !== d.specimoComponent) findings.push({ id: `${keyOf(d)}|component`, element: labelOf(d), component: d.specimoComponent || d.component || undefined, property: 'component', expected: d.specimoComponent, actual: i.specimoComponent ?? 'custom markup', severity: 'warning', message: `${labelOf(d)} should be the "${d.specimoComponent}" component; the app renders ${i.specimoComponent ? `"${i.specimoComponent}"` : 'its own markup'} (use the mapped component, which carries data-specimo-component="${d.specimoComponent}")`, category: 'components' });
    // DSGN-197: copy. Static design text always; text from mock data only when an adapter feeds the same data.
    if (o.copy && (!d.bound || o.copy === 'all')) {
      const dt = norm(d.text || (['button', 'link', 'heading'].includes(d.role) ? d.name : '')), it = norm(i.text || (['button', 'link', 'heading'].includes(i.role) ? i.name : ''));
      if (dt && dt !== it) findings.push({ id: `${keyOf(d)}|copy`, element: labelOf(d), component: d.specimoComponent || d.component || undefined, property: 'text', expected: (d.text || d.name).slice(0, 120), actual: (i.text || i.name || '(empty)').slice(0, 120), severity: 'warning', message: `text "${(i.text || i.name || '').slice(0, 60)}", design "${(d.text || d.name).slice(0, 60)}"`, category: 'copy' });
    }
    // DSGN-215/216: native snapshots carry no CSS; compare only the style properties the implementation reports.
    const ds = d.styles, is = o.onlyKnownStyles ? { ...d.styles, ...Object.fromEntries(Object.entries(i.styles ?? {}).filter(([, v]) => v !== undefined && v !== null)) } : i.styles;
    // Size (position depends on surrounding content; size is what the design fixes).
    // Native text sizes to its content (web blocks fill the line): compare sizes of controls only there.
    // Native accessibility frames cover a control's own view; only an id on the styled view (what Specimo's exports emit)
    // gives the full box, so native sizes are compared for id-paired controls only.
    const sized = !o.native || (how === 'id' && (['button', 'textbox', 'link', 'img', 'combobox', 'slider'].includes(d.role ?? '') || ['button', 'input', 'img', 'select', 'textarea'].includes(d.tag)));
    for (const [prop, a, b] of sized ? [['width', d.rect.w, i.rect.w], ['height', d.rect.h, i.rect.h]] : []) {
      if (Math.abs(a - b) > Math.max(tol.sizePx, a * tol.sizeRatio)) add(d, prop, `${a}px`, `${b}px`);
    }
    // Box: padding, border width, radius — grouped when all sides agree.
    const group = (name, keys, prefer) => {
      const diffs = keys.filter((k) => {
        const a = px(ds[k]), b = px(is[k]);
        return a !== null && b !== null ? Math.abs(a - b) > tol.px : (ds[k] ?? '') !== (is[k] ?? '');
      });
      if (!diffs.length) return;
      const same = (s) => keys.every((k) => s[k] === s[keys[0]]);
      if (diffs.length === keys.length && same(ds) && same(is)) {
        const e = ds[keys[0]];
        add(d, name, e, is[keys[0]], { token: px(e) !== null ? tokens.length(px(e), prefer) : null });
      } else for (const k of diffs) add(d, k, ds[k], is[k], { token: px(ds[k]) !== null ? tokens.length(px(ds[k]), prefer) : null });
    };
    group('padding', SIDES.map((s) => `padding-${s}`), ['spacing', 'size']);
    group('border-width', SIDES.map((s) => `border-${s}-width`), ['size', 'other']);
    group('border-radius', CORNERS.map((c) => `border-${c}-radius`), ['radius']);
    if (/flex|grid/.test(ds.display ?? '')) for (const k of ['row-gap', 'column-gap']) {
      const a = px(ds[k]), b = px(is[k]);
      if (a !== null && b !== null && Math.abs(a - b) > tol.px) add(d, k === 'row-gap' ? 'gap' : 'column-gap', ds[k], is[k], { token: tokens.length(a, ['spacing']) });
    }
    // Colour.
    const colorProps = ['color', 'background-color', ...(px(ds['border-top-width']) ? ['border-top-color'] : [])];
    for (const k of colorProps) {
      if (deltaE(ds[k], is[k]) > tol.colorDeltaE) add(d, k === 'border-top-color' ? 'border-color' : k, ds[k], is[k], { token: tokens.color(ds[k]) });
    }
    // Typography.
    if (d.text || d.role === 'button' || d.role === 'link' || d.role === 'heading') {
      if (firstFamily(ds['font-family']) !== firstFamily(is['font-family'])) add(d, 'font-family', firstFamily(ds['font-family']), firstFamily(is['font-family']));
      if (ds['font-weight'] !== is['font-weight']) add(d, 'font-weight', ds['font-weight'], is['font-weight']);
      const fa = px(ds['font-size']), fb = px(is['font-size']);
      if (fa !== null && fb !== null && Math.abs(fa - fb) > tol.fontSizePx) add(d, 'font-size', ds['font-size'], is['font-size'], { token: tokens.length(fa, ['typography', 'size']) });
      const la = px(ds['line-height']), lb = px(is['line-height']);
      if ((la === null) !== (lb === null) ? ds['line-height'] !== is['line-height'] : la !== null && Math.abs(la - lb) > tol.px) add(d, 'line-height', ds['line-height'], is['line-height']);
      const sa = px(ds['letter-spacing']) ?? 0, sb = px(is['letter-spacing']) ?? 0;
      if (Math.abs(sa - sb) > 0.25) add(d, 'letter-spacing', ds['letter-spacing'], is['letter-spacing']);
      if (ds['text-transform'] !== is['text-transform']) add(d, 'text-transform', ds['text-transform'], is['text-transform']);
    }
    // Shadow and opacity.
    const shadow = (v) => (v === 'none' || !v ? 'none' : v.replace(/rgba?\([^)]*\)/g, (c) => c.replace(/\s/g, '')).replace(/\s+/g, ' '));
    if (shadow(ds['box-shadow']) !== shadow(is['box-shadow'])) add(d, 'box-shadow', ds['box-shadow'], is['box-shadow']);
    if (Math.abs(parseFloat(ds.opacity ?? '1') - parseFloat(is.opacity ?? '1')) > 0.05) add(d, 'opacity', ds.opacity, is.opacity);
  }

  // A size change that padding, borders or type already explain is noise: keep the cause, drop the symptom.
  const CAUSES = new Set(['padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'border-width', 'font-size', 'font-family', 'font-weight', 'line-height', 'letter-spacing', 'gap', 'column-gap', 'text-transform']);
  const explained = new Set(findings.filter((f) => CAUSES.has(f.property)).map((f) => f.id.slice(0, f.id.lastIndexOf('|'))));
  const kept = findings.filter((f) => !((f.property === 'width' || f.property === 'height') && explained.has(f.id.slice(0, f.id.lastIndexOf('|')))));
  const rank = { error: 0, warning: 1, info: 2 };
  kept.sort((a, b) => rank[a.severity] - rank[b.severity]);
  findings.length = 0;
  findings.push(...kept);

  const designMeaningful = o.design.elements.filter((e) => meaningful(e) && e.visible);
  const coverage = {
    designElements: designMeaningful.length,
    matched: pairs.length,
    byId: pairs.filter((p) => p.how === 'id').length,
    designIds: designMeaningful.filter((e) => e.id).length,
    missing: missing.length,
    extraIds,
  };
  return { findings, coverage, pairs };
}

/** Worst severity of a set of findings ('info' when empty). */
export function worstSeverity(findings) {
  return findings.some((f) => f.severity === 'error') ? 'error' : findings.some((f) => f.severity === 'warning') ? 'warning' : 'info';
}

// ── token drift (DSGN-196) ────────────────────────────────────────────────────
const DRIFT_COLOR = ['color', 'background-color', 'border-top-color'];
const DRIFT_LENGTH = ['padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'row-gap', 'column-gap', 'border-top-left-radius', 'font-size'];

/**
 * Values in the shipped app that match no design token and appear nowhere in the approved design: one finding per
 * property and value, with how many elements use it and the nearest token. 0 and auto are never drift.
 */
export function tokenDrift(design, impl, bundleTokens = []) {
  const resolved = Object.values(design.tokens ?? {});
  const tokenColors = resolved.map((t) => t.color).filter(Boolean);
  const tokenPx = resolved.map((t) => t.px).filter((x) => x !== null && x !== undefined);
  const designValues = new Set(design.elements.flatMap((e) => [...DRIFT_COLOR, ...DRIFT_LENGTH].map((p) => `${p}=${e.styles[p]}`)));
  const seen = new Map();
  for (const e of impl.elements) {
    if (!e.visible) continue;
    for (const p of DRIFT_COLOR) {
      const v = e.styles[p];
      if (!v || v === 'transparent' || /rgba\([^)]*,\s*0\)$/.test(v)) continue;
      if (p === 'border-top-color' && !px(e.styles['border-top-width'])) continue;
      if (designValues.has(`${p}=${v}`) || tokenColors.some((c) => deltaE(c, v) < 1)) continue;
      const k = `${p}=${v}`;
      seen.set(k, { p, v, n: (seen.get(k)?.n ?? 0) + 1, el: seen.get(k)?.el ?? labelOf(e) });
    }
    for (const p of DRIFT_LENGTH) {
      const n = px(e.styles[p]);
      if (n === null || n === 0) continue;
      if (designValues.has(`${p}=${e.styles[p]}`) || tokenPx.some((t) => Math.abs(t - n) < 0.5)) continue;
      const k = `${p}=${e.styles[p]}`;
      seen.set(k, { p, v: e.styles[p], n: (seen.get(k)?.n ?? 0) + 1, el: seen.get(k)?.el ?? labelOf(e) });
    }
  }
  const nearest = (p, v) => {
    if (DRIFT_COLOR.includes(p)) {
      let best = null;
      for (const t of bundleTokens) {
        const c = design.tokens?.[t.cssVar]?.color;
        if (!c) continue;
        const d = deltaE(c, v);
        if (!best || d < best.d) best = { name: t.name, d };
      }
      return best && best.d < 15 ? best.name : null;
    }
    const n = px(v);
    let best = null;
    for (const t of bundleTokens) {
      const tp = design.tokens?.[t.cssVar]?.px;
      if (tp === null || tp === undefined) continue;
      if (!best || Math.abs(tp - n) < best.d) best = { name: t.name, d: Math.abs(tp - n) };
    }
    return best && best.d <= Math.max(4, n * 0.25) ? best.name : null;
  };
  return [...seen.values()].sort((a, b) => b.n - a.n).slice(0, 50).map(({ p, v, n, el }) => {
    const near = nearest(p, v);
    return { id: `drift|${p}|${v}`, element: n > 1 ? `${el} and ${n - 1} more` : el, property: p.replace('-top-left', '').replace('border-top-color', 'border-color'), expected: near ? `a token (nearest: ${near})` : 'a design token', actual: v, token: near ?? undefined, severity: 'warning', message: `${p} ${v} on ${n} element${n === 1 ? '' : 's'} matches no design token${near ? ` (nearest: ${near})` : ''}` };
  });
}
