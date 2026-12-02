// DSGN-283 (E13): `specimo lint tokens` for Swift, Kotlin/Compose, Android layout XML and React Native styles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lintPaths, tokenValues, lintSwift, lintKotlin, lintAndroidXml, lintReactNative } from '../src/lint.js';

const tokens = [
  { name: 'color.primary', cssVar: '--color-primary', value: '#3355ff', type: 'color' },
  { name: 'font.size.body', cssVar: '--font-size-body', value: '16px', type: 'typography' },
  { name: 'space.4', cssVar: '--space-4', value: '16px', type: 'spacing' },
  { name: 'radius.md', cssVar: '--radius-md', value: '12px', type: 'radius' },
];
const tv = tokenValues(tokens);

test('Swift: colours and SwiftUI literals', () => {
  const f = lintSwift(`Text("Hi")
  .padding(16)
  .padding(.horizontal, 20)
  .background(Color(red: 0.2, green: 0.333, blue: 1.0))
  .cornerRadius(12)
  .foregroundColor(Color(hex: "#ff0000"))
let x = 1 // .padding(16) in a comment is ignored
Text("x").padding(16) // specimo-ignore`, 'A.swift', tv);
  assert.deepEqual(f.map((x) => [x.line, x.value, x.token ?? null, x.exact]), [
    [2, '16', 'space.4', true],
    [3, '20', 'space.4', false],
    [4, 'Color(red: 0.2, green: 0.333, blue: 1.0)', 'color.primary', true],
    [5, '12', 'radius.md', true],
    [6, 'Color(hex: "#ff0000"', null, false],
  ]);
  assert.match(f[0].message, /use DesignTokens\.space4/);
});

test('Kotlin/Compose: Color(0x…), dp and sp', () => {
  const f = lintKotlin(`Box(Modifier.padding(16.dp).background(Color(0xFF3355FF)))
Text("x", fontSize = 13.sp)
Spacer(Modifier.height(1.dp))`, 'A.kt', tv);
  assert.deepEqual(f.map((x) => [x.value, x.token ?? null, x.exact]), [['Color(0xFF3355FF)', 'color.primary', true], ['16.dp', 'space.4', true], ['13.sp', 'font.size.body', false]]);
});

test('Android layout XML (not resource values files)', () => {
  const layout = `<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android" android:padding="16dp" android:background="#FF3355FF"><TextView android:textSize="14sp"/></LinearLayout>`;
  const f = lintAndroidXml(layout, 'app/src/main/res/layout/main.xml', tv);
  assert.deepEqual(f.map((x) => [x.value, x.exact]), [['#FF3355FF', true], ['16dp', true], ['14sp', false]]);
  assert.deepEqual(lintAndroidXml('<resources><color name="a">#FF3355FF</color></resources>', 'app/src/main/res/values/colors.xml', tv), []);
});

test('React Native: unitless numbers on style keys, only in RN files', () => {
  const rn = `import { StyleSheet } from 'react-native';
const s = StyleSheet.create({ card: { padding: 16, borderRadius: 12, flex: 1, opacity: 0.5 }, t: { fontSize: 15 } });`;
  const f = lintReactNative(rn, 'Card.tsx', tv);
  assert.deepEqual(f.map((x) => [x.value, x.exact]), [['padding: 16', true], ['borderRadius: 12', true], ['fontSize: 15', false]]);
  assert.deepEqual(lintReactNative('const s = { padding: 16 }', 'web.ts', tv), []);
});

test('lintPaths walks Swift, Kotlin and XML files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lint-'));
  mkdirSync(join(dir, 'res', 'layout'), { recursive: true });
  writeFileSync(join(dir, 'View.swift'), 'x.padding(16)');
  writeFileSync(join(dir, 'Screen.kt'), 'Modifier.padding(16.dp)');
  writeFileSync(join(dir, 'res', 'layout', 'a.xml'), '<View xmlns:android="x" android:padding="16dp"/>');
  const r = lintPaths([dir], tokens);
  assert.equal(r.files, 3);
  assert.equal(r.findings.length, 3);
});

test('Specimo-generated token and support files are skipped', async () => {
  const { lintFile } = await import('../src/lint.js');
  assert.deepEqual(lintFile('// DesignTokens.kt\n// Generated from "Demo" design tokens. Do not edit by hand.\nval Space4 = 16.dp', 'DesignTokens.kt', tv), []);
  assert.deepEqual(lintFile("// SpecimoSupport.swift: helpers for Specimo's SwiftUI screen exports.\nx.padding(16)", 'SpecimoSupport.swift', tv), []);
});

test('font sizes match type tokens only; spacing never matches type tokens', () => {
  const f = lintKotlin('Text("x", fontSize = 16.sp)\nModifier.padding(16.dp)', 'A.kt', tv);
  assert.deepEqual(f.map((x) => [x.value, x.token]), [['16.sp', 'font.size.body'], ['16.dp', 'space.4']]);
});

test('DSGN-286: radius positions match radius tokens, other lengths never do; shadows are skipped', async () => {
  const { lintKotlin, lintSwift, lintReactNative } = await import('../src/lint.js');
  const tv = { colors: [], lengths: [{ name: 'space.2', px: 8, type: 'spacing' }, { name: 'radius.sm', px: 8, type: 'radius' }, { name: 'space.8', px: 32, type: 'spacing' }] };
  const kt = lintKotlin('Modifier.dropShadow(shape, Shadow(radius = 32.dp, offset = DpOffset(0.dp, 12.dp))).background(c.surface, RoundedCornerShape(8.dp)).padding(8.dp)', 'a.kt', tv);
  assert.deepEqual(kt.filter((f) => f.exact).map((f) => `${f.value} ${f.token}`), ['8.dp radius.sm', '8.dp space.2']);
  const sw = lintSwift('    .background(c, in: RoundedRectangle(cornerRadius: 8))\n    .padding(8)', 'a.swift', tv);
  assert.deepEqual(sw.filter((f) => f.exact).map((f) => f.token), ['radius.sm', 'space.2']);
  const rn = lintReactNative("import { View } from 'react-native';\nconst s = { borderRadius: 8, padding: 8 };", 'a.tsx', tv);
  assert.deepEqual(rn.filter((f) => f.exact).map((f) => f.token), ['radius.sm', 'space.2']);
});
