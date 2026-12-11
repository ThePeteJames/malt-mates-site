/* Maltmates: find the neck and cap the first model left out.
   The first model (magic_touch) finds the body of the bottle well but often stops at the shoulders: a dark
   neck, a pale cap on a light wall. A second, small whole-object model (U2-Net-p, Apache-2.0, from the
   rembg project) looks at a square round the top of what was found and says what stands out there. From
   the shoulders up, row by row, we keep the piece of that which stands on the bottle's middle line and is
   narrower than the body; anything off to the side (a reflection, a thing behind the bottle) is dropped.
   Runs in the cut-out worker, on the phone. */
import { component } from './cutout-core.mjs';

const here = (p) => new URL(p, import.meta.url).href;
const N = 320;
let sessP = null, ort = null;

export function u2Session() {
  if (!sessP) sessP = (async () => {
    ort = await import('./ort/ort.wasm.min.mjs');
    ort.env.wasm.numThreads = 1;          // no cross-origin isolation on GitHub Pages
    ort.env.wasm.wasmPaths = here('./ort/');
    const buf = await (await fetch(here('./ort/u2netp.onnx'))).arrayBuffer();
    return ort.InferenceSession.create(buf, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  })().catch((e) => { sessP = null; throw e; });
  return sessP;
}
// For tests: hand in a ready session and the runtime.
export function useSession(s, rt) { sessP = Promise.resolve(s); ort = rt; }

const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];
// Saliency of a crop (x, y, cw, ch in picture pixels) of rgba (w x h), as N x N values 0..1.
async function saliency(rgba, w, h, x0, y0, cw, ch) {
  const s = await u2Session();
  const inp = new Float32Array(3 * N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const sx = x0 + (i + 0.5) * cw / N - 0.5, sy = y0 + (j + 0.5) * ch / N - 0.5;
    let r = 0, g = 0, b = 0;
    if (sx >= 0 && sy >= 0 && sx <= w - 1 && sy <= h - 1) {
      const ix = Math.min(w - 2, sx | 0), iy = Math.min(h - 2, sy | 0), fx = sx - ix, fy = sy - iy;
      const p = (iy * w + ix) * 4, q = p + w * 4;
      const at = (o) => (rgba[p + o] * (1 - fx) + rgba[p + 4 + o] * fx) * (1 - fy) + (rgba[q + o] * (1 - fx) + rgba[q + 4 + o] * fx) * fy;
      r = at(0); g = at(1); b = at(2);
    }
    const k = j * N + i;
    inp[k] = (r / 255 - MEAN[0]) / STD[0]; inp[N * N + k] = (g / 255 - MEAN[1]) / STD[1]; inp[2 * N * N + k] = (b / 255 - MEAN[2]) / STD[2];
  }
  const out = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', inp, [1, 3, N, N]) });
  const o = out[s.outputNames[0]].data;
  let mn = Infinity, mx = -Infinity;
  for (let i = 0; i < N * N; i++) { if (o[i] < mn) mn = o[i]; if (o[i] > mx) mx = o[i]; }
  const sal = new Float32Array(N * N), d = mx - mn || 1;
  for (let i = 0; i < N * N; i++) sal[i] = (o[i] - mn) / d;
  return sal;
}

// Rows of the body: left, right per row of a 0/1 mask.
function rows(bin, mw, mh) {
  const L = new Int32Array(mh).fill(-1), R = new Int32Array(mh).fill(-1);
  for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) if (bin[y * mw + x]) { if (L[y] < 0) L[y] = x; R[y] = x; }
  return { L, R };
}
const median = (a) => { const s = [...a].sort((p, q) => p - q); return s.length ? s[s.length >> 1] : 0; };

/* mask: Float32Array mw x mh (confidence 0..1), changed in place. rgba: the picture w x h.
   Returns what it did, for the scanner's details and for tests. */
