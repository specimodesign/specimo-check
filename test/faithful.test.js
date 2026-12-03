// DSGN-312: helpers of the faithful web capture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cssUrls, unionSheets, assetFor, replaceUrls, FREEZE_CSS } from '../src/faithful.js';

test('cssUrls resolves url() against the stylesheet, leaving data:, fragments and blobs alone', () => {
  const css = '@font-face{src:url(/_next/static/media/a.woff2) format("woff2")} .h{background:url("../img/hero.jpg")} .i{mask:url(#m)} .d{background:url(data:image/png;base64,AAA)} .b{background:url(blob:x)}';
  assert.deepEqual(cssUrls(css, 'http://app.test/_next/static/css/page.css').map((u) => u.url), ['http://app.test/_next/static/media/a.woff2', 'http://app.test/_next/static/img/hero.jpg']);
});

test('unionSheets keeps the first copy of each stylesheet, in order', () => {
  assert.equal(unionSheets(['.a{}', ' .b{} ', '.a{}', '', '.c{}']), '.a{}\n\n.b{}\n\n.c{}');
});

test('assetFor names files by content: same bytes, same name; fonts and images told apart', () => {
  const f = assetFor(Buffer.from('x'), 'font/woff2', 'http://a/x.woff2', 'abcdef0123456789ffff');
  assert.deepEqual(f, { name: 'font-abcdef0123456789', filename: 'font-abcdef0123456789.woff2', mimeType: 'font/woff2' });
  const i = assetFor(Buffer.from('x'), 'image/jpeg; charset=binary', 'http://a/_next/image?url=%2Fh.jpg&w=1080', '0123456789abcdef0000');
  assert.deepEqual(i, { name: 'img-0123456789abcdef', filename: 'img-0123456789abcdef.jpg', mimeType: 'image/jpeg' });
  assert.equal(assetFor(Buffer.from('x'), '', 'http://a/logo.svg', 'f'.repeat(20)).mimeType, 'image/svg');
});

test('replaceUrls rewrites raw and HTML-escaped URLs, longest first', () => {
  const map = new Map([['http://a/x.png', 'img-1'], ['http://a/x.png?w=2&q=75', 'img-2']]);
  const html = '<img src="http://a/x.png?w=2&amp;q=75"><img src="http://a/x.png"><div style="background:url(&quot;http://a/x.png&quot;)"></div>';
  assert.equal(replaceUrls(html, map), '<img src="asset:img-2"><img src="asset:img-1"><div style="background:url(&quot;asset:img-1&quot;)"></div>');
});

test('the freeze rule ends animations and transitions at once', () => {
  assert.match(FREEZE_CSS, /animation-duration:0s!important/);
  assert.match(FREEZE_CSS, /transition-duration:0s!important/);
});
