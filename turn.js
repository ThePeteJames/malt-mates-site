/* Maltmates: turn a bottle with your thumb.
   A bottle is round: every row of the cut-out is a circle seen side on. Each photo of the bottle (straight on,
   and from the left and right when the scan took them) is wrapped round its own outline (a lathe). Turning
   by an angle moves each point of a photo round that circle; between two photos, the two are blended, each
   weighted by how near its own angle is and how squarely it saw that point. So the label's edges come from
   the photo that really saw them, not from stretching the front one.
   The outline drawn is always the straight-on photo's, with its edges measured to a fraction of a pixel and
   smoothed, so turning doesn't make steps.
   MMTurn.prepare(imageData, angle) -> view; MMTurn.render(views, phi, out); MMTurn.attach(canvas, opts).
   Works in the page and in node (tests). */
(function (root) {
  const LUT = 2048;
  const asinT = new Float32Array(LUT + 1);
  for (let i = 0; i <= LUT; i++) asinT[i] = Math.asin(i / LUT * 2 - 1);

  // One photo: the outline row by row (left and right edges, sub-pixel, smoothed), and the glass's rim colour.
  function prepare(img, angle = 0) {
    const { width: w, height: h, data } = img;
    const L = new Float32Array(h).fill(-1), R = new Float32Array(h).fill(-1);
    const A = (x, y) => data[(y * w + x) * 4 + 3];
    for (let y = 0; y < h; y++) {
      let l = -1, r = -1;
      for (let x = 0; x < w; x++) if (A(x, y) >= 128) { l = x; break; }
      if (l < 0) continue;
      for (let x = w - 1; x >= l; x--) if (A(x, y) >= 128) { r = x; break; }
      // where the edge crosses half, between pixels
      const a0 = l > 0 ? A(l - 1, y) : 0, a1 = A(l, y);
      L[y] = l - 0.5 + (128 - a0) / Math.max(1, a1 - a0);
      const b0 = r < w - 1 ? A(r + 1, y) : 0, b1 = A(r, y);
      R[y] = r + 0.5 - (128 - b0) / Math.max(1, b1 - b0);
    }
    let top = -1, bot = -1;
    for (let y = 0; y < h; y++) if (L[y] >= 0) { if (top < 0) top = y; bot = y; }
    // smooth the edges over a few rows (a little noise in the edge makes stripes once the picture is turned)
    const k = Math.max(2, Math.round(h * 0.006));
    const sm = (src) => {
      const o = new Float32Array(h).fill(-1);
      for (let y = 0; y < h; y++) {
        if (src[y] < 0) continue;
        let s = 0, n = 0;
        for (let j = y - k; j <= y + k; j++) if (j >= 0 && j < h && src[j] >= 0) { const wt = 1 + k - Math.abs(j - y); s += src[j] * wt; n += wt; }
        o[y] = s / n;
      }
      return o;
    };
    const Ls = sm(L), Rs = sm(R);
    const c = new Float32Array(h), r = new Float32Array(h);
    for (let y = 0; y < h; y++) if (Ls[y] >= 0 && Rs[y] > Ls[y]) { c[y] = (Ls[y] + Rs[y]) / 2; r[y] = Math.max(0.5, (Rs[y] - Ls[y]) / 2); }
    // the rim colour of each row (what's past the photo's edge is drawn in it), averaged over many rows
    const er = new Float32Array(h), eg = new Float32Array(h), eb = new Float32Array(h), en = new Float32Array(h);
    for (let y = 0; y < h; y++) if (r[y] > 0) {
      const span = Math.max(1, Math.round(r[y] * 0.3));
      for (const x0 of [Math.ceil(Ls[y]), Math.floor(Rs[y]) - span]) for (let x = Math.max(0, x0); x < Math.min(w, x0 + span); x++) {
        const p = (y * w + x) * 4; if (data[p + 3] < 200) continue;
        er[y] += data[p]; eg[y] += data[p + 1]; eb[y] += data[p + 2]; en[y]++;
      }
    }
    const edge = new Float32Array(h * 3), K = Math.max(4, Math.round(h * 0.03));
    for (let y = 0; y < h; y++) {
      let s0 = 0, s1 = 0, s2 = 0, n = 0;
      for (let j = Math.max(0, y - K); j <= Math.min(h - 1, y + K); j++) { s0 += er[j]; s1 += eg[j]; s2 += eb[j]; n += en[j]; }
      if (n) { edge[y * 3] = s0 / n * 0.8; edge[y * 3 + 1] = s1 / n * 0.8; edge[y * 3 + 2] = s2 / n * 0.8; }
    }
    return { w, h, data, c, r, top, bot, edge, angle };
  }

  /* Draw the bottle turned by phi (radians; positive: as if you'd stepped to the left of it) into out, the
     size of the first (straight-on) view. views: [front, ...sides], each with .angle (its own phi). */
  function render(views, phi, out, opts = {}) {
    const F = views[0], { w, h } = F, o = out.data;
    const light = opts.light ?? -0.42, shine = opts.shine ?? 0.8;
    const n = views.length;
    // how far apart the photos are: a photo counts fully at its own angle, and not at all one gap away
    const angs = views.map((v) => v.angle);
    const gap = n > 1 ? Math.max(0.2, Math.min(...angs.filter((a) => a !== 0).map(Math.abs))) : Infinity;
    const wAng = angs.map((a) => (n === 1 ? 1 : Math.max(0, 1 - Math.abs(phi - a) / gap)));
    const fh = F.bot - F.top || 1;
    const rowOf = views.map((v) => (y) => Math.round(v.top + (y - F.top) * (v.bot - v.top) / fh));
    const sheenOn = Math.min(1, Math.abs(phi) * 6);
    o.fill(0);
    for (let y = 0; y < h; y++) {
      const r0 = F.r[y]; if (!(r0 > 0)) continue;
      const c0 = F.c[y], x0 = Math.max(0, Math.floor(c0 - r0 - 1)), x1 = Math.min(w - 1, Math.ceil(c0 + r0 + 1));
      const ey = y * 3, ER = F.edge[ey], EG = F.edge[ey + 1], EB = F.edge[ey + 2];
      // each photo's row for this row
      const vy = new Array(n);
      for (let i = 0; i < n; i++) { const v = views[i], yy = rowOf[i](y); vy[i] = yy >= 0 && yy < v.h && v.r[yy] > 0 ? yy : -1; }
      for (let x = x0; x <= x1; x++) {
        const oi = (y * w + x) * 4, A = F.data[oi + 3];
        if (!A) continue;
        let u = (x + 0.5 - c0) / r0; if (u < -0.999) u = -0.999; else if (u > 0.999) u = 0.999;
        const beta = asinT[((u + 1) / 2 * LUT) | 0];
        let sR = 0, sG = 0, sB = 0, sW = 0, cover = 0;
        for (let i = 0; i < n; i++) {
          if (!wAng[i] || vy[i] < 0) continue;
          const v = views[i], yy = vy[i];
          const a = beta - (phi - v.angle);              // where this point is in that photo
          if (a <= -1.48 || a >= 1.48) continue;
          const ca = Math.cos(a), wt = wAng[i] * ca * ca * ca;
          if (ca > cover) cover = ca;
          const sx = v.c[yy] + v.r[yy] * Math.sin(a) - 0.5;
          const ix = Math.max(0, Math.min(v.w - 2, sx | 0)), fx = Math.min(1, Math.max(0, sx - ix));
          const p = (yy * v.w + ix) * 4, d = v.data;
          const al = (d[p + 3] + (d[p + 7] - d[p + 3]) * fx) / 255;
          if (al < 0.05) continue;
          const ww = wt * al;
          sR += (d[p] + (d[p + 4] - d[p]) * fx) * ww; sG += (d[p + 1] + (d[p + 5] - d[p + 1]) * fx) * ww; sB += (d[p + 2] + (d[p + 6] - d[p + 2]) * fx) * ww; sW += ww;
        }
        let R, G, B;
        if (sW > 1e-4) { R = sR / sW; G = sG / sW; B = sB / sW; } else { R = ER; G = EG; B = EB; }
        // past what any photo saw squarely (about 70 degrees round), fade into the glass's rim colour
        const back = cover >= 0.34 ? 0 : sW > 1e-4 ? (0.34 - cover) / 0.34 : 1;
        if (back > 0) { R += (ER - R) * back; G += (EG - G) * back; B += (EB - B) * back; }
        // a light fixed on the screen: a soft sheen that stays put while the bottle turns under it
        const d2 = (beta - light) / 0.1, sh = shine * 60 * Math.exp(-d2 * d2) * sheenOn;
        const shade = 1 - 0.16 * Math.pow(Math.abs(beta) / 1.5708, 3);
        o[oi] = R * shade + sh; o[oi + 1] = G * shade + sh; o[oi + 2] = B * shade + sh; o[oi + 3] = A;
      }
    }
    return out;
  }

  // A view on a canvas: drag sideways to turn, and it stays where you leave it.
  // opts: maxH (drawing size), limit (radians each way, or from the photos), onAngle(phi) after each drawing.
  function attach(canvas, opts = {}) {
    const ctx = canvas.getContext('2d');
    let views = null, out = null, phi = 0, target = 0, raf = 0, drag = null, wig = 0, LIM = opts.limit ?? 0.45;
    const fromImage = (image, H, angle) => {
      const iw = image.naturalWidth || image.width, ih = image.naturalHeight || image.height;
      const sc = Math.min(1, H / ih);
      const w = Math.max(1, Math.round(iw * sc)), h = Math.max(1, Math.round(ih * sc));
      const src = document.createElement('canvas'); src.width = w; src.height = h;
      const sx = src.getContext('2d', { willReadFrequently: true });
      sx.drawImage(image, 0, 0, w, h);
      return prepare(sx.getImageData(0, 0, w, h), angle);
    };
    // image: the straight-on cut-out. sides: [{ image, angle }] from the scan, if it took them.
    function load(image, sides = []) {
      const iw = image.naturalWidth || image.width, ih = image.naturalHeight || image.height;
      if (!iw || !ih) return false;
      const H = opts.maxH || 900;
      const front = fromImage(image, H, 0);
      views = [front];
      for (const s of sides) { try { const v = fromImage(s.image, H * 1.1, s.angle); if (v.top >= 0) { refine(front, v); views.push(v); } } catch {} }
      const far = Math.max(0, ...views.map((v) => Math.abs(v.angle)));
      LIM = opts.limit ?? (far ? far + 0.12 : 0.45);
      canvas.width = front.w; canvas.height = front.h; out = ctx.createImageData(front.w, front.h);
      phi = target = 0; draw();
      return true;
    }
    function draw() { if (!views) return; render(views, phi, out); ctx.putImageData(out, 0, 0); opts.onAngle?.(phi); }
    function tick() {
      raf = 0;
      const d = target - phi;
      if (Math.abs(d) < 0.003) { phi = target; draw(); return; }
      phi += d * (drag ? 0.45 : 0.22); draw(); raf = requestAnimationFrame(tick);
    }
    function turnTo(v) { target = Math.max(-LIM, Math.min(LIM, v)); if (views && !raf) raf = requestAnimationFrame(tick); }
    // a small turn each way, so it's plain the bottle can be turned
    function wiggle() {
      clearTimeout(wig);
      const a = Math.min(0.3, LIM * 0.7), seq = [a, -a * 0.8, 0]; let i = 0;
      const step = () => { if (i >= seq.length || drag) return; turnTo(seq[i++]); wig = setTimeout(step, 460); };
      wig = setTimeout(step, 300);
    }
    return {
      load, wiggle, turnTo,
      get angle() { return phi; },
      get ready() { return !!views; },
      get sides() { return views ? views.length - 1 : 0; },
      // which photo is nearest the angle shown (0: straight on), so zooming in can show that photo sharp
      nearest() { if (!views) return 0; let b = 0; views.forEach((v, i) => { if (Math.abs(v.angle - phi) < Math.abs(views[b].angle - phi)) b = i; }); return b; },
      angleOf(i) { return views && views[i] ? views[i].angle : 0; },
      // a sideways drag: start / move / end. move returns true once it is a turn (not a tap or an up-down move).
      start(x, y) { clearTimeout(wig); drag = { x, y, phi: target, on: false }; },
      move(x, y) {
        if (!drag || !views) return false;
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

  // A small grey strip across the bottle at a height (share of its height), the bottle's width across.
  function stripOf(v, rel, gw = 48, gh = 32) {
    const g = new Float32Array(gw * gh), H = v.bot - v.top, half = H * 0.07;
    for (let j = 0; j < gh; j++) {
      const y = Math.round(v.top + rel * H - half + (j + 0.5) / gh * 2 * half);
      if (y < 0 || y >= v.h || !(v.r[y] > 0)) return null;
      for (let i = 0; i < gw; i++) {
        const x = Math.max(0, Math.min(v.w - 1, Math.round(v.c[y] + ((i + 0.5) / gw * 2 - 1) * v.r[y])));
        const p = (y * v.w + x) * 4; g[j * gw + i] = v.data[p] * 0.3 + v.data[p + 1] * 0.59 + v.data[p + 2] * 0.11;
      }
    }
    return { g, gw, gh };
  }
  // The scan's guess at how far round a side photo was taken, checked against the label itself.
  function refine(front, v) {
    // the band with the most going on (usually the label) says it best
    let best = null, bestSd = 12;
    for (const rel of [0.4, 0.5, 0.6, 0.7, 0.8]) {
      const a = stripOf(front, rel), b = stripOf(v, rel); if (!a || !b) continue;
      let m = 0, q = 0; for (const x of a.g) { m += x; q += x * x; } m /= a.g.length;
      const sd = Math.sqrt(Math.max(0, q / a.g.length - m * m));
      if (sd > bestSd) { bestSd = sd; best = estimate(a, b, 0.9, 0.02); }
    }
    if (best && best.score > 0.5 && Math.abs(best.phi) > 0.12 && (!v.angle || Math.sign(best.phi) === Math.sign(v.angle))) v.angle = best.phi;
    return v.angle;
  }

  // Scanning: how far round from the straight-on photo is the camera now? Compares a small grey strip of the
  // label in the view with the straight-on strip turned by each angle, and keeps the best match.
  // ref, cur: { g: Float32Array (gw x gh grey, the bottle's width across), gw, gh }. Returns { phi, score }.
  function estimate(ref, cur, maxA = 0.8, step = 0.035) {
    const { gw, gh } = ref; let best = { phi: 0, score: -2 };
    for (let phi = -maxA; phi <= maxA + 1e-6; phi += step) {
      let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0, n = 0;
      for (let i = 0; i < gw; i++) {
        const u = (i + 0.5) / gw * 2 - 1, beta = Math.asin(u);
        if (Math.abs(beta) > 1.1) continue;            // the edges are too squashed to compare
        const a = beta - phi; if (Math.abs(a) > 1.2) continue;
        const sx = (Math.sin(a) + 1) / 2 * gw - 0.5, ix = Math.max(0, Math.min(gw - 2, sx | 0)), fx = Math.min(1, Math.max(0, sx - ix));
        for (let j = 0; j < gh; j++) {
          const p = ref.g[j * gw + ix] * (1 - fx) + ref.g[j * gw + ix + 1] * fx, q = cur.g[j * gw + i];
          sa += p; sb += q; saa += p * p; sbb += q * q; sab += p * q; n++;
        }
      }
      if (n < gh * 6) continue;
      const cov = sab / n - (sa / n) * (sb / n), va = saa / n - (sa / n) ** 2, vb = sbb / n - (sb / n) ** 2;
      const s = cov / Math.sqrt(Math.max(1e-6, va * vb));
      if (s > best.score) best = { phi, score: s };
    }
    return best;
  }

  root.MMTurn = { prepare, render, attach, estimate, refine };
})(typeof window !== 'undefined' ? window : globalThis);
