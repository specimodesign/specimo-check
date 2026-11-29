/**
 * Runs inside the page (page.evaluate). Self-contained: no imports, no closures.
 * Returns a snapshot of the meaningful elements (ids, roles, names, boxes, computed styles) plus resolved token values.
 * Colours are normalised to rgb()/rgba() through a canvas so oklch(), color-mix() and named colours compare equally.
 *
 * @param {{ tokenVars?: string[], maxElements?: number }} opts
 */
export function collectInPage(opts) {
  const tokenVars = (opts && opts.tokenVars) || [];
  const maxElements = (opts && opts.maxElements) || 1500;
  const STYLE_PROPS = [
    'display', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'row-gap', 'column-gap',
    'color', 'background-color', 'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width', 'border-top-color', 'border-top-style',
    'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius',
    'font-family', 'font-weight', 'font-size', 'line-height', 'letter-spacing', 'text-align', 'text-transform', 'box-shadow', 'opacity',
  ];
  const COLOR_PROPS = new Set(['color', 'background-color', 'border-top-color']);
  const LANDMARK = { header: 'banner', footer: 'contentinfo', main: 'main', nav: 'navigation', form: 'form', aside: 'complementary' };
  const NAME_FROM_CONTENT = new Set(['button', 'link', 'heading', 'checkbox', 'radio', 'tab', 'menuitem', 'option', 'switch', 'cell', 'columnheader', 'rowheader', 'tooltip', 'treeitem']);
  const INPUT_ROLE = { checkbox: 'checkbox', radio: 'radio', range: 'slider', button: 'button', submit: 'button', reset: 'button', image: 'button', search: 'searchbox' };

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const colorCache = new Map();
  const toRgb = (c) => {
    if (!c) return c;
    if (colorCache.has(c)) return colorCache.get(c);
    let out = c;
    try {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#000';
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      out = a === 255 ? `rgb(${r}, ${g}, ${b})` : a === 0 ? 'transparent' : `rgba(${r}, ${g}, ${b}, ${Math.round((a / 255) * 100) / 100})`;
    } catch {}
    colorCache.set(c, out);
    return out;
  };
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const roleOf = (el) => {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit.split(/\s+/)[0];
    const tag = el.tagName.toLowerCase();
    if (tag === 'button') return 'button';
    if (tag === 'a') return el.hasAttribute('href') ? 'link' : null;
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (tag === 'img' || tag === 'svg') return el.getAttribute('alt') === '' || el.getAttribute('aria-hidden') === 'true' ? null : 'img';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'select') return 'combobox';
    if (tag === 'input') return INPUT_ROLE[(el.getAttribute('type') || 'text').toLowerCase()] || 'textbox';
    if (tag === 'ul' || tag === 'ol') return 'list';
    if (tag === 'li') return 'listitem';
    return LANDMARK[tag] || null;
  };
  const nameOf = (el) => {
    const aria = el.getAttribute('aria-label');
    if (aria) return clean(aria);
    const by = el.getAttribute('aria-labelledby');
    if (by) return clean(by.split(/\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' '));
    if (el.id) {
      const label = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (label) return clean(label.textContent);
    }
    const alt = el.getAttribute('alt');
    if (alt) return clean(alt);
    const tag = el.tagName.toLowerCase();
    if (tag === 'input' || tag === 'textarea') return clean(el.getAttribute('placeholder') || el.getAttribute('value') || '');
    // Name from content only where ARIA allows it; landmarks and lists are named by aria-label alone.
    if (!NAME_FROM_CONTENT.has(roleOf(el) || '')) return clean(el.getAttribute('title') || '');
    return clean(el.innerText || el.textContent || el.getAttribute('title') || '').slice(0, 80);
  };
  const ownText = (el) => clean(Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ')).slice(0, 120);
  const pathOf = (el) => {
    const parts = [];
    for (let e = el; e && e !== document.body && e.parentElement; e = e.parentElement) {
      const tag = e.tagName.toLowerCase();
      const same = Array.from(e.parentElement.children).filter((c) => c.tagName === e.tagName);
      parts.unshift(same.length > 1 ? `${tag}:${same.indexOf(e) + 1}` : tag);
    }
    return parts.join('>');
  };

  const out = [];
  const all = document.body ? document.body.querySelectorAll('*') : [];
  for (const el of all) {
    if (out.length >= maxElements) break;
    if (el.closest('[data-pg-ignore], script, style, template, noscript, head')) continue;
    const tag = el.tagName.toLowerCase();
    const id = el.getAttribute('data-specimo-id');
    const role = roleOf(el);
    const text = ownText(el);
    if (!id && !role && !text) continue;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const visible = cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
    if (!visible && !id) continue;
    const styles = {};
    for (const p of STYLE_PROPS) {
      const v = cs.getPropertyValue(p);
      styles[p] = COLOR_PROPS.has(p) ? toRgb(v) : v;
    }
    const comp = el.closest('[data-ds-component]');
    out.push({
      id: id || null,
      tag,
      role,
      name: nameOf(el),
      text,
      component: comp ? comp.getAttribute('data-ds-component') : el.getAttribute('data-specimo-component'),
      specimoComponent: el.getAttribute('data-specimo-component'),
      bound: !!el.closest('[data-bind], [data-repeat]'),
      path: pathOf(el),
      visible,
      rect: { x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height) },
      styles,
    });
  }

  // Token values as this page resolves them (per mode/scheme), via probes so colours and lengths are comparable.
  const probe = document.createElement('div');
  probe.setAttribute('data-pg-ignore', '');
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;left:-9999px;top:0';
  (document.body || document.documentElement).appendChild(probe);
  const tokens = {};
  const root = getComputedStyle(document.documentElement);
  const declared = (v, depth = 0) => {
    const raw = root.getPropertyValue(v).trim();
    const m = raw.match(/^var\(\s*(--[\w-]+)\s*(?:,\s*(.+))?\)$/);
    return m && depth < 10 ? declared(m[1], depth + 1) || (m[2] || '').trim() : raw;
  };
  for (const v of tokenVars) {
    const raw = root.getPropertyValue(v).trim();
    if (!raw) continue;
    const value = declared(v);
    let color = null, px = null;
    if (CSS.supports('color', value)) color = toRgb(value);
    else if (CSS.supports('width', value)) {
      probe.style.width = value;
      const w = getComputedStyle(probe).width;
      px = /px$/.test(w) ? parseFloat(w) : null;
      probe.style.width = '';
    }
    tokens[v] = { raw, value, color, px };
  }
  probe.remove();

  return {
    url: location.href,
    page: { width: document.documentElement.scrollWidth, height: Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0) },
    elements: out,
    tokens,
  };
}
