// Maltmates deep scan: the label sweep.
// While the person moves round the bottle (or turns it), the middle of each camera frame shows the part of the label
// that faces the phone, seen straight on. Laying those middle strips side by side unrolls the label into one flat picture.
// Pure functions on {width, height, data} images, so they run the same on the phone and in tests.

// Grey copy, shrunk by an integer factor (box average).
export function grey(img, f = 1) {
  const W = Math.floor(img.width / f), H = Math.floor(img.height / f), d = img.data, out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let s = 0;
    for (let j = 0; j < f; j++) { let o = ((y * f + j) * img.width + x * f) * 4; for (let i = 0; i < f; i++, o += 4) s += d[o] * 0.299 + d[o + 1] * 0.587 + d[o + 2] * 0.114; }
    out[y * W + x] = s / (f * f);
  }
  return { w: W, h: H, g: out };
}

// Normalised difference of the middle of b against a moved by (dx, dy): b(x, y) ~ a(x + dx, y + dy).
function cost(a, b, dx, dy, x0, x1, y0, y1, step) {
  let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0, n = 0;
  for (let y = y0; y < y1; y += step) {
    const ya = y + dy; if (ya < 0 || ya >= a.h) continue;
    for (let x = x0; x < x1; x += step) {
      const xa = x + dx; if (xa < 0 || xa >= a.w) continue;
      const va = a.g[ya * a.w + xa], vb = b.g[y * b.w + x];
      sa += va; sb += vb; saa += va * va; sbb += vb * vb; sab += va * vb; n++;
    }
  }
  if (n < 50) return 2;
  const cov = sab / n - (sa / n) * (sb / n), va = saa / n - (sa / n) ** 2, vb = sbb / n - (sb / n) ** 2;
  if (va < 4 || vb < 4) return 2; // flat: nothing to match
  return 1 - cov / Math.sqrt(va * vb); // 0 = same, 2 = opposite
}

// How far the label moved between two grey pictures, looking only at the middle band. Coarse to fine.
export function shiftBetween(a, b, opt = {}) {
  const mx = opt.maxDx ?? Math.round(a.w * 0.25), my = opt.maxDy ?? Math.round(a.h * 0.06);
  const x0 = Math.round(b.w * (0.5 - (opt.band ?? 0.17))), x1 = Math.round(b.w * (0.5 + (opt.band ?? 0.17)));
  const y0 = Math.round(b.h * 0.12), y1 = Math.round(b.h * 0.88);
  const g = opt.guess, pr = g ? (opt.prior ?? 0.06) / mx : 0;   // a small pull towards the expected shift, so a repeated letter can't win
  const pen = (dx) => g ? pr * Math.abs(dx - g.dx) : 0;
  let best = { dx: g?.dx ?? 0, dy: g?.dy ?? 0, c: 9, p: 9 };
  // coarse: every 3rd shift, sampled every 3rd pixel
  for (let dy = -my; dy <= my; dy += 2) for (let dx = -mx; dx <= mx; dx += 3) {
    const c = cost(a, b, dx, dy, x0, x1, y0, y1, 3), p = c + pen(dx);
    if (p < best.p) best = { dx, dy, c, p };
  }
  // fine, round the best coarse answer
  const cx = best.dx, cy = best.dy; best = { dx: cx, dy: cy, c: 9 };
  for (let dy = cy - 2; dy <= cy + 2; dy++) for (let dx = cx - 3; dx <= cx + 3; dx++) {
    const c = cost(a, b, dx, dy, x0, x1, y0, y1, 1);
    if (c < best.c) best = { dx, dy, c };
  }
  // part of a pixel, from the costs either side
  const cl = cost(a, b, best.dx - 1, best.dy, x0, x1, y0, y1, 1), cr = cost(a, b, best.dx + 1, best.dy, x0, x1, y0, y1, 1);
  const den = cl - 2 * best.c + cr;
  const sub = den > 1e-6 ? Math.max(-0.5, Math.min(0.5, (cl - cr) / (2 * den))) : 0;
  const cu = cost(a, b, best.dx, best.dy - 1, x0, x1, y0, y1, 1), cd = cost(a, b, best.dx, best.dy + 1, x0, x1, y0, y1, 1);
  const dn = cu - 2 * best.c + cd;
  const suby = dn > 1e-6 && cu < 2 && cd < 2 ? Math.max(-0.5, Math.min(0.5, (cu - cd) / (2 * dn))) : 0;
  return { dx: best.dx + sub, dy: best.dy + suby, c: best.c };
}

// Flattens the bottle's curve: column v of the result is v pixels of label (arc length) from the middle.
// R is the bottle's radius in frame pixels.
export function unwarp(img, R) {
  const cx = img.width / 2, half = Math.min(cx - 1, R * 0.92), vmax = Math.floor(R * Math.asin(half / R));
  const w = 2 * vmax, h = img.height, out = new Uint8ClampedArray(w * h * 4), d = img.data, W = img.width;
  for (let v = 0; v < w; v++) {
    const x = cx + R * Math.sin((v - vmax + 0.5) / R) - 0.5, x0 = Math.max(0, Math.min(W - 2, Math.floor(x))), f = x - x0;
    for (let y = 0; y < h; y++) {
      const a = (y * W + x0) * 4, o = (y * w + v) * 4;
      out[o] = d[a] * (1 - f) + d[a + 4] * f; out[o + 1] = d[a + 1] * (1 - f) + d[a + 5] * f; out[o + 2] = d[a + 2] * (1 - f) + d[a + 6] * f; out[o + 3] = 255;
    }
  }
  return { width: w, height: h, data: out };
}

