/**
 * DSGN-317 (E15 phase 2): the measured tree of a format 2 snapshot — the screen as the app declares it, written by a
 * reporter running inside the app (React Native first; Compose, Views, UIKit and SwiftUI follow the same shape).
 *
 * A node (only `type` is required; numbers are dp/pt, colours #RRGGBB or #RRGGBBAA):
 *   { type: view|text|image|input|button|scroll, id, text, label, frame: [x, y, w, h],
 *     component: { name, props },
 *     layout: { direction: row|column, gap, padding: [t, r, b, l], justify, align, wrap },
 *     style:  { background, radius, borderWidth, borderColor, opacity },
 *     font:   { family, size, weight, lineHeight, align, color },
 *     size:   { width: fill|hug|<n>, height: fill|hug|<n>, grow },
 *     margin: [t, r, b, l],
 *     untranslated: { <style name>: <count> },   // what the reporter saw but this format has no place for
 *     inferred: [layout|style|font|size],         // groups the reporter could not read
 *     children: [] }
 */
export const TREE_TYPES = ['view', 'text', 'image', 'input', 'button', 'scroll'];
export const TREE_GROUPS = ['layout', 'style', 'font', 'size'];
export const MAX_TREE_NODES = 4000;
export const MAX_TREE_DEPTH = 60;
const JUSTIFY = ['start', 'center', 'end', 'space-between', 'space-around', 'space-evenly'];
const ALIGN = ['start', 'center', 'end', 'stretch', 'baseline'];
const COLOR = /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v) => typeof v === 'number' && Number.isFinite(v);

/** Validates a tree. Returns { nodes }; throws an Error whose message starts with the path of the bad value. */
export function validateTree(tree) {
  let nodes = 0;
  const walk = (n, path, depth) => {
    const at = (k) => (path ? `${path}.${k}` : k);
    const fail = (k, why) => { throw new Error(`${at(k)}: ${why}`); };
    if (depth > MAX_TREE_DEPTH) throw new Error(`${path || 'tree'}: too deep (more than ${MAX_TREE_DEPTH} levels)`);
    if (!isObject(n)) throw new Error(`${path || 'tree'}: expected an object`);
    if (++nodes > MAX_TREE_NODES) throw new Error(`tree: too many nodes (more than ${MAX_TREE_NODES})`);
    if (!TREE_TYPES.includes(n.type)) fail('type', `"${n.type}" is not one of ${TREE_TYPES.join(', ')}`);
    for (const k of ['id', 'text', 'label']) if (n[k] !== undefined && typeof n[k] !== 'string') fail(k, 'must be a string');
    const four = (k, v, where = at(k)) => { if (v !== undefined && !(Array.isArray(v) && v.length === 4 && v.every(num))) throw new Error(`${where}: must be four numbers`); };
    four('frame', n.frame);
    four('margin', n.margin);
    if (n.component !== undefined && !(isObject(n.component) && typeof n.component.name === 'string' && n.component.name && (n.component.props === undefined || isObject(n.component.props)))) fail('component', 'must be { name, props }');
    const group = (k, check) => { if (n[k] === undefined) return; if (!isObject(n[k])) fail(k, 'must be an object'); check(n[k], (f, why) => fail(`${k}.${f}`, why)); };
    const optNum = (o, f, bad, min = 0) => { if (o[f] !== undefined && !(num(o[f]) && o[f] >= min)) bad(f, 'must be a number'); };
    const optIn = (o, f, list, bad) => { if (o[f] !== undefined && !list.includes(o[f])) bad(f, `"${o[f]}" is not one of ${list.join(', ')}`); };
    const optColor = (o, f, bad) => { if (o[f] !== undefined && !(typeof o[f] === 'string' && COLOR.test(o[f]))) bad(f, `"${o[f]}" must be #RRGGBB or #RRGGBBAA`); };
    group('layout', (l, bad) => {
      optIn(l, 'direction', ['row', 'column'], bad); optIn(l, 'justify', JUSTIFY, bad); optIn(l, 'align', ALIGN, bad); optNum(l, 'gap', bad);
      if (l.padding !== undefined) four('padding', l.padding, at('layout.padding'));
      if (l.wrap !== undefined && typeof l.wrap !== 'boolean') bad('wrap', 'must be true or false');
    });
    group('style', (s, bad) => { optColor(s, 'background', bad); optColor(s, 'borderColor', bad); optNum(s, 'radius', bad); optNum(s, 'borderWidth', bad); optNum(s, 'opacity', bad); });
    group('font', (f, bad) => {
      optNum(f, 'size', bad); optNum(f, 'weight', bad); optNum(f, 'lineHeight', bad); optColor(f, 'color', bad); optIn(f, 'align', ['left', 'center', 'right', 'justify'], bad);
      if (f.family !== undefined && typeof f.family !== 'string') bad('family', 'must be a string');
    });
    group('size', (s, bad) => {
      for (const f of ['width', 'height']) if (s[f] !== undefined && !(s[f] === 'fill' || s[f] === 'hug' || (num(s[f]) && s[f] >= 0))) bad(f, `"${s[f]}" must be fill, hug or a number`);
      optNum(s, 'grow', bad);
    });
    if (n.untranslated !== undefined && !(isObject(n.untranslated) && Object.values(n.untranslated).every(num))) fail('untranslated', 'must be an object of name → count');
    if (n.inferred !== undefined && !(Array.isArray(n.inferred) && n.inferred.every((g) => TREE_GROUPS.includes(g)))) fail('inferred', `must be a list of ${TREE_GROUPS.join(', ')}`);
    if (n.children !== undefined) {
      if (!Array.isArray(n.children)) fail('children', 'must be a list');
      n.children.forEach((c, i) => walk(c, `${at('children')}[${i}]`, depth + 1));
    }
  };
  walk(tree, '', 0);
  return { nodes };
}
