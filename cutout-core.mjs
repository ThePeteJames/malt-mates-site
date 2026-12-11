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
    if (al <= 0.004) { out[o + 3] = 0; continue; }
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
    out[o + 3] = al * 255;
  }
  return { rgba: out, w: ow, h: oh, angle, taper: kq ? kq * (yb - yt) / wMax : 0, box };
}

function isEdge(bin, w, h, i) {
  const x = i % w, y = (i / w) | 0;
  return x === 0 || y === 0 || x === w - 1 || y === h - 1 || !bin[i - 1] || !bin[i + 1] || !bin[i - w] || !bin[i + w];
}
