// E15 phase 2, iOS: the trees the UIKit and SwiftUI readers write for the reference card are trees the importer
// accepts. The same files are the expected output of the Swift tests (apps/native/ios/Tests).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { validateTree } from '../src/snapshot-tree.js';
import { treeToCapture } from '../src/tree-import.js';

const read = (name) => JSON.parse(readFileSync(new URL(`./${name}`, import.meta.url), 'utf8'));
const file = { version: 1, ids: {}, code: {}, types: { PrimaryButton: { component: 'chip' } } };
const helperCopy = (name) => new URL(`../../native/ios/Tests/SpecimoScreensTests/Fixtures/${name}`, import.meta.url);

for (const [name, fixture] of [['UIKit', 'fixtures-ios-uikit-tree.json'], ['SwiftUI', 'fixtures-ios-swiftui-tree.json']]) {
  test(`${name}: the reference card is a valid tree and imports with the values the code set`, () => {
    const tree = read(fixture);
    assert.doesNotThrow(() => validateTree(tree));
    const { root, stats } = treeToCapture(tree, { width: 393, height: 400, file });
    const card = root.children[0];
    assert.equal(card.style['background-color'], '#F4F1EA');
    assert.equal(card.style['border-radius'], '12px');
    assert.equal(card.style['border-width'], '1px');
    // 16 in the code; iOS draws the 1 pt border over the content, so the reader takes it off (same box in CSS)
    assert.equal(card.style.padding, '15px 15px 15px 15px');
    assert.equal(card.style.gap, '12px');
    const [title, sub, row] = card.children;
    assert.deepEqual([title.tag, title.text, title.style['font-size'], title.style['font-weight']], ['p', 'Jazz night', '22px', '700']);
    assert.equal(sub.style.color, '#5B5B66');
    assert.equal(row.style['flex-direction'], 'row');
    assert.equal(row.style['align-items'], 'center');
    const button = row.children.at(-1);
    assert.equal(button.id, 'buy', 'the id is the part before @');
    assert.deepEqual([button.component, button.variant], ['button', 'primary'], 'the id the app wrote wins over the type name');
    assert.equal(button.text, 'Buy ticket');
    assert.equal(button.style['background-color'], '#3355FF');
    assert.equal(button.style['border-radius'], '8px');
    assert.equal(button.style.padding, '12px 20px 12px 20px');
    assert.equal(button.style.color, '#FFFFFF');
    assert.deepEqual(stats.untranslated, {});
    if (name === 'UIKit') {
      assert.equal(card.id, 'event-card');
      assert.equal(root.style.padding, '40px 24px 0px 24px');
      assert.equal(row.style['justify-content'], 'space-between');
      assert.equal(button.tag, 'button');
    } else {
      assert.equal(card.style.margin, '40px 24px 0px 24px');
      assert.equal(row.children.length, 3, 'the Spacer between the price and the button is kept');
      assert.equal(row.children[1].style.flex, '1 1 0%');
    }
  });

  test(`${name}: the helper's copy of the fixture is the same file`, { skip: !existsSync(helperCopy(fixture)) && 'outside the monorepo' }, () => {
    assert.deepEqual(JSON.parse(readFileSync(helperCopy(fixture), 'utf8')), read(fixture));
  });
}
