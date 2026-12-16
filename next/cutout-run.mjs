/* Maltmates cut-out: the model (MediaPipe's interactive segmenter with magic_touch) plus the clean-up.
   Runs in the worker, or on the page if the worker can't start. Everything stays on the phone. */
import { InteractiveSegmenterLegacy } from './mediapipe/vision_bundle.mjs';
import { finish, component, lathe } from './cutout-core.mjs';
import { crown } from './cutout-u2.mjs';

const here = (p) => new URL(p, import.meta.url).href;
let segP = null;

function segmenter() {
  if (!segP) segP = (async () => {
    // Load the model's runtime ourselves, so it works the same in a worker and on the page.
    await import('./mediapipe/wasm/vision_wasm_module_internal.js');
    return InteractiveSegmenterLegacy.createFromOptions(
      { wasmLoaderPath: '', wasmBinaryPath: here('./mediapipe/wasm/vision_wasm_module_internal.wasm') },
      { baseOptions: { modelAssetPath: here('./mediapipe/magic_touch.tflite'), delegate: 'CPU' },
        outputConfidenceMasks: true, outputCategoryMask: false });
  })();
  return segP;
}

function segmentAt(seg, img, kp) {
  let mask = null, mw = 0, mh = 0;
  seg.segment(img, { keypoint: { x: kp.x, y: kp.y } }, (res) => {
    const m = res.confidenceMasks && res.confidenceMasks[0];
    if (!m) return;
    mw = m.width; mh = m.height;
    mask = new Float32Array(m.getAsFloat32Array());
  });
  return mask ? { mask, mw, mh } : null;
}
// The region the model picked round a point, and its box.
function region(m, kp) {
  const { mask, mw, mh } = m, bin = new Uint8Array(mw * mh);
  for (let i = 0; i < bin.length; i++) bin[i] = mask[i] > 0.5 ? 1 : 0;
  const body = component(bin, mw, mh, Math.round(kp.x * mw), Math.round(kp.y * mh));
  let top = mh, bot = -1, left = mw, right = -1, area = 0, maxRow = 0;
  for (let y = 0; y < mh; y++) {
    let l = -1, r = -1;
    for (let x = 0; x < mw; x++) if (body[y * mw + x]) { area++; if (l < 0) l = x; r = x; }
    if (l >= 0) { if (y < top) top = y; bot = y; if (l < left) left = l; if (r > right) right = r; maxRow = Math.max(maxRow, r - l + 1); }
  }
  return { body, top, bot, left, right, area, maxRow, mw, mh };
}

// Quick look during a scan: where is the bottle under the crosshair? (a small picture, a few times a second)
export async function detect({ rgba, w, h, kp }) {
  const seg = await segmenter();
  const m = segmentAt(seg, new ImageData(new Uint8ClampedArray(rgba), w, h), kp);
  if (!m) return { found: false };
  const r = region(m, kp);
  const seedIn = r.body[Math.round(kp.y * (r.mh - 1)) * r.mw + Math.round(kp.x * (r.mw - 1))] === 1;
  if (!r.area || !seedIn) return { found: false };
  return { found: true, box: { top: r.top / r.mh, bot: (r.bot + 1) / r.mh, left: r.left / r.mw, right: (r.right + 1) / r.mw },
           area: r.area / (r.mw * r.mh), widest: r.maxRow / r.mw, rows: outlineRows(r) };
}
// The outline, row by row: [y, left, right] as shares of the picture (for the live dot net).
function outlineRows(r) {
  const out = [], step = Math.max(1, Math.round(r.mh / 96));
  for (let y = r.top; y <= r.bot; y += step) {
    let l = -1, rr = -1;
    for (let x = 0; x < r.mw; x++) if (r.body[y * r.mw + x]) { if (l < 0) l = x; rr = x; }
    if (l >= 0) out.push([(y + 0.5) / r.mh, l / r.mw, (rr + 1) / r.mw]);
  }
  return out;
}

