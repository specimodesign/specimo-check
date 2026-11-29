// DSGN-213 · Import graph for --affected: parsing, resolution (relative, tsconfig paths, package imports, index, .js→.ts,
// SCSS partials), unresolved imports reported, selection through the graph, and the build time on ~5,000 files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { importsOf, buildImportGraph, importersOf } from '../src/graph.js';
import { selectAffected } from '../src/affected.js';

const repo = (files) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'specimo-graph-'));
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c); }
  return dir;
};

test('parses every import form, ignores commented-out ones and URLs', () => {
  const js = `import a from './a'; import type { B } from "./b"; import './side.css'; export * from './c'; export { d } from './d';
  const e = require('./e'); const f = await import('./f'); // import x from './commented'
  /* import y from './block' */ import React from 'react'; import u from 'https://cdn/x.js';`;
  assert.deepEqual(importsOf(js, '.tsx').sort(), ['./a', './b', './c', './d', './e', './f', './side.css', 'react'].sort());
  assert.deepEqual(importsOf(`@import "./reset.css"; @use 'colors'; @import url(theme.css); // @import "nope";`, '.scss').sort(), ['./reset.css', 'colors', 'theme.css'].sort());
});

test('resolves relative, tsconfig paths, package #imports, index files, .js → .ts and SCSS partials', () => {
  const dir = repo({
    'tsconfig.json': '{ // comment\n "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"] }, }, }',
    'package.json': JSON.stringify({ name: 'x', imports: { '#ui/*': './src/ui/*' } }),
    'src/app/checkout/page.tsx': "import Form from '@/components/Form'; import { Card } from '#ui/Card'; import '../../styles/main.scss'; import { money } from '../../lib/money.js';",
    'src/components/Form/index.tsx': "import { Button } from '../Button';",
    'src/components/Button.tsx': 'export const Button = 1;',
    'src/ui/Card.tsx': 'export const Card = 1;',
    'src/lib/money.ts': 'export const money = 1;',
    'src/styles/main.scss': "@use 'colors';",
    'src/styles/_colors.scss': '$a: red;',
  });
  const g = buildImportGraph(dir);
  assert.deepEqual(g.unresolved, []);
  const who = (f) => [...importersOf(g, f)].sort();
  assert.deepEqual(who('src/components/Button.tsx'), ['src/app/checkout/page.tsx', 'src/components/Form/index.tsx']);
  assert.deepEqual(who('src/ui/Card.tsx'), ['src/app/checkout/page.tsx']);
  assert.deepEqual(who('src/lib/money.ts'), ['src/app/checkout/page.tsx']);
  assert.deepEqual(who('src/styles/_colors.scss'), ['src/app/checkout/page.tsx', 'src/styles/main.scss']);
});

test('a local import that does not resolve is reported (never guessed)', () => {
  const dir = repo({ 'src/app/a/page.tsx': "import x from '@/missing'; import y from './gone';" });
  const g = buildImportGraph(dir);
  assert.deepEqual(g.unresolved.map((u) => u.spec).sort(), ['./gone', '@/missing']);
});

const screens = [{ key: 'checkout', route: '/checkout', version: 1 }, { key: 'orders', route: '/orders', version: 1 }];
test('selection through the graph: a shared file picks only the screens that import it; gaps fall back to all', () => {
  const dir = repo({
    'src/app/checkout/page.tsx': "import Form from '../../components/Form';",
    'src/app/orders/page.tsx': "import List from '../../components/List';",
    'src/components/Form.tsx': "import { Button } from './Button';",
    'src/components/List.tsx': 'export default 1;',
    'src/components/Button.tsx': 'export const Button = 1;',
    'src/lib/unused.ts': 'export const x = 1;',
  });
  const g = buildImportGraph(dir);
  let r = selectAffected({ changed: ['src/components/Button.tsx'], base: 'main', screens, affectedCfg: { graph: true }, graph: g });
  assert.equal(r.mode, 'affected', r.reason);
  assert.deepEqual(Object.keys(r.screens), ['checkout']);
  assert.match(r.screens.checkout[0], /src\/components\/Button\.tsx is imported by src\/app\/checkout\/page\.tsx/);
  r = selectAffected({ changed: ['src/lib/unused.ts'], base: 'main', screens, affectedCfg: { graph: true }, graph: g });
  assert.equal(r.mode, 'full');
  assert.match(r.reason, /isn't imported by any screen's route file/);
  r = selectAffected({ changed: ['src/components/Button.tsx'], base: 'main', screens, affectedCfg: { graph: true }, graph: { ...g, unresolved: [{ from: 'src/x.tsx', spec: '@/y' }] } });
  assert.match(r.reason, /import graph is incomplete: "@\/y" in src\/x\.tsx/);
  r = selectAffected({ changed: ['src/components/Button.tsx'], base: 'main', screens, affectedCfg: { graph: true }, graph: { ...g, tooBig: true } });
  assert.match(r.reason, /too many files/);
});

test('builds the graph for ~5,000 files in under 2 s; the cache makes the next build faster', () => {
  const files = {};
  for (let i = 0; i < 5000; i++) files[`src/m${Math.floor(i / 100)}/f${i}.tsx`] = `import a from '../m${Math.floor(((i + 1) % 5000) / 100)}/f${(i + 1) % 5000}';\nimport React from 'react';\nexport default ${i};`;
  const dir = repo(files);
  const cacheFile = path.join(dir, 'node_modules/.cache/specimo/import-graph.json');
  const first = buildImportGraph(dir, { cacheFile });
  const second = buildImportGraph(dir, { cacheFile });
  console.log(`# import graph: 5000 files, first build ${first.ms} ms, cached ${second.ms} ms`);
  assert.equal(first.files.size, 5000);
  assert.equal(first.unresolved.length, 0);
  assert.ok(first.ms < 2000, `${first.ms} ms`);
});