// Builds the flat label from frames as they come. Frames are RGBA pictures of the label area, all the same size.
export class Sweep {
  constructor(w, h, opt = {}) {
    this.R = opt.radius || 0; // the bottle's radius in frame pixels, when known: frames are flattened first
    if (this.R) w = 2 * Math.floor(this.R * Math.asin(Math.min(w / 2 - 1, this.R * 0.92) / this.R));
    this.w = w; this.h = h;
    this.f = opt.factor || Math.max(1, Math.round(w / 240)); // motion is measured on a small grey copy
    this.cap = opt.maxWidth || w * 6;
    this.acc = new Float32Array(this.cap * 2 * h * 3); this.wt = new Float32Array(this.cap * 2 * h);
    this.org = this.cap; // label position 0 sits at this column of the store
    this.s = 0; this.vy = 0; this.lo = 0; this.hi = 0; this.prev = null; this.n = 0; this.bad = 0; this.dir = 0;
    this.key = null; this.vel = 0; this.vvel = 0;
    // flattened frames are like a flat label sliding past, so most of the frame can be matched; unflattened, only the middle
    this.band = opt.band || (this.R ? 0.36 : 0.17);
  }
  get width() { return Math.round(this.hi - this.lo); }
  // add one frame; returns {ok, dx, c} (ok false when the frame could not be placed, for example a blur)
  add(img) {
    if (this.R) img = unwarp(img, this.R);
    const gr = grey(img, this.f);
    let res = { ok: true, dx: 0, dy: 0, c: 0 };
    if (this.key) {
      // each frame is placed against a key frame, which only changes every so often, so small errors don't pile up
      const K = this.key, guess = { dx: (this.s + this.vel - K.s) / this.f, dy: (this.vy + this.vvel - K.vy) / this.f };
      const m = shiftBetween(K.gr, gr, { guess, band: this.band });
      const ns = K.s + m.dx * this.f, nvy = K.vy + m.dy * this.f;
      res = { ok: m.c < 0.35, dx: ns - this.s, dy: nvy - this.vy, c: m.c };
      if (!res.ok) { this.bad++; return res; } // keep the key frame; the next frame is compared with it
      // ignore frames that barely moved, so the picture stays sharp
      if (Math.abs(res.dx) < 0.6 * this.f && Math.abs(res.dy) < this.f) return { ...res, still: true };
      this.vel = res.dx; this.vvel = res.dy; this.s = ns; this.vy = nvy;
      if (!this.dir && Math.abs(this.s) > this.w * 0.05) this.dir = Math.sign(this.s);
      if (Math.abs(this.s - K.s) > this.w * 0.12 || Math.abs(this.vy - K.vy) > this.h * 0.03) this.key = { gr, s: this.s, vy: this.vy };
    } else this.key = { gr, s: 0, vy: 0 };
    this.paint(img, Math.max(10, Math.abs(res.dx) * 1.6 + 6));
    this.prev = gr; this.n++;
    return res;
  }
  // lay the middle of the frame down, fading at its sides, so strips blend without seams
  paint(img, half) {
    half = Math.min(half, this.w * 0.2);
    const cx = this.w / 2, d = img.data, W2 = this.cap * 2, h = this.h, vi = Math.floor(this.vy), vf = this.vy - vi;
    const c0 = Math.max(0, Math.floor(cx - half)), c1 = Math.min(this.w - 1, Math.ceil(cx + half));
    for (let c = c0; c <= c1; c++) {
      const u = this.s + (c - cx), col = Math.round(this.org + u);
      if (col < 0 || col >= W2) continue;
      const wgt = Math.max(0, 1 - Math.abs(c - cx) / (half + 1));
      if (wgt <= 0) continue;
      // label row yy = frame row + drift; the drift has a fractional part, so each label row mixes two frame rows
      for (let yy = 0; yy < h; yy++) {
        const y0 = yy - vi - 1, y1 = y0 + 1; if (y0 < 0 || y1 >= h) continue;
        const o0 = (y0 * this.w + c) * 4, o1 = (y1 * this.w + c) * 4, k = yy * W2 + col, a = vf, b = 1 - vf;
        this.acc[k * 3] += (d[o0] * a + d[o1] * b) * wgt; this.acc[k * 3 + 1] += (d[o0 + 1] * a + d[o1 + 1] * b) * wgt; this.acc[k * 3 + 2] += (d[o0 + 2] * a + d[o1 + 2] * b) * wgt; this.wt[k] += wgt;
      }
      if (u < this.lo) this.lo = u; if (u > this.hi) this.hi = u;
    }
  }
  // the flat label so far. Frame columns keep the label's left-to-right order whichever way the sweep goes.
  image() {
    const W2 = this.cap * 2, a = Math.max(0, Math.round(this.org + this.lo)), b = Math.min(W2 - 1, Math.round(this.org + this.hi));
    const w = Math.max(1, b - a + 1), h = this.h, out = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const col = a + x, k = y * W2 + col, o = (y * w + x) * 4, wt = this.wt[k];
      if (wt > 0) { out[o] = this.acc[k * 3] / wt; out[o + 1] = this.acc[k * 3 + 1] / wt; out[o + 2] = this.acc[k * 3 + 2] / wt; out[o + 3] = 255; }
    }
    return { width: w, height: h, data: out };
  }
}

// for the scan screen (a plain script)
if (typeof window !== 'undefined') window.MMSweep = { Sweep, unwarp };
