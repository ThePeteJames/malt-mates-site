/* Maltmates cut-out: the model (MediaPipe's interactive segmenter with magic_touch) plus the clean-up.
   Runs in the worker, or on the page if the worker can't start. Everything stays on the phone. */
import { InteractiveSegmenterLegacy } from './mediapipe/vision_bundle.mjs';
import { finish, component } from './cutout-core.mjs';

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
           area: r.area / (r.mw * r.mh), widest: r.maxRow / r.mw };
}

// rgba: Uint8ClampedArray (w x h). kp: {x, y} 0..1 on the bottle. alpha: optional kept transparency.
export async function cutout({ rgba, w, h, kp, alpha, maxH }) {
  const seg = await segmenter();
  const img = new ImageData(new Uint8ClampedArray(rgba), w, h);
  const m = segmentAt(seg, img, kp);
  if (!m) throw new Error('the model gave no outline');
  // The model often leaves out a dark neck and cap. Ask again just above the shoulders and add what it
  // finds there if it is a narrow piece standing on top of the bottle.
  try {
    const r = region(m, kp);
    if (r.area && r.top > r.mh * 0.03) {
      let sx = 0, n = 0;
      for (let y = r.top; y < Math.min(r.mh, r.top + 3); y++) for (let x = 0; x < r.mw; x++) if (r.body[y * r.mw + x]) { sx += x; n++; }
      const kp2 = { x: sx / n / r.mw, y: Math.max(0, r.top - r.mh * 0.02) / r.mh };
      const m2 = segmentAt(seg, img, kp2);
      if (m2 && m2.mw === r.mw && m2.mh === r.mh) {
        const r2 = region(m2, kp2);
        let touch = false;
        for (let y = Math.max(0, r.top - 3); y <= Math.min(r.mh - 1, r.top + 3) && !touch; y++)
          for (let x = 0; x < r.mw; x++) if (r2.body[y * r.mw + x] && (r.body[y * r.mw + x] || (y + 1 < r.mh && r.body[(y + 1) * r.mw + x]))) { touch = true; break; }
        if (touch && r2.top < r.top && r2.area < r.area * 0.45 && r2.maxRow < r.maxRow * 0.8 && r2.top > 0)
          for (let i = 0; i < m.mask.length; i++) if (r2.body[i]) m.mask[i] = Math.max(m.mask[i], m2.mask[i]);
      }
    }
  } catch {}
  return finish({ rgba, w, h, mask: m.mask, mw: m.mw, mh: m.mh, kp, alpha, maxH: maxH || 900 });
}
