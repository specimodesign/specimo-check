/**
 * Pixel layer (evidence, not the main signal — ADR-022). Same algorithm as Visual QA (DSGN-51): per-channel
 * tolerance, 24 px cells with ≥ 8 % mismatching pixels merged into regions, a faded diff image. Different page heights
 * are padded with white and reported, never thrown. Runs in a blank browser page (canvas), so no native image deps.
 */

/** Runs inside the browser. Inputs are PNG base64 of the same width. */
async function pixelDiffInPage({ design, impl, tolerance, maxHeight }) {
  const load = (b64) =>
    new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Unreadable image'));
      img.src = `data:image/png;base64,${b64}`;
    });
  const [d, i] = await Promise.all([load(design), load(impl)]);
  const width = d.naturalWidth;
  const designH = Math.min(d.naturalHeight, maxHeight);
  const implH = Math.min(Math.round(i.naturalHeight * (width / i.naturalWidth)), maxHeight);
  const H = Math.max(designH, implH);
  const canvas = (h) => Object.assign(document.createElement('canvas'), { width, height: h });
  const paint = (img, w, h) => {
    const c = canvas(H);
    const x = c.getContext('2d');
    x.fillStyle = '#fff';
    x.fillRect(0, 0, width, H);
    x.drawImage(img, 0, 0, w, h);
    return x.getImageData(0, 0, width, H).data;
  };
  const a = paint(d, width, d.naturalHeight);
  const b = paint(i, width, Math.round(i.naturalHeight * (width / i.naturalWidth)));
  const out = new ImageData(width, H);
  const o = out.data;
  const limit = Math.round((tolerance / 100) * 255);
  const CELL = 24;
  const cols = Math.ceil(width / CELL), rows = Math.ceil(H / CELL);
  const cellBad = new Uint32Array(cols * rows);
  let bad = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      const diff = Math.max(Math.abs(a[p] - b[p]), Math.abs(a[p + 1] - b[p + 1]), Math.abs(a[p + 2] - b[p + 2]));
      if (diff > limit) {
        bad++;
        cellBad[Math.floor(y / CELL) * cols + Math.floor(x / CELL)]++;
        o[p] = 230; o[p + 1] = 0; o[p + 2] = 64; o[p + 3] = 255;
      } else {
        const g = 255 - Math.round((255 - (b[p] * 0.3 + b[p + 1] * 0.59 + b[p + 2] * 0.11)) * 0.25);
        o[p] = g; o[p + 1] = g; o[p + 2] = g; o[p + 3] = 255;
      }
    }
  }
  const oc = canvas(H);
  oc.getContext('2d').putImageData(out, 0, 0);
  const diff = oc.toDataURL('image/png').split(',')[1];
  const hot = new Uint8Array(cols * rows);
  for (let k = 0; k < hot.length; k++) hot[k] = cellBad[k] >= CELL * CELL * 0.08 ? 1 : 0;
  const seen = new Uint8Array(cols * rows);
  const regions = [];
  for (let k = 0; k < hot.length; k++) {
    if (!hot[k] || seen[k]) continue;
    let minC = cols, minR = rows, maxC = 0, maxR = 0, pixels = 0;
    const stack = [k];
    seen[k] = 1;
    while (stack.length) {
      const c = stack.pop();
      const cx = c % cols, cy = Math.floor(c / cols);
      minC = Math.min(minC, cx); maxC = Math.max(maxC, cx); minR = Math.min(minR, cy); maxR = Math.max(maxR, cy);
      pixels += cellBad[c];
      for (const n of [cx > 0 ? c - 1 : -1, cx < cols - 1 ? c + 1 : -1, cy > 0 ? c - cols : -1, cy < rows - 1 ? c + cols : -1]) {
        if (n >= 0 && hot[n] && !seen[n]) { seen[n] = 1; stack.push(n); }
      }
    }
    const x = minC * CELL, y = minR * CELL;
    const w = Math.min((maxC + 1) * CELL, width) - x, h = Math.min((maxR + 1) * CELL, H) - y;
    regions.push({ x, y, w, h, percent: Math.round((pixels / (w * h)) * 1000) / 10 });
  }
  regions.sort((p, q) => q.w * q.h * q.percent - p.w * p.h * p.percent);
  return {
    mismatchRatio: Math.round((bad / (width * H)) * 1e5) / 1e5,
    width,
    height: H,
    regions: regions.slice(0, 20),
    diff,
    sizes: designH !== implH ? { design: [width, designH], impl: [i.naturalWidth, i.naturalHeight] } : null,
  };
}

/**
 * Compare two full-page PNGs.
 * @param {import('playwright-core').BrowserContext} ctx
 * @param {Buffer} design
 * @param {Buffer} impl
 * @param {{ tolerance?: number, maxHeight?: number }} [opts] tolerance = per-channel percent (default 10)
 */
export async function pixelCompare(ctx, design, impl, opts = {}) {
  const page = await ctx.newPage();
  try {
    const r = await page.evaluate(pixelDiffInPage, { design: design.toString('base64'), impl: impl.toString('base64'), tolerance: opts.tolerance ?? 10, maxHeight: opts.maxHeight ?? 16000 });
    return { ...r, diff: Buffer.from(r.diff, 'base64') };
  } finally {
    await page.close().catch(() => undefined);
  }
}

/** Full-page screenshot at the viewport width, animations disabled. */
export async function fullPageShot(page, width, maxHeight = 16000) {
  const h = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0)).catch(() => 0);
  const vh = page.viewportSize()?.height ?? 900;
  // fullPage so content below the fold is captured; clip caps the height of endless pages.
  // scale css: one image pixel per CSS pixel, also for a page captured at a device scale of 2 or 3.
  return page.screenshot({ type: 'png', scale: 'css', animations: 'disabled', fullPage: true, clip: { x: 0, y: 0, width, height: Math.min(Math.max(h, vh), maxHeight) } });
}
