/* Maltmates: turn a bottle with your thumb.
   A bottle is round: every row of the cut-out is a circle seen side on. So the straightened cut-out is
   wrapped round its own outline (a lathe), and turning it by an angle moves each point of the picture
   round that circle. The outline stays the bottle's own; the label and glass slide round as they would.
   Only the front half was photographed, so the turn is kept to a nudge (about 40 degrees each way), and
   what comes round from the back fades into the glass's own edge colour.
   Works in the page (and in node for tests): MMTurn.prepare(imageData) -> model; MMTurn.render(model, phi, out). */
(function (root) {
  const LUT = 2048;
  const asinT = new Float32Array(LUT + 1);
  for (let i = 0; i <= LUT; i++) asinT[i] = Math.asin(i / LUT * 2 - 1);

  // The outline, row by row: centre and radius, smoothed so the edges don't wobble.
  function prepare(img) {
    const { width: w, height: h, data } = img;
    const c = new Float32Array(h), r = new Float32Array(h);
    const rawL = new Float32Array(h).fill(-1), rawR = new Float32Array(h).fill(-1);
    for (let y = 0; y < h; y++) {
      let l = -1, rr = -1;
      for (let x = 0; x < w; x++) if (data[(y * w + x) * 4 + 3] > 110) { if (l < 0) l = x; rr = x; }
      rawL[y] = l; rawR[y] = rr;
    }
    // smooth over a few rows (only rows that have the bottle)
    const k = Math.max(1, Math.round(h * 0.004));
        for (let y = 0; y < h; y++) {
      if (rawL[y] < 0) { r[y] = 0; continue; }
      let sl = 0, sr = 0, n = 0;
      for (let j = y - k; j <= y + k; j++) if (j >= 0 && j < h && rawL[j] >= 0) { sl += rawL[j]; sr += rawR[j]; n++; }
      const L = sl / n, R = sr / n;
      c[y] = (L + R + 1) / 2; r[y] = Math.max(0.5, (R - L + 1) / 2);
    }
    // centres smoothed over a longer stretch, so a highlight or a missed edge doesn't bend the bottle
    const K = Math.max(2, Math.round(h * 0.03)), cs = new Float32Array(h);
    for (let y = 0; y < h; y++) if (r[y] > 0) {
      let s = 0, n = 0;
      for (let j = y - K; j <= y + K; j++) if (j >= 0 && j < h && r[j] > 0) { s += c[j]; n++; }
      cs[y] = s / n;
    }
    for (let y = 0; y < h; y++) if (r[y] > 0) {
      const half = Math.max(rawR[y] + 1 - cs[y], cs[y] - rawL[y]);
      c[y] = cs[y]; r[y] = Math.max(0.5, Math.min(half, r[y] * 1.25));
    }
    // the glass's edge colour per row (for what comes round from the back)
    const edge = new Uint8ClampedArray(h * 3);
    for (let y = 0; y < h; y++) if (rawL[y] >= 0) {
      let rs = 0, gs = 0, bs = 0, n = 0;
      const span = Math.max(1, Math.round(r[y] * 0.25));
      for (const x0 of [rawL[y], rawR[y] - span]) for (let x = Math.max(0, x0); x < Math.min(w, x0 + span); x++) {
        const p = (y * w + x) * 4; if (data[p + 3] < 110) continue; rs += data[p]; gs += data[p + 1]; bs += data[p + 2]; n++;
      }
      if (n) { edge[y * 3] = rs / n; edge[y * 3 + 1] = gs / n; edge[y * 3 + 2] = bs / n; }
    }
    return { w, h, data, c, r, edge };
  }

  // Draw the bottle turned by phi (radians, positive: the right side comes towards you) into out (ImageData, same size).
  function render(m, phi, out, opts = {}) {
    const { w, h, data, c, r, edge } = m, o = out.data;
    const maxA = 1.45, light = opts.light ?? -0.42, shine = opts.shine ?? 1;
    o.fill(0);
    for (let y = 0; y < h; y++) {
      const ry = r[y]; if (!(ry > 0)) continue;
      const cy = c[y], x0 = Math.max(0, Math.floor(cy - ry)), x1 = Math.min(w - 1, Math.ceil(cy + ry));
      const er = edge[y * 3], eg = edge[y * 3 + 1], eb = edge[y * 3 + 2];
      for (let x = x0; x <= x1; x++) {
        const u = (x + 0.5 - cy) / ry;
        if (u <= -1 || u >= 1) continue;
        const beta = asinT[((u + 1) / 2 * LUT) | 0];        // where on the circle this screen point is
        let a = beta - phi;                                // where that point was in the photo
        let back = 0;
        if (a > maxA) { back = Math.min(1, (a - maxA) / 0.35); a = maxA; }
        else if (a < -maxA) { back = Math.min(1, (-maxA - a) / 0.35); a = -maxA; }
        const sx = cy + ry * Math.sin(a) - 0.5;
        // bilinear from the photo
        const ix = Math.max(0, Math.min(w - 2, sx | 0)), fx = Math.min(1, Math.max(0, sx - ix));
        const p = (y * w + ix) * 4, q = p + 4;
        const A0 = data[p + 3] + (data[q + 3] - data[p + 3]) * fx;
        let R = data[p] + (data[q] - data[p]) * fx, G = data[p + 1] + (data[q + 1] - data[p + 1]) * fx,
            B = data[p + 2] + (data[q + 2] - data[p + 2]) * fx;
        // the outline stays where it is; only the picture on the glass moves round
        const i = (y * w + x) * 4, A = data[i + 3];
        if (!A) continue;
        const miss = Math.max(back, 1 - A0 / 255);
        if (miss > 0) { R += (er - R) * miss; G += (eg - G) * miss; B += (eb - B) * miss; }
        // a light fixed on the screen: a soft sheen that stays put while the bottle turns under it
        const d = (beta - light) / 0.09, sh = shine * 70 * Math.exp(-d * d) * (phi === 0 ? 0 : Math.min(1, Math.abs(phi) * 6));
        const shade = 1 - 0.18 * Math.pow(Math.abs(beta) / 1.5708, 3);
        o[i] = R * shade + sh; o[i + 1] = G * shade + sh; o[i + 2] = B * shade + sh; o[i + 3] = A;
      }
    }
    return out;
  }

  // A view on a canvas: drag sideways to turn, and it stays where you leave it.
  // opts: maxH (drawing size), limit (radians each way), onAngle(phi) after each drawing.
  function attach(canvas, opts = {}) {
    const ctx = canvas.getContext('2d');
    let model = null, out = null, phi = 0, target = 0, raf = 0, drag = null, wig = 0;
    const LIM = opts.limit ?? 0.6;
    function load(image) {
      const iw = image.naturalWidth || image.width, ih = image.naturalHeight || image.height;
      if (!iw || !ih) return false;
      const sc = Math.min(1, (opts.maxH || 900) / ih);
      const w = Math.max(1, Math.round(iw * sc)), h = Math.max(1, Math.round(ih * sc));
      const src = document.createElement('canvas'); src.width = w; src.height = h;
      const sx = src.getContext('2d', { willReadFrequently: true });
      sx.drawImage(image, 0, 0, w, h);
      model = prepare(sx.getImageData(0, 0, w, h));
      canvas.width = w; canvas.height = h; out = ctx.createImageData(w, h);
      phi = target = 0; draw();
      return true;
    }
    function draw() { if (!model) return; render(model, phi, out); ctx.putImageData(out, 0, 0); opts.onAngle?.(phi); }
    function tick() {
      raf = 0;
      const d = target - phi;
      if (Math.abs(d) < 0.003) { phi = target; draw(); return; }
      phi += d * (drag ? 0.45 : 0.22); draw(); raf = requestAnimationFrame(tick);
    }
    function turnTo(v) { target = Math.max(-LIM, Math.min(LIM, v)); if (model && !raf) raf = requestAnimationFrame(tick); }
    // a small turn each way, so it's plain the bottle can be turned
    function wiggle() {
      clearTimeout(wig);
      const seq = [0.3, -0.24, 0]; let i = 0;
      const step = () => { if (i >= seq.length || drag) return; turnTo(seq[i++]); wig = setTimeout(step, 460); };
      wig = setTimeout(step, 300);
    }
    return {
      load, wiggle, turnTo,
      get angle() { return phi; },
      get ready() { return !!model; },
      // a sideways drag: start / move / end. move returns true once it is a turn (not a tap or an up-down move).
      start(x, y) { clearTimeout(wig); drag = { x, y, phi: target, on: false }; },
      move(x, y) {
        if (!drag || !model) return false;
        if (!drag.on) { if (Math.abs(x - drag.x) < 8 || Math.abs(x - drag.x) < Math.abs(y - drag.y) * 1.2) return false; drag.on = true; drag.x = x; }
        const px = canvas.getBoundingClientRect().width || 300;
        turnTo(drag.phi + (x - drag.x) / px * 1.4);
        return true;
      },
      end() { const was = !!(drag && drag.on); drag = null; return was; },
      cancel() { drag = null; },
      reset(now) { clearTimeout(wig); if (now) { cancelAnimationFrame(raf); raf = 0; phi = target = 0; draw(); } else turnTo(0); }
    };
  }

  root.MMTurn = { prepare, render, attach };
})(typeof window !== 'undefined' ? window : globalThis);
