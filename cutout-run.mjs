/* Maltmates cut-out: the model (MediaPipe's interactive segmenter with magic_touch) plus the clean-up.
   Runs in the worker, or on the page if the worker can't start. Everything stays on the phone. */
import { InteractiveSegmenterLegacy } from './mediapipe/vision_bundle.mjs';
import { finish } from './cutout-core.mjs';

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

// rgba: Uint8ClampedArray (w x h). kp: {x, y} 0..1 on the bottle. alpha: optional kept transparency.
export async function cutout({ rgba, w, h, kp, alpha, maxH }) {
  const seg = await segmenter();
  const img = new ImageData(new Uint8ClampedArray(rgba), w, h);
  let mask = null, mw = 0, mh = 0;
  seg.segment(img, { keypoint: { x: kp.x, y: kp.y } }, (res) => {
    const m = res.confidenceMasks && res.confidenceMasks[0];
    if (!m) return;
    mw = m.width; mh = m.height;
    mask = new Float32Array(m.getAsFloat32Array());
  });
  if (!mask) throw new Error('the model gave no outline');
  return finish({ rgba, w, h, mask, mw, mh, kp, alpha, maxH: maxH || 900 });
}
