/**
 * DSGN-317 (E15 phase 2): a measured tree (snapshot format 2, see snapshot-tree.js) becomes the platform-neutral
 * capture directly. Nothing is estimated: layout, colours and type are the values the app declared. Groups the
 * reporter could not read are passed on as `inferred`, and style names without a place in the format are counted.
 */
import { identify } from './components-file.js';
import { TREE_GROUPS } from './snapshot-tree.js';

const TAG = { view: 'div', scroll: 'div', image: 'img', input: 'input', button: 'button' };
const px = (n) => `${Math.round(n * 10) / 10}px`;
const four = (v) => v.map(px).join(' ');
const JUSTIFY = { start: 'flex-start', end: 'flex-end' };
const ALIGN = { start: 'flex-start', end: 'flex-end' };

function fontStyle(f, style) {
  if (f.size !== undefined) style['font-size'] = px(f.size);
  if (f.weight !== undefined) style['font-weight'] = String(f.weight);
  // A native font name ("Inter-SemiBold") is rarely a web font: fall back to the system font, never to a serif.
  if (f.family) style['font-family'] = `"${f.family.replace(/"/g, '')}", system-ui, sans-serif`;
  if (f.lineHeight !== undefined) style['line-height'] = px(f.lineHeight);
  if (f.align) style['text-align'] = f.align;
  if (f.color) style.color = f.color;
}

/**
 * @param {object} tree a validated tree
 * @param {{ width: number, height: number, file?: object | null, image?: (node: object) => string | null }} o
 * @returns {{ root: object, stats: { nodes: number, measured: number, inferred: number, untranslated: Record<string, number> } }}
 */
export function treeToCapture(tree, o) {
  const stats = { nodes: 0, measured: 0, inferred: 0, untranslated: {} };
  const node = (n, parentDirection) => {
    stats.nodes++;
    const inferred = n.inferred ?? [];
    stats.inferred += inferred.length;
    stats.measured += TREE_GROUPS.filter((g) => n[g] && !inferred.includes(g)).length;
    for (const [k, c] of Object.entries(n.untranslated ?? {})) stats.untranslated[k] = (stats.untranslated[k] ?? 0) + c;

    const out = { tag: n.type === 'text' ? (parentDirection === 'row' ? 'span' : 'p') : TAG[n.type] };
    const style = {};
    if (n.id) out.id = n.id;
    const l = n.layout;
    if (l) {
      style.display = 'flex';
      if (l.direction) style['flex-direction'] = l.direction;
      if (l.align) style['align-items'] = ALIGN[l.align] ?? l.align;
      if (l.justify) style['justify-content'] = JUSTIFY[l.justify] ?? l.justify;
      if (l.gap) style.gap = px(l.gap);
      if (l.padding && l.padding.some((v) => v)) style.padding = four(l.padding);
      if (l.wrap) style['flex-wrap'] = 'wrap';
    }
    const s = n.style;
    if (s) {
      if (s.background) style['background-color'] = s.background;
      if (s.radius) style['border-radius'] = px(s.radius);
      if (s.borderWidth) Object.assign(style, { 'border-width': px(s.borderWidth), 'border-style': 'solid', ...(s.borderColor ? { 'border-color': s.borderColor } : {}) });
      if (s.opacity !== undefined && s.opacity !== 1) style.opacity = String(s.opacity);
    }
    if (n.font) fontStyle(n.font, style);
    const z = n.size;
    if (z) {
      const main = parentDirection === 'row' ? 'width' : 'height';
      for (const axis of ['width', 'height']) {
        if (z[axis] === 'fill') { if (axis === main) style.flex = '1 1 0%'; else style['align-self'] = 'stretch'; }
        else if (typeof z[axis] === 'number') style[axis] = px(z[axis]);
      }
      if (z.grow && !style.flex) style['flex-grow'] = String(z.grow);
    }
    if (n.margin && n.margin.some((v) => v)) style.margin = four(n.margin);

    const kids = n.children ?? [];
    if (n.type === 'text') { if (n.text) out.text = n.text; }
    else if (n.type === 'input') out.attrs = { type: 'text', placeholder: n.label || n.text || '' };
    else if (n.type === 'image') { out.label = n.label || ''; const src = o.image?.(n); if (src) out.attrs = { src }; }
    else if (n.type === 'button' && kids.length === 1 && kids[0].type === 'text' && !(kids[0].children ?? []).length) {
      // A button's own label is its text, with the label's type on the button (same rule as the frame engine).
      const label = node(kids[0], l?.direction ?? 'column');
      if (label.text) out.text = label.text;
      for (const [k, v] of Object.entries(label.style ?? {})) if (!(k in style)) style[k] = v;
    } else if (kids.length) out.children = kids.map((c) => node(c, l?.direction ?? 'column'));
    else if (n.text) out.text = n.text;
    if (n.label && n.type !== 'image' && n.type !== 'input' && n.label !== out.text) out.label = n.label;

    // A browser draws its own border and grey fill on <button>; the app's button has only what the tree says.
    if (n.type === 'button') { if (!style['border-width']) style['border-width'] = '0px'; if (!style['background-color']) style['background-color'] = 'transparent'; }
    if (Object.keys(style).length) out.style = style;
    out.inferred = [...inferred];
    // Identity: the id the app wrote, then specimo.components.json.
    identify(o.file ?? null, out, n.component);
    return out;
  };
  const root = node(tree, 'column');
  root.tag = 'main';
  root.style = { ...(root.style ?? {}), 'min-height': px(o.height) };
  return { root, stats };
}

/** Image nodes that have a frame, in walk order (to crop them from the screenshot). */
export function treeImages(tree, out = []) {
  if (tree.type === 'image' && tree.frame) out.push(tree);
  for (const c of tree.children ?? []) treeImages(c, out);
  return out;
}
