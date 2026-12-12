/* Maltmates cut-out, the part after the model: turns the model's mask into a clean bottle.
   Plain JavaScript on pixel arrays, so it runs the same in the worker, on the page and in tests.

   finish({ rgba, w, h, mask, mw, mh, kp, alpha }) -> { rgba, w, h, angle }
     rgba   Uint8ClampedArray, the picture (w x h)
     mask   Float32Array, the model's confidence that each pixel is the bottle (mw x mh)
     kp     {x, y} normalised point on the bottle that the model was given
     alpha  optional Uint8ClampedArray (w x h) to keep: an earlier cut-out's own transparency
*/

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// Bilinear sample of a one-channel float map.
function sampleF(m, mw, mh, x, y) {
  x = clamp(x, 0, mw - 1); y = clamp(y, 0, mh - 1);
  const x0 = x | 0, y0 = y | 0, x1 = Math.min(mw - 1, x0 + 1), y1 = Math.min(mh - 1, y0 + 1);
  const fx = x - x0, fy = y - y0;
  const a = m[y0 * mw + x0], b = m[y0 * mw + x1], c = m[y1 * mw + x0], d = m[y1 * mw + x1];
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}

// The connected region of `bin` that holds the seed (or the largest one if the seed misses).
export function component(bin, w, h, seedX, seedY) {
  const lab = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  let best = 0, bestSize = 0, bestDist = Infinity, n = 0;
  const seed = clamp(seedY, 0, h - 1) * w + clamp(seedX, 0, w - 1);
  for (let start = 0; start < w * h; start++) {
    if (!bin[start] || lab[start]) continue;
    n++;
    let sp = 0, size = 0, hasSeed = false, sx = 0, sy = 0;
    stack[sp++] = start; lab[start] = n;
    while (sp) {
      const p = stack[--sp]; size++;
      if (p === seed) hasSeed = true;
      const x = p % w, y = (p / w) | 0; sx += x; sy += y;
      if (x > 0 && bin[p - 1] && !lab[p - 1]) { lab[p - 1] = n; stack[sp++] = p - 1; }
      if (x < w - 1 && bin[p + 1] && !lab[p + 1]) { lab[p + 1] = n; stack[sp++] = p + 1; }
      if (y > 0 && bin[p - w] && !lab[p - w]) { lab[p - w] = n; stack[sp++] = p - w; }
      if (y < h - 1 && bin[p + w] && !lab[p + w]) { lab[p + w] = n; stack[sp++] = p + w; }
    }
    if (hasSeed) { best = n; bestSize = Infinity; break; }
    // no seed hit yet: prefer big regions near the seed
    const d = Math.hypot(sx / size - seedX, sy / size - seedY);
    const score = size / (1 + d / Math.max(w, h));
    if (score > bestSize && bestSize !== Infinity) { bestSize = score; best = n; bestDist = d; }
  }
  const out = new Uint8Array(w * h);
  if (best) for (let i = 0; i < w * h; i++) out[i] = lab[i] === best ? 1 : 0;
  return out;
}