export async function crown({ rgba, w, h, mask, mw, mh, kp }) {
  const bin = new Uint8Array(mw * mh);
  for (let i = 0; i < bin.length; i++) bin[i] = mask[i] > 0.5 ? 1 : 0;
  const body = component(bin, mw, mh, Math.round(kp.x * (mw - 1)), Math.round(kp.y * (mh - 1)));
  const { L, R } = rows(body, mw, mh);
  let top = -1, bot = -1;
  for (let y = 0; y < mh; y++) if (L[y] >= 0) { if (top < 0) top = y; bot = y; }
  if (top < 0) return { done: false, why: 'no body' };
  const bh = bot - top + 1;
  // the body's width and middle line, from its middle (below the shoulders, above the base)
  const ws = [], cs = [];
  for (let y = Math.round(top + bh * 0.35); y <= Math.round(top + bh * 0.85); y++) if (L[y] >= 0) { ws.push(R[y] - L[y] + 1); cs.push((L[y] + R[y] + 1) / 2); }
  const bodyW = median(ws), axis = median(cs);
  if (!bodyW) return { done: false, why: 'no width' };
  // the shoulders: going up from the middle, where the body first gets clearly narrower
  let shoulder = top;
  for (let y = Math.round(top + bh * 0.35); y >= top; y--) if (L[y] >= 0 && R[y] - L[y] + 1 < bodyW * 0.85) { shoulder = y; break; }

  // the top of what was found, on the middle line (a piece off to the side doesn't count)
  let axTop = -1;
  for (let y = top; y <= bot && axTop < 0; y++) for (let x = Math.round(axis - bodyW * 0.12); x <= Math.round(axis + bodyW * 0.12); x++) if (body[y * mw + x]) { axTop = y; break; }
  if (axTop > top) top = axTop;
  if (shoulder < top) shoulder = top;
  // a square round the top of what was found, in picture pixels (the mask may be smaller than the picture)
  const fx = w / mw, fy = h / mh, bwP = bodyW * fx;
  const side = bwP * 2.4, cxP = axis * fx, topP = top * fy;
  const x0 = cxP - side / 2, y0 = topP - side * 0.72, ch = side;
  const sal = await saliency(rgba, w, h, x0, y0, side, ch);
  if (globalThis.__u2debug) globalThis.__u2debug({ sal, x0, y0, side });

  // up from a little below the top of what was found: keep the run of salient pixels on the middle line
  const toCrop = (yP) => (yP - y0) / ch * N, fromCrop = (j) => y0 + (j + 0.5) * ch / N;
  const px = N / side;                                      // crop pixels per picture pixel
  const axisC = (cxP - x0) * px, bodyWC = bwP * px;
  let j = Math.min(N - 1, Math.round(toCrop(Math.max(topP, shoulder * fy))) + 2);
  let centre = axisC, prevW = bodyWC, gap = 0, lastJ = -1;
  const runs = [];
  const maxGap = Math.max(2, Math.round(bodyWC * 0.05));
  for (; j >= 0; j--) {
    // runs above 0.5 in this row
    let best = null;
    for (let i = 0; i < N; i++) {
      if (sal[j * N + i] <= 0.5) continue;
      let k = i; while (k + 1 < N && sal[j * N + k + 1] > 0.5) k++;
      const c = (i + k + 1) / 2, wd = k - i + 1;
      if (i <= centre + bodyWC * 0.08 && k >= centre - bodyWC * 0.08) { if (!best || Math.abs(c - centre) < Math.abs(best.c - centre)) best = { l: i, r: k, c, wd }; }
      i = k;
    }
    const ok = best && best.l > 0 && best.r < N - 1 && best.wd <= bodyWC * 1.02 && best.wd <= prevW * 1.6 + 3 && Math.abs(best.c - axisC) < bodyWC * 0.25;
    if (ok) { runs.push({ j, l: best.l, r: best.r }); centre = centre * 0.7 + best.c * 0.3; prevW = best.wd; gap = 0; lastJ = j; }
    else if (!runs.length && j > toCrop(topP)) continue;   // still below the top of what was found: keep looking
    else if (++gap > maxGap) break;
  }
  if (lastJ < 0) return { done: false, why: 'nothing on top', bodyW, axis };
  const newTopP = fromCrop(lastJ), gained = (topP - newTopP) / bwP;
  // what the second model found, written into the mask at its own resolution
  const byRow = new Map(runs.map((r) => [r.j, r]));
  let added = 0, tidied = 0;
  for (let y = Math.max(0, Math.floor(newTopP / fy)); y < mh && y * fy < topP + bwP * 0.04; y++) {
    const jj = Math.round(toCrop((y + 0.5) * fy) - 0.5);
    const run = byRow.get(jj) || byRow.get(jj - 1) || byRow.get(jj + 1);
    if (!run) continue;
    const lP = x0 + run.l / px, rP = x0 + (run.r + 1) / px;
    const l = Math.max(0, Math.floor(lP / fx)), r = Math.min(mw - 1, Math.ceil(rP / fx) - 1);
    for (let x = l; x <= r; x++) {
      const i = jj * N + Math.min(N - 1, Math.max(0, Math.round(((x + 0.5) * fx - x0) * px - 0.5)));
      const v = Math.min(1, Math.max(0, (sal[i] - 0.3) / 0.4));
      if (v > mask[y * mw + x]) { mask[y * mw + x] = v; added++; }
    }
  }
  // above the shoulders keep only what stands on the middle line: the first model's run there, or the
  // second's; a piece off to the side (a reflection, something behind) goes
  for (let y = 0; y < Math.min(mh, shoulder); y++) {
    let l = -1, r = -1;
    const jj = Math.round(toCrop((y + 0.5) * fy) - 0.5), run = byRow.get(jj) || byRow.get(jj - 1) || byRow.get(jj + 1);
    let ul = -1, ur = -1;
    if (run) { ul = Math.floor((x0 + run.l / px) / fx) - 2; ur = Math.ceil((x0 + (run.r + 1) / px) / fx) + 1; }
    // the first model's run through the middle line, if it's bottle-shaped
    let ml = -1, mr = -1;
    const ax = Math.round(axis);
    if (mask[y * mw + ax] > 0.5) {
      let a = ax, b = ax; while (a > 0 && mask[y * mw + a - 1] > 0.5) a--; while (b < mw - 1 && mask[y * mw + b + 1] > 0.5) b++;
      if (b - a + 1 <= bodyW) { ml = a - 1; mr = b + 1; }
    }
    // where both have it, the first model's edge is the sharper one, unless it runs off much wider
    // than the second sees (something touching the neck)
    if (ml >= 0 && (ul < 0 || mr - ml <= (ur - ul) * 1.3 + 4)) { l = ml; r = mr; }
    else if (ul >= 0) { l = ul; r = ur; }
    for (let x = 0; x < mw; x++) if ((x < l || x > r || l < 0) && mask[y * mw + x] > 0) { if (mask[y * mw + x] > 0.5) tidied++; mask[y * mw + x] = 0; }
  }
  return { done: true, gained, added, tidied, bodyW, axis, top, shoulder, newTop: newTopP / h };
}
