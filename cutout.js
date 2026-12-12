/* Maltmates: cuts each bottle cleanly out of its photo, on the phone, one at a time.
   Runs while the shelf is showing, never while the scanner is open.
   window.MMCutout.run(onDone)  onDone(rec) is called after each bottle is re-cut. */
(() => {
  "use strict";
  const VERSION = 7, MAX_TRIES = 3, JOB_MS = 120000;
  let worker = null, workerTried = false, seq = 0, running = false, again = false;
  const waiting = new Map();

  function startWorker() {
    return new Promise((res) => {
      let w;
      try { w = new Worker("cutout-worker.mjs", { type: "module" }); } catch { return res(null); }
      const t = setTimeout(() => { try { w.terminate(); } catch {} res(null); }, 20000);
      w.onmessage = (e) => {
        const d = e.data || {};
        if (d.ready) { clearTimeout(t); res(w); return; }
        const p = waiting.get(d.id);
        if (!p) return;
        waiting.delete(d.id);
        d.error ? p.rej(new Error(d.error)) : p.res(d.out);
      };
      w.onerror = (ev) => {
        ev.preventDefault?.();
        clearTimeout(t);
        for (const p of waiting.values()) p.rej(new Error("the helper stopped"));
        waiting.clear();
        if (worker === w) worker = null;
        res(null);
      };
    });
  }

  async function inWorker(job) {
    if (!workerTried) { workerTried = true; worker = await startWorker(); }
    if (!worker) throw new Error("no helper");
    const id = ++seq;
    return new Promise((res, rej) => {
      const t = setTimeout(() => { waiting.delete(id); rej(new Error("took too long")); }, JOB_MS);
      waiting.set(id, { res: (v) => { clearTimeout(t); res(v); }, rej: (e) => { clearTimeout(t); rej(e); } });
      worker.postMessage({ id, job });
    });
  }

  async function onPage(job) {
    const m = await import("./cutout-run.mjs");
    return m.cutout(job);
  }

  async function decode(blob) {
    if (window.createImageBitmap) {
      try { return await createImageBitmap(blob); } catch {}
    }
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
  }

  // The picture to cut from: the wide photo kept since this version, or else the earlier outline cut.
  async function jobFor(rec) {
    const fromSrc = !!rec.src;
    const img = await decode(fromSrc ? rec.src : rec.cut);
    const w = img.width, h = img.height;
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const g = c.getContext("2d", { willReadFrequently: true });
    let alpha = null;
    if (!fromSrc) {
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, w, h).data;
      alpha = new Uint8ClampedArray(w * h);
      for (let i = 0; i < w * h; i++) alpha[i] = d[i * 4 + 3];
      g.globalCompositeOperation = "destination-over";
      g.fillStyle = "#808080";
      g.fillRect(0, 0, w, h);
      g.globalCompositeOperation = "source-over";
    } else {
      g.drawImage(img, 0, 0);
    }
    img.close?.();
    const rgba = g.getImageData(0, 0, w, h).data;
    const kp = fromSrc && rec.kp ? rec.kp : { x: 0.5, y: 0.57 };
    return { rgba, w, h, kp, alpha };
  }

  function toPng(out) {
    const c = document.createElement("canvas");
    c.width = out.w; c.height = out.h;
    c.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(out.rgba.buffer, out.rgba.byteOffset, out.w * out.h * 4), out.w, out.h), 0, 0);
    return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("couldn't save the picture"))), "image/png"));
  }

  async function runJob(job) {
    try { return await inWorker(job); }
    catch (e1) {
      try { return await onPage(job); } catch (e2) {
        throw new Error(e2.message === e1.message || e1.message === "no helper" ? e2.message : `${e1.message}; ${e2.message}`);
      }
    }
  }
  const frontNeeds = (r) => !r.drawn && (r.cutV || 0) < VERSION && (r.cutTries || 0) < MAX_TRIES && (r.src || r.cut);
  const sideNeeds = (sd) => sd && sd.src && (sd.cutV || 0) < VERSION && (sd.tries || 0) < MAX_TRIES;

  async function cutOne(rec) {
    const patch = {};
    if (frontNeeds(rec)) {
      try {
        const job = await jobFor(rec);
        job.maxH = 2200;
        const out = await runJob(job);
        // if the second model couldn't be fetched (offline), keep this cut but try again another time
        const full = out.crown !== "failed";
        Object.assign(patch, { cut: await toPng(out), ar: out.w / out.h, cutV: full ? VERSION : VERSION - 0.5, cutAngle: out.angle, cutErr: "", prof: out.prof || null, raw: out.raw || null },
          full ? {} : { cutTries: (rec.cutTries || 0) + 1 });
      } catch (e) { Object.assign(patch, { cutErr: String(e && e.message || e), cutTries: (rec.cutTries || 0) + 1 }); }
    }
    // the pictures from each side, cut out the same way
    if ((rec.sides || []).some(sideNeeds)) {
      patch.sides = [];
      for (const sd of rec.sides) {
        if (!sideNeeds(sd)) { patch.sides.push(sd); continue; }
        try {
          const img = await decode(sd.src), w = img.width, h = img.height;
          const c = document.createElement("canvas"); c.width = w; c.height = h;
          const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(img, 0, 0); img.close?.();
          const out = await runJob({ rgba: g.getImageData(0, 0, w, h).data, w, h, kp: sd.kp || { x: 0.5, y: 0.55 }, alpha: null, maxH: 1600 });
          const full = out.crown !== "failed";
          patch.sides.push({ ...sd, cut: await toPng(out), cutV: full ? VERSION : VERSION - 0.5, ...(full ? {} : { tries: (sd.tries || 0) + 1 }) });
        } catch (e) { patch.sides.push({ ...sd, tries: (sd.tries || 0) + 1, err: String(e && e.message || e) }); }
      }
    }
    return patch;
  }

  const needs = (r) => frontNeeds(r) || (r.sides || []).some(sideNeeds);

  async function run(onDone) {
    if (!window.MMStore) return;
    if (running) { again = true; return; }
    running = true;
    try {
      do {
        again = false;
        const list = await MMStore.all().catch(() => []);
        for (const r of list.filter(needs)) {
          if (window.MMScanner?.isOpen) return; // the scanner gets the phone's full attention
          let patch;
          try { patch = await cutOne(r); }
          catch (e) { patch = { cutErr: String(e && e.message || e), cutTries: (r.cutTries || 0) + 1 }; }
          if (!Object.keys(patch).length) continue;
          await MMStore.update(r.id, patch).catch(() => {});
          try { onDone?.(Object.assign(r, patch)); } catch {}
        }
      } while (again);
    } finally { running = false; }
  }

  // Cut out a bottle straight from a picture the scanner just took (used during a scan, so it can
  // check that the whole bottle, cap to base, is in the picture). Resolves to the cut-out and its box.
  async function cutCanvas(canvas, kp, maxH = 1600) {
    const w = canvas.width, h = canvas.height;
    const rgba = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, w, h).data;
    // both models, so the check sees the neck and cap (it runs while the phone moves round the bottle).
    // The saved bottle is still marked so the shelf redoes it bigger after the scan.
    const job = { rgba, w, h, kp, alpha: null, maxH, crown: maxH > 64 };
    let out;
    try { out = await inWorker(job); }
    catch (e1) { out = await onPage(job); }
    return { cut: await toPng(out), ar: out.w / out.h, cutV: VERSION - 0.5, cutAngle: out.angle, box: out.box, prof: out.prof || null, raw: out.raw || null };
  }
  // Where the bottle under the crosshair is in a small picture of the view (used live while scanning).
  async function detect(canvas, kp) {
    const w = canvas.width, h = canvas.height;
    const rgba = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, w, h).data;
    const job = { kind: "detect", rgba, w, h, kp };
    try { return await inWorker(job); }
    catch (e1) { const m = await import("./cutout-run.mjs"); return m.detect(job); }
  }
  // Start the helper and load the model early, so the first check during a scan is quick.
  function warm() {
    const c = document.createElement("canvas"); c.width = 64; c.height = 64;
    const g = c.getContext("2d"); g.fillStyle = "#777"; g.fillRect(0, 0, 64, 64); g.fillStyle = "#c80"; g.fillRect(24, 8, 16, 48);
    return cutCanvas(c, { x: 0.5, y: 0.5 }, 64).catch(() => null);
  }

  window.MMCutout = { run, cutCanvas, detect, warm, get busy() { return running; } };
})();