// Fill holes: anything not reachable from the border through background is inside the bottle.
export function fillHoles(bin, w, h) {
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let sp = 0;
  const push = (p) => { if (!bin[p] && !seen[p]) { seen[p] = 1; stack[sp++] = p; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (sp) {
    const p = stack[--sp], x = p % w, y = (p / w) | 0;
    if (x > 0) push(p - 1); if (x < w - 1) push(p + 1);
    if (y > 0) push(p - w); if (y < h - 1) push(p + w);
  }
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = bin[i] || !seen[i] ? 1 : 0;
  return out;
}

// Grow a binary map by r pixels (box), used to keep the soft edge around the chosen region.
function dilate(bin, w, h, r) {
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let run = -1e9;
    for (let x = 0; x < w; x++) { if (bin[y * w + x]) run = x; tmp[y * w + x] = x - run <= r ? 1 : 0; }
    run = 1e9;
    for (let x = w - 1; x >= 0; x--) { if (bin[y * w + x]) run = x; if (run - x <= r) tmp[y * w + x] = 1; }
  }
  for (let x = 0; x < w; x++) {
    let run = -1e9;
    for (let y = 0; y < h; y++) { if (tmp[y * w + x]) run = y; out[y * w + x] = y - run <= r ? 1 : 0; }
    run = 1e9;
    for (let y = h - 1; y >= 0; y--) { if (tmp[y * w + x]) run = y; if (run - y <= r) out[y * w + x] = 1; }
  }
  return out;
}

export function finish({ rgba, w, h, mask, mw, mh, kp = { x: 0.5, y: 0.55 }, alpha = null, maxH = 900 }) {
  // 1. Mask at picture size, soft edge kept.
  const conf = new Float32Array(w * h);
  const sx = mw / w, sy = mh / h;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = mw === w && mh === h ? mask[y * w + x] : sampleF(mask, mw, mh, (x + 0.5) * sx - 0.5, (y + 0.5) * sy - 0.5);
    if (alpha) v *= alpha[y * w + x] / 255;
    conf[y * w + x] = v;
  }
  // 2. Only the bottle the guide was on, with its holes (highlights) filled.
  const bin = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) bin[i] = conf[i] > 0.5 ? 1 : 0;
  let body = component(bin, w, h, Math.round(kp.x * w), Math.round(kp.y * h));
  let area = 0; for (let i = 0; i < w * h; i++) area += body[i];
  if (area < w * h * 0.02) throw new Error("no bottle found in the picture");
  body = fillHoles(body, w, h);
  const keep = dilate(body, w, h, Math.max(2, Math.round(Math.min(w, h) * 0.006)));
  const a = new Float32Array(w * h);
  // solid inside the bottle (holes filled), the model's soft edge at its outline
  for (let i = 0; i < w * h; i++) a[i] = body[i] && !isEdge(body, w, h, i) ? 1 : keep[i] ? smooth(0.3, 0.7, conf[i]) : 0;

  // 3. Lean: fit a line through the middle of the bottle's body (its sides are parallel), and stand
  //    the bottle up straight if it leans a little.
  let m00 = 0, m10 = 0, m01 = 0, top = h, bot = -1, lft = w, rgt = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (body[y * w + x]) { m00++; m10 += x; m01 += y; if (y < top) top = y; if (y > bot) bot = y; if (x < lft) lft = x; if (x > rgt) rgt = x; }
  // where the bottle sits in the picture, so the scanner can tell if its cap or base was cut off
  const box = { top: top / h, bot: (bot + 1) / h, left: lft / w, right: (rgt + 1) / w, area: m00 / (w * h) };
  const cx = m10 / m00, cy = m01 / m00;
  let ly = 0, lx = 0, lyy = 0, lxy = 0, k = 0;
  // the whole height, neck included: the longer the line, the surer the angle
  for (let y = Math.round(top + (bot - top) * 0.04); y <= Math.round(top + (bot - top) * 0.93); y++) {
    let l = -1, r = -1;
    for (let x = 0; x < w; x++) if (body[y * w + x]) { if (l < 0) l = x; r = x; }
    if (l < 0 || r - l < (bot - top) * 0.03) continue;
    const mid = (l + r) / 2; ly += y; lx += mid; lyy += y * y; lxy += y * mid; k++;
  }
  let angle = 0;
  if (k > 10) {
    const slope = (k * lxy - ly * lx) / Math.max(1e-6, k * lyy - ly * ly); // dx per dy (down the picture)
    angle = Math.atan(slope) * 180 / Math.PI; // positive: the top leans left
  }
  if (Math.abs(angle) < 0.4 || Math.abs(angle) > 25) angle = 0;
  // For each point of the straightened picture, where to read in the photo: turn it by the lean, about
  // the centroid. (The bottle's top leans by `angle`, so a point above the middle reads from that side.)
  const rad = -angle * Math.PI / 180, cs = Math.cos(rad), sn = Math.sin(rad);
  const turn = (x, y) => [cx + (x - cx) * cs - (y - cy) * sn, cy + (x - cx) * sn + (y - cy) * cs];

  // 3b. Seen from a little above or below, a straight bottle looks narrower at one end. Measure that on
  //     the body (the rows near its full width, which are a straight cylinder on nearly every bottle) and
  //     widen or narrow each row to match, up to 10%.
  const rowL = new Float32Array(h).fill(-1), rowR = new Float32Array(h).fill(-1);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x += 2) {
    const [qx, qy] = angle ? turn(x, y) : [x, y];
    if (qx < 0 || qy < 0 || qx > w - 1 || qy > h - 1) continue;
    if (body[Math.round(qy) * w + Math.round(qx)]) { if (rowL[y] < 0) rowL[y] = x; rowR[y] = x; }
  }
  let wMax = 0, yt = h, yb = -1;
  for (let y = 0; y < h; y++) if (rowL[y] >= 0) { wMax = Math.max(wMax, rowR[y] - rowL[y]); yt = Math.min(yt, y); yb = y; }
  let kp0 = 0, kq = 0, cA = 0, cB = 0, yRef = 0;
  {
    let n = 0, sy = 0, sw = 0, syy = 0, syw = 0, sc = 0, syc = 0, ylo = h, yhi = 0;
    for (let y = Math.round(yt + (yb - yt) * 0.25); y <= Math.round(yb - (yb - yt) * 0.04); y++) {
      if (rowL[y] < 0) continue;
      const wd = rowR[y] - rowL[y]; if (wd < wMax * 0.9) continue;
      const c = (rowL[y] + rowR[y]) / 2;
      n++; sy += y; sw += wd; syy += y * y; syw += y * wd; sc += c; syc += y * c; ylo = Math.min(ylo, y); yhi = Math.max(yhi, y);
    }
    if (n > 20 && yhi - ylo > (yb - yt) * 0.2) {
      const den = n * syy - sy * sy;
      kq = (n * syw - sy * sw) / den; kp0 = (sw - kq * sy) / n;
      cB = (n * syc - sy * sc) / den; cA = (sc - cB * sy) / n;
      yRef = sy / n;
      const taper = Math.abs(kq) * (yb - yt) / wMax;
      if (taper < 0.015 || taper > 0.25) kq = 0;
    }
  }
  const wRef = kp0 + kq * yRef;
  // the row's scale: how much wider the bottle should be at this height than the photo shows it
  const rowScale = (y) => kq ? Math.min(1.1, Math.max(0.9, wRef / Math.max(1, kp0 + kq * y))) : 1;
  const axis = cA + cB * yRef;
  const rot = (x, y) => {
    const s = rowScale(y), xs = kq ? cA + cB * y + (x - axis) / s : x;
    return angle ? turn(xs, y) : [xs, y];
  };
  angle = angle || 0;

  // 4. Tight box around the (straightened) bottle.
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    const [qx, qy] = rot(x, y);
    if (qx < 0 || qy < 0 || qx > w - 1 || qy > h - 1) continue;
    if (sampleF(a, w, h, qx, qy) > 0.08) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 < 0) throw new Error("no bottle found in the picture");
  const pad = Math.round((y1 - y0) * 0.01) + 1;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  const sc = Math.min(1, maxH / bh);
  const ow = Math.max(1, Math.round(bw * sc)), oh = Math.max(1, Math.round(bh * sc));

  // 5. Light: stretch the bottle's own tones (not the background's), gently.
  const hist = new Uint32Array(256);
  let cnt = 0;
  for (let i = 0; i < w * h; i++) if (body[i]) { const p = i * 4; hist[(rgba[p] * 0.299 + rgba[p + 1] * 0.587 + rgba[p + 2] * 0.114) | 0]++; cnt++; }
  const pct = (q) => { let s = 0; for (let v = 0; v < 256; v++) { s += hist[v]; if (s >= q * cnt) return v; } return 255; };
  const lo = pct(0.01), hi = Math.max(pct(0.995), lo + 1), med = pct(0.5);
  let gain = clamp(235 / Math.max(1, hi - lo), 1, 2.2);
  const off = Math.min(lo, 24);
  // dark bottles: lift the mid-tones a little as well
  const gamma = med < 70 ? 0.8 : med < 110 ? 0.9 : 1;
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) lut[v] = 255 * Math.pow(clamp(((v - off) * gain) / 255, 0, 1), gamma);

  // 6. Draw the result.
  const out = new Uint8ClampedArray(ow * oh * 4);
  for (let oy = 0; oy < oh; oy++) for (let ox = 0; ox < ow; ox++) {
    const x = x0 + (ox + 0.5) / sc - 0.5, y = y0 + (oy + 0.5) / sc - 0.5;
    const [qx, qy] = rot(x, y);
    const o = (oy * ow + ox) * 4;
    if (qx < 0 || qy < 0 || qx > w - 1 || qy > h - 1) { out[o + 3] = 0; continue; }
    const al = sampleF(a, w, h, qx, qy);
    const a0 = al <= 0.004 ? 0 : al;
    // bilinear colour
    const ix = qx | 0, iy = qy | 0, jx = Math.min(w - 1, ix + 1), jy = Math.min(h - 1, iy + 1), fx = qx - ix, fy = qy - iy;
    let r = 0, g = 0, b = 0;
    for (const [px, py, wt] of [[ix, iy, (1 - fx) * (1 - fy)], [jx, iy, fx * (1 - fy)], [ix, jy, (1 - fx) * fy], [jx, jy, fx * fy]]) {
      const p = (py * w + px) * 4; r += rgba[p] * wt; g += rgba[p + 1] * wt; b += rgba[p + 2] * wt;
    }
    r = lut[r | 0]; g = lut[g | 0]; b = lut[b | 0];
    // a touch more colour
    const l = r * 0.299 + g * 0.587 + b * 0.114;
    out[o] = l + (r - l) * 1.1; out[o + 1] = l + (g - l) * 1.1; out[o + 2] = l + (b - l) * 1.1;
    out[o + 3] = a0 * 255;
  }
  return { rgba: out, w: ow, h: oh, angle, taper: kq ? kq * (yb - yt) / wMax : 0, box };
}

