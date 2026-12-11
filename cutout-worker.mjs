/* Maltmates cut-out worker: keeps the model off the page so scrolling the shelf stays smooth. */
import { cutout } from './cutout-run.mjs';

self.onmessage = async (e) => {
  const { id, job } = e.data;
  try {
    const out = await cutout(job);
    self.postMessage({ id, out }, [out.rgba.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
  }
};
self.postMessage({ ready: true });