// True when the top of the outline is shoulders, not a neck: most of its top rows are wide.
export function noNeck(m, kp) {
  const r = region(m, kp);
  if (!r.area) return false;
  const n = Math.max(3, Math.round((r.bot - r.top) * 0.08));
  let wide = 0, rows = 0;
  for (let y = r.top; y < r.top + n; y++) {
    let l = -1, rr = -1;
    for (let x = 0; x < r.mw; x++) if (r.body[y * r.mw + x]) { if (l < 0) l = x; rr = x; }
    if (l < 0) continue; rows++; if (rr - l + 1 >= r.maxRow * 0.45) wide++;
  }
  return rows > 0 && wide / rows > 0.5;
}
export function climbNeck(seg, img, m, kp) {
  const r = region(m, kp);
  if (!r.area) return;
  const { mw, mh } = r, bh = r.bot - r.top, bodyW = r.maxRow;
  const cur = r.body.slice();
  let top = r.top, reach = r.top, misses = 0, calls = 0;
  const topMid = (t) => { let sx = 0, n = 0; for (let y = t; y < Math.min(mh, t + 3); y++) for (let x = 0; x < mw; x++) if (cur[y * mw + x]) { sx += x; n++; } return n ? sx / n : (r.left + r.right) / 2; };
  let cx = topMid(top), width = bodyW;
  while (calls < 5 && reach > mh * 0.02 && r.top - reach < bh * 0.9) {
    const sy = Math.max(1, reach - Math.max(2, mh * (misses ? 0.045 : 0.012)));
    const kp2 = { x: cx / mw, y: sy / mh };
    const m2 = segmentAt(seg, img, kp2); calls++;
    let ok = false;
    if (m2 && m2.mw === mw && m2.mh === mh) {
      const r2 = region(m2, kp2), c2 = (r2.left + r2.right) / 2;
      ok = r2.area > 0 && r2.area < r.area * 0.5 && r2.maxRow < bodyW * 0.8 && r2.maxRow <= width * 1.25 &&
           Math.abs(c2 - cx) < bodyW * 0.2 && r2.top < top && r2.top > 0 && r2.left > 0 && r2.right < mw - 1 &&
           r2.bot >= top - mh * 0.08 && r2.bot <= top + mh * 0.02;
      if (ok) {
        for (let i = 0; i < cur.length; i++) if (r2.body[i]) { cur[i] = 1; m.mask[i] = Math.max(m.mask[i], m2.mask[i]); }
        // bridge any small gap between the piece and what was there, at the piece's width
        let gl = mw, gr = -1;
        for (let x = 0; x < mw; x++) if (r2.body[r2.bot * mw + x]) { gl = Math.min(gl, x); gr = Math.max(gr, x); }
        for (let y = r2.bot + 1; y <= top + 1 && y < mh; y++) for (let x = gl; x <= gr; x++) { cur[y * mw + x] = 1; m.mask[y * mw + x] = Math.max(m.mask[y * mw + x], 0.9); }
        top = reach = r2.top; cx = topMid(top); width = r2.maxRow; misses = 0;
      }
    }
    if (!ok && ++misses > 1) break;
    if (!ok) reach = sy;   // look a little higher next time
  }
}

// rgba: Uint8ClampedArray (w x h). kp: {x, y} 0..1 on the bottle. alpha: optional kept transparency.
// crown: false skips the second model (during a scan, where speed matters; the shelf redoes it after).
export async function cutout({ rgba, w, h, kp, alpha, maxH, crown: useCrown = true }) {
  const seg = await segmenter();
  const img = new ImageData(new Uint8ClampedArray(rgba), w, h);
  const m = segmentAt(seg, img, kp);
  if (!m) throw new Error('the model gave no outline');
  // The first model often leaves out a dark neck or a pale cap. The second model (whole-object) finds
  // what stands on top of the shoulders and drops anything off to the side. Without it (no download yet),
  // climb from the shoulders with the first model: ask again just above the top of what's found so far.
  let crowned = null;
  if (useCrown) {
    const keep = new Float32Array(m.mask);
    try { crowned = await crown({ rgba, w, h, mask: m.mask, mw: m.mw, mh: m.mh, kp }); }
    catch (e) { m.mask.set(keep); crowned = { done: false, why: 'load', err: String(e && e.message || e) }; }
  }
  // if what's found still starts at the shoulders (no narrow neck on top), climb up for the neck and cap
  // even when the second model said there was nothing on top: it misses short necks and clear glass
  if (!crowned || (!crowned.done && crowned.why !== 'nothing on top') || noNeck(m, kp)) { try { climbNeck(seg, img, m, kp); } catch {} }
  const out = finish({ rgba, w, h, mask: m.mask, mw: m.mw, mh: m.mh, kp, alpha, maxH: maxH || 900 });
  // a bottle is round: redraw the outline as one smooth shape, the same both sides, upright and level
  try { const L = lathe(out); if (L) Object.assign(out, { rgba: L.rgba, w: L.w, h: L.h, prof: L.prof, raw: L.raw, lv: L.lv }); }
  catch (e) { out.latheErr = String(e && e.message || e); }
  out.crown = crowned ? (crowned.why === 'load' ? 'failed' : 'ran') : 'skipped';
  return out;
}