function isEdge(bin, w, h, i) {
  const x = i % w, y = (i / w) | 0;
  return x === 0 || y === 0 || x === w - 1 || y === h - 1 || !bin[i - 1] || !bin[i + 1] || !bin[i - w] || !bin[i + w];
}

/* ---------- the bottle's true shape ----------
   A bottle is round: seen from the front its outline is the same on both sides, smooth from cap to base.
   lathe() takes a finished cut-out and redraws its outline from a fitted, symmetric profile, so stray
   background (halos, blobs), notches, stair-steps and smears above the cap can't survive.
     out: { rgba, w, h } from finish()   ->  { rgba, w, h, prof, raw }
     prof: the half-width (share of the picture's width) at 128 heights, top to bottom, plus the axis.
     raw: how far the model's own outline was from that shape (used to judge the picture). */
const LV = 1;
function medianFilter(a, k) {
  const n = a.length, out = new Float32Array(n), h = k >> 1, buf = [];
  for (let i = 0; i < n; i++) {
    buf.length = 0;
    for (let j = Math.max(0, i - h); j <= Math.min(n - 1, i + h); j++) if (a[j] >= 0) buf.push(a[j]);
    if (!buf.length) { out[i] = -1; continue; }
    buf.sort((p, q) => p - q); out[i] = buf[buf.length >> 1];
  }
  return out;
}
function meanFilter(a, k) {
  const n = a.length, out = new Float32Array(n), h = k >> 1;
  for (let i = 0; i < n; i++) { let s = 0, c = 0; for (let j = Math.max(0, i - h); j <= Math.min(n - 1, i + h); j++) if (a[j] >= 0) { s += a[j]; c++; } out[i] = c ? s / c : -1; }
  return out;
}
export function lathe({ rgba, w, h }, opt = {}) {
  const A = (x, y) => rgba[(y * w + x) * 4 + 3];
  const EA = opt.edgeA || 128;
  // 1. each row's edges (alpha half-way)
  const L = new Float32Array(h).fill(-1), R = new Float32Array(h).fill(-1);
  for (let y = 0; y < h; y++) {
    let l = -1, r = -1;
    for (let x = 0; x < w; x++) if (A(x, y) >= EA) { if (l < 0) l = x; r = x; }
    if (l >= 0) { L[y] = l; R[y] = r + 1; }
  }
  let top = 0, bot = h - 1;
  while (top < h && L[top] < 0) top++;
  while (bot > top && L[bot] < 0) bot--;
  const H = bot - top + 1;
  if (H < 20) return null;
  let wMax = 0;
  for (let y = top; y <= bot; y++) if (L[y] >= 0) wMax = Math.max(wMax, R[y] - L[y]);
  // 2. the axis: a straight line through the middle of the rows near full width (the body)
  let n = 0, sy = 0, sc = 0, syy = 0, syc = 0;
  for (let y = top; y <= bot; y++) if (L[y] >= 0 && R[y] - L[y] > wMax * 0.7) { const c = (L[y] + R[y]) / 2; n++; sy += y; sc += c; syy += y * y; syc += y * c; }
  let cb = 0, ca = w / 2;
  if (n > 5) { const den = n * syy - sy * sy; cb = den ? (n * syc - sy * sc) / den : 0; ca = (sc - cb * sy) / n; }
  // 2b. the neck is cut out cleanly far more often than the body: a shadow or a dark room beside the bottle
  //     can stick to one side of the body all the way down, which pulls the middle line that way. If the
  //     neck's middle sits off the body's line, and the extra strip on that side looks like what's around
  //     the bottle rather than the bottle, the line goes through the neck instead.
  let axisShift = 0;
  {
    const nc = [];
    for (let y = top; y < top + H * 0.45; y++) if (L[y] >= 0) { const wd = R[y] - L[y]; if (wd < wMax * 0.5 && wd > wMax * 0.08) nc.push((L[y] + R[y]) / 2 - (ca + cb * y)); }
    if (nc.length > H * 0.05) {
      nc.sort((a, b) => a - b);
      const dn = nc[nc.length >> 1];
      if (Math.abs(dn) > wMax * 0.012 && Math.abs(dn) < wMax * 0.07) {
        // the strip on the far side from the neck shift: rows of the body, between the two candidate edges
        const side = dn > 0 ? -1 : 1, px = (x, y) => { const p = (y * w + x) * 4; return [rgba[p], rgba[p + 1], rgba[p + 2]]; };
        let band = [0, 0, 0], inn = [0, 0, 0], out = [0, 0, 0], nb = 0;
        for (let y = top + Math.round(H * 0.45); y < bot - H * 0.05; y += 3) {
          if (L[y] < 0) continue;
          const e = side < 0 ? L[y] : R[y] - 1, d = Math.round(Math.abs(dn) * 2);
          const xb = e - side * Math.round(d / 2), xi = e - side * (d + 3), xo = e + side * 4;
          if (xi < 0 || xi >= w || xo < 0 || xo >= w) continue;
          const b0 = px(xb, y), i0 = px(xi, y), o0 = px(xo, y);
          for (let c = 0; c < 3; c++) { band[c] += b0[c]; inn[c] += i0[c]; out[c] += o0[c]; } nb++;
        }
        if (nb > 10) {
          const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / nb;
          if (dist(band, out) < dist(band, inn)) { axisShift = dn; ca += dn; }
        }
      }
    }
  }
  const C = (y) => ca + cb * y;
  // 3. half-width each side; where the two sides disagree, keep the one closer to the bottle's own
  //    shape nearby (a halo or blob widens one side, a notch narrows one side)
  const hl = new Float32Array(h).fill(-1), hr = new Float32Array(h).fill(-1), mid = new Float32Array(h).fill(-1);
  for (let y = top; y <= bot; y++) if (L[y] >= 0) { hl[y] = C(y) - L[y]; hr[y] = R[y] - C(y); mid[y] = (hl[y] + hr[y]) / 2; }
  const ref = medianFilter(mid, Math.max(5, Math.round(H * 0.06)) | 1);
  const pick = new Float32Array(h).fill(-1);
  let rawDev = 0, rawN = 0;
  for (let y = top; y <= bot; y++) {
    if (hl[y] < 0) continue;
    const a = hl[y], b = hr[y], r0 = ref[y];
    pick[y] = Math.abs(a - b) < wMax * 0.012 ? (a + b) / 2 : opt.near ? (Math.abs(a - r0) < Math.abs(b - r0) ? a : b) : Math.min(a, b);
    rawDev = Math.max(rawDev, Math.abs(a - b) / wMax); rawN++;
  }
  // 4. a smooth profile: median then a mean, long enough to iron out the model's stair-steps
  let prof = medianFilter(pick, Math.max(3, Math.round(H * (opt.med || 0.04))) | 1);
  prof = meanFilter(prof, Math.max(3, Math.round(H * (opt.mean || 0.025))) | 1);
  const P_ = (y) => prof[Math.max(top, Math.min(bot, Math.round(y)))];
  // 5. a short run of rows on top in colours the bottle has nowhere else (a smear from the background)
  //    is trimmed; a cap in its own colour (wax, foil) runs on, so it stays
  const Q = (r, g, b) => ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
  const hist = new Float32Array(512); let hn = 0;
  const y0b = top + Math.round(H * 0.1);
  for (let y = y0b; y <= bot; y += 2) for (let x = Math.round(C(y) - prof[y] * 0.8); x <= C(y) + prof[y] * 0.8; x += 2) {
    if (x < 0 || x >= w) continue; const p = (y * w + x) * 4; if (rgba[p + 3] < 200) continue;
    hist[Q(rgba[p], rgba[p + 1], rgba[p + 2])]++; hn++;
  }
  let newTop = top;
  if (opt.trim && hn > 50) {
    const odd = [];
    for (let y = top; y < top + H * 0.12; y++) {
      let o = 0, c = 0;
      for (let x = Math.round(C(y) - prof[y] * 0.8); x <= C(y) + prof[y] * 0.8; x++) {
        if (x < 0 || x >= w) continue; const p = (y * w + x) * 4; if (rgba[p + 3] < 128) continue;
        c++; if (hist[Q(rgba[p], rgba[p + 1], rgba[p + 2])] / hn < 0.0015) o++;
      }
      odd.push(c > 0 && o / c > 0.5);
    }
    let lo = -1;
    for (let i = 0; i < Math.round(H * 0.07); i++) if (odd[i]) lo = i;
    let clean = lo >= 0;
    for (let i = lo + 1; clean && i <= lo + Math.round(H * 0.03) && i < odd.length; i++) if (odd[i]) clean = false;
    if (clean) newTop = top + lo + 1;
  }
  const trimmed = newTop - top;
  // 6. undo the camera's look down: a camera above a round bottle sees each ring of it as a curve
  //    (the base smiles, label lines smile). k(y) is that curve as a share of the half-width:
  //    from the base's outline, and from the label's own lines (the shift that lines them up best)
  const lin = [], shear = []; // [y, k, weight], [t, weight]
  let flatBot = bot;
  {
    let rb = 0, nn = 0; for (let y = bot - Math.round(H * 0.1); y <= bot - Math.round(H * 0.04); y++) if (prof[y] > 0) { rb += prof[y]; nn++; }
    rb = nn ? rb / nn : 0;
    const cb0 = C(bot); let n = 0, s1 = 0, s2 = 0, sb = 0, ssb = 0;
    for (let x = Math.round(cb0 - rb * 0.8); x <= cb0 + rb * 0.8; x++) {
      if (x < 0 || x >= w) continue;
      let yb = -1; for (let y = bot; y > bot - H * 0.15; y--) if (A(x, y) >= 128) { yb = y; break; }
      if (yb < 0) continue;
      const u = (x + 0.5 - cb0) / rb, sq = Math.sqrt(Math.max(0, 1 - u * u));
      n++; s1 += sq; s2 += sq * sq; sb += yb; ssb += sq * yb;
    }
    if (n > 10 && rb > 0) {
      const den = n * s2 - s1 * s1, B = den ? (n * ssb - s1 * sb) / den : 0, A0 = (sb - B * s1) / n;
      const kb = Math.max(-0.35, Math.min(0.35, B / rb));
      lin.push([bot, kb, 1]);
      if (kb > 0.01) flatBot = Math.max(bot - Math.round(H * 0.025), Math.min(bot, Math.round(A0 + 0.02 * rb)));
    }
  }
  if (opt.desmile !== false) {
    const sc = Math.min(1, 160 / wMax), gw = Math.ceil(w * sc), gh = Math.ceil(h * sc);
    const G = new Float32Array(gw * gh).fill(NaN);
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
      const p = (Math.min(h - 1, Math.round(y / sc)) * w + Math.min(w - 1, Math.round(x / sc))) * 4;
      if (rgba[p + 3] >= 200) G[y * gw + x] = 0.3 * rgba[p] + 0.59 * rgba[p + 1] + 0.11 * rgba[p + 2];
    }
    const GY = (x, y) => { if (y < 1 || y >= gh - 1) return NaN; return Math.abs(G[(y + 1) * gw + x] - G[(y - 1) * gw + x]); };
    for (let f = 0.2; f <= 0.9; f += 0.1) {
      const yc = top + H * f, half = H * 0.06;
      let best = -1, bk = 0, bt = 0, tot = 0, cnt = 0;
      for (let t = -0.2; t <= 0.2001; t += 0.02) for (let k = -0.3; k <= 0.3001; k += 0.02) {
        const means = [];
        for (let yy = Math.ceil((yc - half) * sc); yy <= (yc + half) * sc; yy++) {
          const y = yy / sc, p = P_(y), c = C(y); if (!(p > 0)) continue;
          let sm = 0, m = 0;
          for (let xx = Math.ceil((c - p * 0.85) * sc); xx <= (c + p * 0.85) * sc; xx++) {
            const u = (xx / sc - c) / p, sh = (k * Math.sqrt(1 - u * u) + t * u) * p * sc;
            const v = GY(xx, Math.round(yy + sh)); if (v === v) { sm += v; m++; }
          }
          if (m > 5) means.push(sm / m);
        }
        if (means.length < 5) continue;
        const mu = means.reduce((a, b) => a + b, 0) / means.length;
        const vr = means.reduce((a, b) => a + (b - mu) * (b - mu), 0) / means.length;
        tot += vr; cnt++; if (vr > best) { best = vr; bk = k; bt = t; }
      }
      if (cnt) { const conf = best / (tot / cnt) - 1; if (conf > 0.15) { lin.push([yc, bk, Math.min(1, conf)]); shear.push([bt, Math.min(1, conf)]); } }
    }
  }
  let ka = 0, kbb = 0; // k(y) = ka + kbb * y
  {
    let sw = 0, sy = 0, sk = 0, syy = 0, syk = 0;
    for (const [y, k, wt] of lin) { sw += wt; sy += wt * y; sk += wt * k; syy += wt * y * y; syk += wt * y * k; }
    if (lin.length >= 3) { const den = sw * syy - sy * sy; kbb = den ? (sw * syk - sy * sk) / den : 0; ka = (sk - kbb * sy) / sw; }
    else if (lin.length) { // only the base: let the curve fade to nothing at the top
      const [yb, k] = lin[0]; kbb = k / (yb - top || 1); ka = -kbb * top;
    }
  }
  // a label that leans (the camera off to one side, looking down) is levelled with a small shear
  let T = 0; { let a = 0, b = 0; for (const [t, wt] of shear) { a += t * wt; b += wt; } if (shear.length >= 2 && b) T = Math.max(-0.2, Math.min(0.2, a / b)); }
  let yk0 = bot; for (const [y] of lin) yk0 = Math.min(yk0, y); // no guessing past the highest measured ring
  const K = (y) => Math.max(-0.35, Math.min(0.35, ka + kbb * Math.max(yk0, y)));
  // 7. redraw upright and level: alpha from the profile (one-pixel soft edge), colour from the photo
  //    along the bottle's own curve; a filled gap takes the nearest real pixel inward on its row
  const tt = newTop, bb = flatBot, H2 = bb - tt + 1;
  let pm = 0; for (let y = tt; y <= bb; y++) if (prof[y] > pm) pm = prof[y];
  const pad = 2, ow = Math.ceil(pm) * 2 + 2 + pad * 2, oh = H2 + pad * 2, ocx = ow / 2;
  const o = new Uint8ClampedArray(ow * oh * 4);
  // each column's top and bottom on the bottle: the curve is eased off before it reaches past them, so
  // a shoulder or the base never pulls in a seam or a smear from off the bottle
  const cTop = new Int32Array(w).fill(h), cBot = new Int32Array(w).fill(-1);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (A(x, y) >= 128) { if (y < cTop[x]) cTop[x] = y; cBot[x] = y; }
  const ease = (s, room) => room <= 0 ? 0 : room * (1 - Math.exp(-s / room));
  for (let y = tt; y <= bb; y++) {
    const p = prof[y]; if (!(p > 0)) continue;
    const c = C(y), k = K(y), ey = y === tt || y === bb ? 0.75 : 1;
    for (let ox = 0; ox < ow; ox++) {
      const d = ox + 0.5 - ocx;
      const a = Math.max(0, Math.min(1, p - Math.abs(d) + 0.5)) * ey;
      if (a <= 0) continue;
      const u = Math.max(-1, Math.min(1, d / p));
      let sx = Math.max(0, Math.min(w - 1, Math.round(c + d - 0.5)));
      const s0 = (k * Math.sqrt(1 - u * u) + T * u) * p;
      const sh = s0 < 0 ? -ease(-s0, y - cTop[sx] - 2) : ease(s0, cBot[sx] - y - 2);
      const sy = Math.max(0, Math.min(h - 1, y + sh));
      const y0 = Math.floor(sy), y1 = Math.min(h - 1, y0 + 1), fy = sy - y0;
      const i0 = (y0 * w + sx) * 4, i1 = (y1 * w + sx) * 4, di = ((y - tt + pad) * ow + ox) * 4;
      for (let ch = 0; ch < 3; ch++) o[di + ch] = rgba[i0 + ch] * (1 - fy) + rgba[i1 + ch] * fy;
      o[di + 3] = a * 255;
    }
  }
  // profile in 128 steps, as shares of the new picture's width, plus where the axis sits
  const P = [];
  for (let i = 0; i < 128; i++) { const y = Math.round(tt + (i + 0.5) / 128 * (H2 - 1)); P.push(+((prof[y] > 0 ? prof[y] : 0) / ow).toFixed(4)); }
  return { rgba: o, w: ow, h: oh, prof: { hw: P, axis: 0.5, tilt: +(Math.atan(cb) * 180 / Math.PI).toFixed(2), k: [+K(tt).toFixed(3), +K((tt + bb) / 2).toFixed(3), +K(bb).toFixed(3)], shear: +T.toFixed(3) },
           raw: { asym: +rawDev.toFixed(3), axisShift: +(axisShift / wMax).toFixed(3), trimmed: +(trimmed / H).toFixed(3), flat: +((bot - bb) / H).toFixed(3), wMax, H }, lv: LV };
}
