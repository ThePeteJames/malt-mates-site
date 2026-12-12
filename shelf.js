/* Maltmates shelf. The shelf engine (sizing, physics, fan, gestures, taps) is Treebook's,
   copied from book-tree-shelf app.js (v43) with only the book-specific parts swapped for bottles. */
(() => {
  "use strict";

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s = "") =>
    String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const reducedMQ = matchMedia("(prefers-reduced-motion: reduce)");
  let reduceMotion = reducedMQ.matches;
  reducedMQ.addEventListener?.("change", (e) => { reduceMotion = e.matches; });

  const appShell = $("#app-shell");
  const shelf = $("#shelf");
  const now = $("#now");
  const detail = $("#detail");

  // Bottles stand a little shorter than the shelf's full height, so the neck never touches the top.
  const BOTTLE_H = 0.9;

  let books = []; // the bottles (kept under Treebook's name so the copied engine reads the same)
  let bottleUrls = [];
  let slots = [];
  let slotBtns = [];
  let slotCenters = [];
  let slotLastZ = [];
  let slotParked = [];
  let cachedShelfWidth = 0;
  let cachedFocusX = 0;
  let shelfTrack = null;
  let shelfX = 0;
  let shelfVel = 0; // px/ms
  let shelfTargetX = 0;
  let current = -1;
  let openIdx = -1;
  let shelfDidDrag = false;
  let caughtMovingShelf = false;
  let lastShelfDragAt = 0;
  let lastShelfCatchAt = 0;
  let shelfAnimRaf = 0;

  /* ----------------------------- Haptics ------------------------------ */
  let lastHapticAt = 0;
  const iosSwitchLabel = $("#ios-haptic-label");
  function haptic(kind = "tick") {
    if (reduceMotion) return;
    const t = performance.now();
    if (kind === "tick" && t - lastHapticAt < 45) return;
    lastHapticAt = t;
    try {
      if (typeof navigator.vibrate === "function") {
        const pat = kind === "medium" ? [16, 24, 16] : kind === "light" ? 14 : 8;
        navigator.vibrate(pat);
        return;
      }
      if (iosSwitchLabel && navigator.maxTouchPoints > 0) {
        iosSwitchLabel.click();
      }
    } catch {
      // Ignore haptic errors on restricted platforms
    }
  }

  // Apple UIScrollView physics constants
  const DECEL_RATE = 0.998; // UIScrollView.DecelerationRate.normal (per ms)
  const DECEL_COEFF = DECEL_RATE / (1 - DECEL_RATE); // 499 ms
  const NEG_LN_DECEL = -Math.log(DECEL_RATE); // ~0.0020020027 ms^-1
  const RUBBER_C = 0.55; // Apple UIScrollView rubber-band constant

  function rubberBand(overshoot, dim) {
    if (overshoot <= 0 || dim <= 0) return 0;
    return (1 - 1 / ((overshoot * RUBBER_C) / dim + 1)) * dim;
  }

  function invRubberBand(stretched, dim) {
    if (stretched <= 0 || dim <= 0) return 0;
    const clamped = Math.min(stretched, dim * 0.985);
    return (dim * clamped) / (RUBBER_C * (dim - clamped));
  }

  // Books are the hero: scale spine height to fill the shelf area (between chips and the
  // title/author + bottom search), leaving a little breathing room above the tallest spine.
  // The measured viewport (motion.js --app-w/--app-h; iOS can report stale inner sizes).
  function viewSize() {
    const v = window.TreeBookMotion?.viewport?.();
    return v && v.w && v.h ? v : { w: document.documentElement.clientWidth || innerWidth, h: document.documentElement.clientHeight || innerHeight };
  }
  function isPhonePortrait() {
    const { w, h } = viewSize();
    return w <= 480 && h > w;
  }

  function fitShelfHeight() {
    const root = document.documentElement;
    // The share of spare space given back below the caption (see below) is part of the area too.
    const spareNow = parseFloat(root.style.getPropertyValue("--shelf-spare-b")) || 0;
    const avail = shelf.clientHeight + spareNow;
    if (!shelf.clientHeight) return;
    const cs = getComputedStyle(shelf);
    const padB = parseFloat(cs.paddingBottom) || 0;
    // Reserve room for the focused spine's lift (up to 14px) so its top isn't clipped.
    let h = Math.max(110, Math.floor(avail - padB - 16));
    let spareB = 0;
    // Phone portrait (narrow, tall screens, incl. the iPhone Duo's cover screen): spines at
    // two-thirds of the filled height. The freed cream space is split for an even rhythm: most
    // of it between the header and the books, the rest between the caption and the search.
    // v35: on short phone screens (the iPhone Duo's ~382x678 cover screen) two-thirds left the
    // books small with a lot of empty cream; there they take ~90% of the free height.
    if (isPhonePortrait()) {
      const full = h;
      const short = viewSize().h <= 760;
      h = Math.max(110, Math.floor(h * (short ? 0.9 : 2 / 3)));
      spareB = Math.round((full - h) * (short ? 0.45 : 0.36));
    }
    root.style.setProperty("--shelf-h", h + "px");
    if (Math.abs(spareB - spareNow) > 0.5) root.style.setProperty("--shelf-spare-b", spareB + "px");
  }

  function sizeSpines() {
    fitShelfHeight();
    if (!slots.length) return;
    const h = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--shelf-h")) || 380;
    const f = Math.max(0.75, Math.min(1.7, h / 380));
    $$("[data-sw]", shelf).forEach((el) =>
      el.style.setProperty("--w", Math.round(el.dataset.sw * f) + "px")
    );
    // Maltmates: a bottle's width follows its own shape at the shelf's height.
    $$("[data-ar]", shelf).forEach((el) =>
      el.style.setProperty("--w", Math.round(el.dataset.ar * h * BOTTLE_H) + "px")
    );
  }


  function measureSlots() {
    cachedShelfWidth = shelf.clientWidth || document.documentElement.clientWidth || 390;
    // The focused spine sits at the exact centre of the shelf (Pete: "the highlighted book is
    // not centered"). measureShelfBend() moves it to the centre of the right screen on a Duo
    // spanned across a vertical hinge, so it is never hidden in the hinge.
    cachedFocusX = cachedShelfWidth / 2;
    slotCenters = slots.map((slot) => slot.offsetLeft + slot.offsetWidth / 2);
    slotLastZ = new Array(slots.length).fill(-1);
    slotParked = new Array(slots.length).fill(0);
    slots.forEach((slot) => slot.style.removeProperty("visibility"));
    shelfPersp = null;
    measureShelfBend();
    updateLite3d();
  }

  /* ---- Shelf motion: hinge bend (spanned Duo) + velocity lean. See motion.js / motion.css. ---- */
  let shelfBend = null; // { foldX (shelf-local), halfW } when spanned with a vertical hinge
  let shelfLean = 0; // deg, decays after the shelf stops
  let shelfYawKick = 0; // extra deg of flip while moving fast
  let leanRaf = 0;
  let leanVel = 0; // smoothed px/ms
  let leanPrevX = 0;
  let leanPrevTs = 0;
  let wheelFollowing = false;

  // shelfBend: { foldX (shelf-local), halfW, reach, s (0 flat .. 1 tight V), spanned }
  //  - Duo spanned across a vertical hinge: bend at the hinge; the focus moves to the right screen.
  //  - Unfolded iPhone Duo (or ?fold= / ?foldangle=): a V about the fold line whose depth follows
  //    the fold angle from motion.js (springs open when the device unfolds). The focus stays at
  //    the centre, pushed forward out of the V like the reference's nearest sleeve.
  function measureShelfBend() {
    shelfBend = null;
    const tbm = window.TreeBookMotion;
    const p = tbm?.posture?.();
    const left = shelf.getBoundingClientRect().left;
    if (p && p.mode === "spanned-v" && p.fold) {
      const s1 = p.segments[1];
      shelfBend = { foldX: p.fold.x + p.fold.w / 2 - left, halfW: Math.max(200, p.fold.x), spanned: true, s: 1 };
      shelfBend.reach = shelfBend.halfW * 0.45;
      cachedFocusX = s1.x + s1.w / 2 - left;
    }
    applyFoldState(tbm?.foldState?.(), left);
  }

  function applyFoldState(st, shelfLeft) {
    const wrap = shelf.parentElement;
    if (!st || !st.active) {
      if (shelfBend && !shelfBend.spanned) shelfBend = null;
      if (shelfBend) shelfBend.s = 1;
      wrap?.classList.remove("tbm-fold-cont");
      return;
    }
    if (!shelfBend || !shelfBend.spanned) {
      const w = cachedShelfWidth || shelf.clientWidth || 390;
      const left = shelfLeft ?? shelf.getBoundingClientRect().left;
      const foldX = st.frac * document.documentElement.clientWidth - left;
      shelfBend = { foldX, halfW: Math.max(200, w / 2), reach: Math.max(160, w * 0.48), spanned: false, s: st.strength };
      wrap?.classList.add("tbm-fold-cont");
      wrap?.style.setProperty("--tbm-fold-x", foldX.toFixed(1) + "px");
    } else {
      wrap?.classList.remove("tbm-fold-cont");
    }
    shelfBend.s = st.strength;
    wrap?.style.setProperty("--tbm-fold-s", (shelfBend.spanned ? 0 : Math.min(1, st.strength * 1.6)).toFixed(3));
  }

  /* ---- Per-spine 3D: each book is its own small 3D scene (flat .slot), so the browser never
     depth-sorts intersecting planes from different books. Core Animation on iOS sorts layers
     by depth without splitting them, so with one shared preserve-3d shelf the covers and
     spines of neighbouring books swapped order frame to frame while scrolling (the flicker
     on the right). The shared vanishing point is kept by putting the shelf's perspective into
     each book's own transform, pivoting at the shelf's perspective origin. ---- */
  let shelfPersp = null; // { d, oy } cached per layout
  function perspFor() {
    if (!shelfPersp) {
      const h = shelf.clientHeight || 400;
      const padB = parseFloat(getComputedStyle(shelf).paddingBottom) || 0;
      // vanishing point 40% down the shelf; book transform-origin is its bottom centre
      // cull: how far past either edge a spine can sit and still show its turned cover
      shelfPersp = { d: shelfBend?.spanned ? 900 : 1100, oy: h * 0.4 - (h - padB), cull: 120 + h * 0.7 };
    }
    return shelfPersp;
  }

  /* ---- Lite 3D for very large surfaces / spanned screens / slow frames: no blurred drop
     shadows, no per-spine shading writes, no back/top faces. Looks almost the same. ---- */
  let lite3d = false;
  let slowFrames = 0;
  function updateLite3d(force) {
    const dpr = window.devicePixelRatio || 1;
    const px = (document.documentElement.clientWidth || innerWidth) * (document.documentElement.clientHeight || innerHeight) * dpr * dpr;
    const p = window.TreeBookMotion?.posture?.();
    const want = force || slowFrames >= 6 || px > 4.5e6 || (p && p.mode !== "single");
    if (want === lite3d) return;
    lite3d = want;
    shelf.classList.toggle("lite3d", lite3d);
    if (lite3d) slotBtns.forEach((b) => b.style.removeProperty("--tbm-shade"));
  }

  // One rAF loop measures the shelf's real velocity (drag, wheel, momentum and springs alike)
  // and turns it into a lean/flip that decays smoothly once the shelf settles.
  function kickShelfLean() {
    if (leanRaf || reduceMotion) return;
    leanPrevX = shelfX;
    leanPrevTs = performance.now();
    const tick = (ts) => {
      const dt = Math.max(1, Math.min(64, ts - leanPrevTs));
      const v = (shelfX - leanPrevX) / dt;
      const moved = shelfX !== leanPrevX;
      leanPrevX = shelfX;
      leanPrevTs = ts;
      // Frame-time monitor: repeated >25ms frames while the shelf moves switch to lite 3D.
      if (moved && !lite3d) {
        slowFrames = dt > 25 ? slowFrames + 1 : Math.max(0, slowFrames - 0.25);
        if (slowFrames >= 6) updateLite3d();
      }
      leanVel += (v - leanVel) * (1 - Math.exp(-dt / 80));
      const nextLean = Math.max(-7, Math.min(7, -leanVel * 2.4));
      const nextYaw = Math.max(-9, Math.min(9, -leanVel * 4));
      const changed = Math.abs(nextLean - shelfLean) > 0.01 || Math.abs(nextYaw - shelfYawKick) > 0.01;
      shelfLean = nextLean;
      shelfYawKick = nextYaw;
      if (!moved && changed) fan(true);
      if (!moved && Math.abs(leanVel) < 0.004) {
        leanVel = 0;
        if (shelfLean || shelfYawKick) {
          shelfLean = 0;
          shelfYawKick = 0;
          fan(true);
        }
        leanRaf = 0;
        return;
      }
      leanRaf = requestAnimationFrame(tick);
    };
    leanRaf = requestAnimationFrame(tick);
  }

  function focusForShelfX() {
    return cachedFocusX || (shelf.clientWidth || document.documentElement.clientWidth) / 2;
  }

  function focusLocalX() {
    return focusForShelfX();
  }

  function targetXForSlot(i) {
    if (!slotCenters.length) return 0;
    const idx = Math.max(0, Math.min(slotCenters.length - 1, i));
    return focusLocalX() - slotCenters[idx];
  }

  function nearestSlotAt(x, maxIdx = slots.length - 1) {
    if (!slotCenters.length) return 0;
    const mid = focusForShelfX(x);
    const cap = Math.max(0, Math.min(slotCenters.length - 1, maxIdx));
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i <= cap; i++) {
      const d = Math.abs(x + slotCenters[i] - mid);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  function stopShelfAnimation() {
    if (shelfAnimRaf) {
      cancelAnimationFrame(shelfAnimRaf);
      shelfAnimRaf = 0;
    }
    shelfVel = 0;
    wheelFollowing = false;
    shelf.classList.remove("dragging");
    if (current >= 0) showNow(true);
  }

  function isShelfMovingNow() {
    return shelfAnimRaf !== 0 && (Math.abs(shelfVel) > 0.035 || Math.abs(shelfX - shelfTargetX) > 2.5);
  }

  function setShelfX(x, silentHaptic = false) {
    shelfX = x;
    if (shelfTrack) {
      shelfTrack.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0)`;
    }
    fan(silentHaptic);
    kickShelfLean();
  }

  /**
   * Critically-damped harmonic spring: u'' + 2*w*u' + w^2*u = 0
   * Zero overshoot oscillation; settles smoothly in ~0.32–0.45s like iOS UIScrollView bounce-back.
   */
  function springShelfTo(destX, initVelPxPerMs = 0, omega = 14.5, onDone) {
    stopShelfAnimation();
    shelfTargetX = destX;
    const u0 = shelfX - destX;
    const v0s = initVelPxPerMs * 1000; // px/s
    if (reduceMotion || (Math.abs(u0) < 0.35 && Math.abs(v0s) < 8)) {
      setShelfX(destX, true);
      onDone?.();
      return;
    }
    const t0 = performance.now();
    const step = (nowTs) => {
      const ts = Math.min(2, Math.max(0, (nowTs - t0) / 1000));
      const expTerm = Math.exp(-omega * ts);
      const c2 = v0s + omega * u0;
      const u = (u0 + c2 * ts) * expTerm;
      const vs = (v0s - omega * c2 * ts) * expTerm;
      shelfVel = vs / 1000;

      if (Math.abs(u) < 0.25 && Math.abs(vs) < 6) {
        shelfAnimRaf = 0;
        shelfVel = 0;
        setShelfX(destX, true);
        onDone?.();
      } else {
        setShelfX(destX + u);
        shelfAnimRaf = requestAnimationFrame(step);
      }
    };
    shelfVel = initVelPxPerMs;
    shelfAnimRaf = requestAnimationFrame(step);
  }

  /**
   * Apple UIScrollView release physics:
   * - DecelerationRate.normal = 0.998/ms => projectedEnd = x + v * 0.998 / 0.002
   * - If projectedEnd stays in bounds: adjusts targetContentOffset to nearest spine
   *   and glides along exact 0.998^t curve to a gentle stop.
   * - If projectedEnd crosses either shelf end: decelerates to the edge at 0.998^dt,
   *   stretches into rubber-band proportional to impact speed, and bounces back
   *   via critically-damped spring with zero oscillation.
   */
  function startShelfMomentum(rawVelPxPerMs, startSlotHint = current) {
    stopShelfAnimation();
    const maxX = targetXForSlot(0);
    const minBookX = targetXForSlot(Math.max(0, books.length - 1));
    const ghostX = targetXForSlot(slots.length - 1);

    // Clamp extreme synthetic velocity spikes
    const v0 = Math.max(-4.5, Math.min(4.5, rawVelPxPerMs));

    if (reduceMotion) {
      const idx = nearestSlotAt(shelfX, Math.max(0, books.length - 1));
      setShelfX(targetXForSlot(idx), true);
      return;
    }

    // 1. Released while already stretched past left or right shelf end -> bounce back immediately
    if (shelfX > maxX + 0.5) {
      const vInit = v0 > 0 ? v0 * RUBBER_C : v0;
      springShelfTo(maxX, vInit, 13.5);
      return;
    }
    if (shelfX < minBookX - 0.5) {
      // Allow resting on '+ next book' ghost spine ONLY on a slow deliberate release right on it
      if (Math.abs(v0) < 0.08 && Math.abs(shelfX - ghostX) < 26) {
        springShelfTo(ghostX, v0, 16);
        return;
      }
      const vInit = v0 < 0 ? v0 * RUBBER_C : v0;
      springShelfTo(minBookX, vInit, 13.5);
      return;
    }

    // 2. Stationary / very slow release -> critically-damped settle to nearest spine
    if (Math.abs(v0) < 0.08) {
      const idx = nearestSlotAt(shelfX, Math.max(0, books.length - 1));
      springShelfTo(targetXForSlot(idx), v0, 16.5);
      return;
    }

    // 3. UIScrollView exponential momentum (rate = 0.998 per ms)
    const projectedX = shelfX + v0 * DECEL_COEFF;

    // 3A. Momentum will hit left or right end -> free 0.998^dt glide into edge + spring bounce-back!
    if (projectedX > maxX + 4 || projectedX < minBookX - 4) {
      const bound = projectedX > maxX ? maxX : minBookX;
      shelfTargetX = bound;
      let curX = shelfX;
      let curV = v0;
      let prevTs = performance.now();

      const stepEdgeGlide = (nowTs) => {
        const dt = Math.min(48, Math.max(1, nowTs - prevTs));
        prevTs = nowTs;
        const decay = Math.pow(DECEL_RATE, dt);
        const stepDist = curV * ((1 - decay) / NEG_LN_DECEL);
        const nextX = curX + stepDist;
        const nextV = curV * decay;

        const hitLeft = bound === maxX && nextX >= maxX;
        const hitRight = bound === minBookX && nextX <= minBookX;

        if (hitLeft || hitRight) {
          setShelfX(bound);
          // Hand off remaining impact velocity into Apple rubber-band critically-damped spring
          const vImpact = nextV * RUBBER_C;
          springShelfTo(bound, vImpact, 13.5);
          return;
        }

        if (Math.abs(nextV) < 0.02) {
          shelfAnimRaf = 0;
          const idx = nearestSlotAt(nextX, Math.max(0, books.length - 1));
          springShelfTo(targetXForSlot(idx), nextV, 16);
          return;
        }

        curX = nextX;
        curV = nextV;
        shelfVel = curV;
        setShelfX(curX);
        shelfAnimRaf = requestAnimationFrame(stepEdgeGlide);
      };

      shelfVel = v0;
      shelfAnimRaf = requestAnimationFrame(stepEdgeGlide);
      return;
    }

    // 3B. Projected rest is within shelf bounds -> targetContentOffset alignment to nearest spine
    let snapIdx = nearestSlotAt(projectedX, Math.max(0, books.length - 1));
    if (snapIdx === startSlotHint && Math.abs(v0) >= 0.2) {
      // v0 < 0 (finger moved left) -> next spine (+1); v0 > 0 (finger moved right) -> previous spine (-1)
      snapIdx = Math.max(0, Math.min(books.length - 1, startSlotHint + (v0 < 0 ? 1 : -1)));
    }
    const destX = targetXForSlot(snapIdx);
    const startX0 = shelfX;
    const totalDelta = destX - startX0;
    shelfTargetX = destX;

    if (Math.abs(totalDelta) < 0.5) {
      setShelfX(destX, true);
      return;
    }

    // Match the release velocity so the glide into the snapped spine has no speed jump
    // (the snap target can differ from the free projection, which used to cause a lurch).
    const kMatch = v0 / totalDelta;
    const k = kMatch > 0 ? Math.max(0.0016, Math.min(0.006, kMatch)) : NEG_LN_DECEL;
    const t0 = performance.now();
    const stepGlide = (nowTs) => {
      const elapsed = Math.max(0, nowTs - t0);
      const decay = Math.exp(-k * elapsed);
      const x = destX - totalDelta * decay;
      const rem = destX - x;
      shelfVel = rem * k;

      if (Math.abs(rem) < 0.35) {
        shelfAnimRaf = 0;
        shelfVel = 0;
        setShelfX(destX, true);
      } else if (elapsed > 2600) {
        shelfAnimRaf = 0;
        springShelfTo(destX, shelfVel, 16);
      } else {
        setShelfX(x);
        shelfAnimRaf = requestAnimationFrame(stepGlide);
      }
    };

    shelfVel = totalDelta * k;
    shelfAnimRaf = requestAnimationFrame(stepGlide);
  }

  function centerOn(i, instant) {
    if (!slots.length) return;
    if (!slotCenters.length) measureSlots();
    const clamped = Math.max(0, Math.min(slots.length - 1, i));
    const dest = targetXForSlot(clamped);
    if (instant || reduceMotion) {
      stopShelfAnimation();
      shelfTargetX = dest;
      setShelfX(dest, true);
    } else {
      springShelfTo(dest, 0, 15.5);
    }
  }

  function fan(silentHaptic = false) {
    if (!slots.length || !slotCenters.length) return;
    const w = cachedShelfWidth || 390;
    const mid = focusForShelfX(shelfX);
    // Capped so wide shelves turn their spines as much as a phone does; with the focus centred,
    // a wider normaliser let the perspective cancel the turn and the covers vanished.
    const denom = Math.max(220, Math.min(w * 0.42, 320));
    const { d: persp, oy, cull } = perspFor();
    // Vanishing point: the shelf centre, or the fold on a spanned Duo.
    const vpX = shelfBend ? shelfBend.foldX : w / 2;
    // Unfold / fold accordion (motion.js, v35): per-spine compression around the fold line.
    const acc = reduceMotion ? null : window.TreeBookMotion?.accordion?.();
    const accX = shelfBend && !shelfBend.spanned ? shelfBend.foldX : w / 2;
    const accReach = Math.max(180, w * 0.5);
    let accMax = 0;
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < slots.length; i++) {
      const off = shelfX + slotCenters[i] - mid;
      const d = Math.abs(off);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
      const screenX = shelfX + slotCenters[i];
      // Well off-screen: hide the spine so it is not composited at all.
      const reach = acc ? cull + w : cull; // the accordion pulls far spines in to the fold
      const away = screenX < -reach || screenX > w + reach;
      if (away) {
        if (slotParked[i] !== 3) {
          slotParked[i] = 3;
          slots[i].style.visibility = "hidden";
        }
        continue;
      }
      if (slotParked[i] === 3) slots[i].style.visibility = "";
      slotParked[i] = 0;
      const rawN = off / denom;
      const c = Math.max(-1.6, Math.min(1.6, rawN));
      let ang = -c * 32;
      let z = -Math.abs(c) * 70;
      // Smooth C1 cosine bell lift around center — zero step jump, no CSS transition needed
      const lift = d < 52 ? -7 * (1 + Math.cos(d * 0.06041524)) : 0;
      if (shelfBend && shelfBend.s > 0) {
        // Folded: near the fold each half of the shelf yaws toward it (a V, like the reference's
        // folded crate) and recedes in depth; away from it the normal fan. s scales it with the
        // fold angle. On an unfolded iPhone the focused book stands forward out of the V.
        const s = shelfBend.s;
        const hx = screenX - shelfBend.foldX;
        const near = Math.max(0, 1 - Math.abs(hx) / shelfBend.reach) * s;
        const [yawMax, depth] = shelfBend.spanned ? [24, 150] : [36, 210];
        ang = ang * (1 - near) + -Math.tanh(hx / 60) * yawMax * near;
        z = z * (1 - near) - depth * Math.pow(near, 1.4);
        if (!shelfBend.spanned) z += 90 * s * Math.max(0, 1 - d / 90);
      }
      if (reduceMotion) {
        ang = 0;
        z = 0;
      } else {
        ang += shelfYawKick * (1 - 0.35 * Math.min(1, Math.abs(c)));
      }
      // Unfolded iPhone: while the fold closes the books pack in toward it (the reference's crate
      // is tight when folded and spreads out as it opens). Transform only, no re-layout.
      let pack = shelfBend && !shelfBend.spanned && !reduceMotion ? -(screenX - shelfBend.foldX) * 0.16 * shelfBend.s : 0;
      if (acc) {
        // Folded paper: the books are pulled in to the fold line, overlap, and turn alternately
        // left/right (a zig-zag), recede, and fan back out (c < 0 = the soft overshoot).
        const ax = screenX - accX;
        const k = acc.at(Math.abs(ax) / accReach);
        if (k > accMax) accMax = k;
        const kp = Math.max(-0.12, k);
        const alt = i % 2 ? 1 : -1;
        pack += -ax * 0.72 * kp;
        ang = ang * (1 - Math.min(1, Math.abs(kp))) + alt * 68 * kp - Math.tanh(ax / 80) * 18 * Math.max(0, kp);
        z += -170 * Math.max(0, kp) - 40 * Math.abs(Math.min(0, kp));
      }
      const lean = reduceMotion ? 0 : shelfLean;
      const dx = (vpX - screenX).toFixed(1);
      const pre = reduceMotion ? "" : `translate(${dx}px, ${oy.toFixed(1)}px) perspective(${persp}px) translate(${-dx}px, ${(-oy).toFixed(1)}px) `;
      slotBtns[i].style.transform =
        pre +
        `translate3d(${pack.toFixed(1)}px, ${lift.toFixed(2)}px, ${z.toFixed(1)}px) rotateY(${ang.toFixed(2)}deg)` +
        (lean ? ` rotateZ(${lean.toFixed(2)}deg)` : "");
      if (!lite3d) {
        const shade = Math.min(0.42, Math.abs(Math.sin((ang * Math.PI) / 180)) * 0.5).toFixed(2);
        const bs = slotBtns[i].style;
        if (bs.getPropertyValue("--tbm-shade") !== shade) bs.setProperty("--tbm-shade", shade);
      }
      // Painter's order (no shared 3D sort). Seen from the vanishing point, each book shows
      // either its right side (cover) or its left side (back); that side runs back in depth
      // under the neighbour on that side, so the neighbour must paint on top of it. Right side
      // visible when the rotated +x normal (cos, -sin) faces the eye at (vpX, +persp).
      const rad = (ang * Math.PI) / 180;
      const rightSide = Math.cos(rad) * (vpX - screenX) - Math.sin(rad) * (persp - z) > 0;
      const zIdx = Math.round(1000 + (rightSide ? screenX : -screenX) / 8);
      if (slotLastZ[i] !== zIdx) {
        slotLastZ[i] = zIdx;
        slots[i].style.zIndex = String(zIdx);
      }
    }
    const wrapEl = shelf.parentElement;
    if (acc) {
      wrapEl?.classList.add("tbm-fold-cont", "tbm-acc");
      wrapEl?.style.setProperty("--tbm-fold-x", accX.toFixed(1) + "px");
      wrapEl?.style.setProperty("--tbm-fold-s", Math.min(1, Math.max(0, accMax) * 1.2).toFixed(3));
    } else if (wrapEl?.classList.contains("tbm-acc")) {
      wrapEl.classList.remove("tbm-acc");
      applyFoldState(window.TreeBookMotion?.foldState?.());
    }
    if (best !== current) {
      const hadPrev = current >= 0;
      current = best;
      showNow();
      if (hadPrev && !silentHaptic) haptic("tick");
    } else if (
      now.classList.contains("gliding") &&
      Math.abs(shelfVel) <= 0.22 &&
      Math.abs(instantDragSpeed) <= 0.3
    ) {
      showNow(true);
    }
  }

  const nowTitleEl = $("#now-title");
  const nowAuthorEl = $("#now-author");
  let displayedCaptionIdx = -2;
  let instantDragSpeed = 0;

  function renderCaption(idx) {
    displayedCaptionIdx = idx;
    const b = books[idx];
    nowTitleEl.textContent = b ? bottleTitle(b, idx) : "Scan a bottle";
    nowAuthorEl.textContent = b ? bottleSub(b) : "Tap to open the scanner";
  }

  function showNow(forceImmediate = false) {
    const fast =
      !forceImmediate &&
      !reduceMotion &&
      (Math.abs(shelfVel) > 0.24 || Math.abs(instantDragSpeed) > 0.36);
    if (fast) {
      now.classList.add("gliding");
      return;
    }
    const wasGliding = now.classList.contains("gliding");
    now.classList.remove("gliding");
    if (displayedCaptionIdx !== current || wasGliding || forceImmediate) {
      renderCaption(current);
    }
  }

  /* ---- Spine taps (v35). The shelf decides taps itself from pointerdown/up instead of waiting
     for the browser's click: on iOS the spine under the finger is a 3D-transformed button whose
     press state (scale/translate) and the shelf's own movement could shift it between down and
     up, and the click was then swallowed or retargeted ("the spine reacts but doesn't open").
     A tap = moved < 10px, held < 600ms, not a horizontal drag, not a catch of a fast glide.
     The spine is resolved by hit testing at the release point, with a few px of slop around
     each spine's on-screen rect. A real fling (>= 250px/s and still >= 72px, about a spine and
     its gap, from where it will rest) + tap = stop only, as in iOS scroll views; a slow glide or
     a snap settling into a slot (keyboard/arrow glides, the snap after a drag) = stop and open. ---- */
  // After acting on pointerup, the browser's synthesized click for the same tap arrives later
  // and would hit whatever now sits under the finger (the book view, the promo's controls).
  function swallowTrailingClick(x, y) {
    const t0 = performance.now();
    const swallow = (ev) => {
      if (performance.now() - t0 < 700 && Math.hypot(ev.clientX - x, ev.clientY - y) < 24) {
        ev.stopPropagation();
        ev.preventDefault();
      }
    };
    document.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => document.removeEventListener("click", swallow, { capture: true }), 700);
  }
  const TAP_SLOP = 10, TAP_MS = 600, TAP_GLIDE_MAX = 250, TAP_SETTLE_PX = 72, TAP_HIT_SLOP = 8;
  let spineTapAt = 0;
  let spineTapBtn = null;
  function spineAt(x, y) {
    for (const el of document.elementsFromPoint(x, y)) {
      const b = el.closest?.(".slot > .book3d");
      if (b && shelf.contains(b)) return b;
      if (el === shelf) break;
    }
    let best = null, bestD = Infinity;
    for (const slot of slots) {
      if (slot.classList.contains("is-filtered-out") || slot.style.visibility === "hidden") continue;
      const b = slot.firstElementChild;
      const r = (b.querySelector(".spine-face") || b).getBoundingClientRect();
      if (!r.width) continue;
      if (x < r.left - TAP_HIT_SLOP || x > r.right + TAP_HIT_SLOP || y < r.top - TAP_HIT_SLOP * 2 || y > r.bottom + TAP_HIT_SLOP * 2) continue;
      const d = Math.abs(x - (r.left + r.right) / 2);
      if (d < bestD) { bestD = d; best = b; }
    }
    return best;
  }
  function spineTap(press, e) {
    const moved = Math.hypot(e.clientX - press.x, e.clientY - press.y);
    if (press.fast || moved >= TAP_SLOP || performance.now() - press.t > TAP_MS) return false;
    if (openIdx >= 0 && !detail.classList.contains("tbm-busy")) return false;
    // Where the finger came down decides (the shelf was stopped then); the release point is the fallback.
    const b = spineAt(press.x, press.y) || spineAt(e.clientX, e.clientY);
    if (!b) return false;
    spineTapAt = performance.now();
    spineTapBtn = b;
    // The browser's own click for this tap may follow; it must not land on the book view.
    swallowTrailingClick(e.clientX, e.clientY);
    shelfDidDrag = false;
    caughtMovingShelf = false;
    if (b.closest(".slot.ghost")) { ghostTap(); return true; }
    const i = +b.dataset.i;
    if (!Number.isFinite(i)) return false;
    open(i, b);
    return true;
  }

  /* -------------- Shelf Pointer Gestures, Momentum & Snap ------------- */
  let shelfGesturesWired = false;
  function wireShelfGestures() {
    if (shelfGesturesWired) return;
    shelfGesturesWired = true;

    let wheelSnapTimer = 0;
    let wheelUnconstrainedX = null;
    // Mouse-wheel notches jump ~100px at a time; ease toward the wheel target instead of
    // stepping so the shelf glides. Trackpads (small pixel deltas) still track 1:1.
    let wheelGoal = 0;
    const followWheel = () => {
      if (wheelFollowing) return;
      stopShelfAnimation();
      wheelFollowing = true;
      let prev = performance.now();
      const step = (ts) => {
        const dt = Math.max(1, Math.min(48, ts - prev));
        prev = ts;
        const rem = wheelGoal - shelfX;
        if (Math.abs(rem) < 0.4) {
          shelfAnimRaf = 0;
          wheelFollowing = false;
          setShelfX(wheelGoal);
          return;
        }
        setShelfX(shelfX + rem * (1 - Math.exp(-dt / 60)));
        shelfAnimRaf = requestAnimationFrame(step);
      };
      shelfAnimRaf = requestAnimationFrame(step);
    };
    shelf.addEventListener("wheel", (e) => {
      if (!slotCenters.length) return;
      if (!wheelFollowing) stopShelfAnimation();
      const rawDelta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      const delta = e.deltaMode === 1 ? rawDelta * 16 : e.deltaMode === 2 ? rawDelta * (cachedShelfWidth || 390) : rawDelta;
      const notch = e.deltaMode !== 0 || Math.abs(delta) >= 40;
      e.preventDefault();
      const maxX = targetXForSlot(0);
      const minX = targetXForSlot(Math.max(0, books.length - 1));
      const dim = cachedShelfWidth || 390;

      if (wheelUnconstrainedX === null) {
        wheelUnconstrainedX =
          shelfX > maxX
            ? maxX + invRubberBand(shelfX - maxX, dim)
            : shelfX < minX
              ? minX - invRubberBand(minX - shelfX, dim)
              : shelfX;
      }
      wheelUnconstrainedX -= delta;
      const nextX =
        wheelUnconstrainedX > maxX
          ? maxX + rubberBand(wheelUnconstrainedX - maxX, dim)
          : wheelUnconstrainedX < minX
            ? minX - rubberBand(minX - wheelUnconstrainedX, dim)
            : wheelUnconstrainedX;
      if ((notch || wheelFollowing) && !reduceMotion) {
        wheelGoal = nextX;
        followWheel();
      } else {
        setShelfX(nextX);
      }

      clearTimeout(wheelSnapTimer);
      const settleWheel = () => {
        if (wheelFollowing) {
          wheelSnapTimer = setTimeout(settleWheel, 50);
          return;
        }
        wheelUnconstrainedX = null;
        startShelfMomentum(0, current);
      };
      wheelSnapTimer = setTimeout(settleWheel, 115);
    }, { passive: false });

    shelf.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight") {
        centerOn(Math.min(current + 1, slots.length - 1));
        e.preventDefault();
      } else if (e.key === "ArrowLeft") {
        centerOn(Math.max(current - 1, 0));
        e.preventDefault();
      } else if (e.key === "Home") {
        centerOn(0);
        e.preventDefault();
      } else if (e.key === "End") {
        centerOn(Math.max(0, books.length - 1));
        e.preventDefault();
      } else if ((e.key === "Enter" || e.key === " ") && e.target === shelf && current < books.length) {
        open(current, slots[current].querySelector("button"), { keyboardFocus: true });
        e.preventDefault();
      }
    });

    let pId = null;
    let startX = 0;
    let startY = 0;
    let lastX = 0;
    let lastY = 0;
    let startUnconstrainedX = 0;
    let startSlot = 0;
    let axis = ""; // "" | "x" | "y"
    let samples = [];
    let tap = null; // the current press, for tap detection (pointerup), see spineTap()

    shelf.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      if (!slotCenters.length) measureSlots();

      // Tap-to-stop: a tap during a fast glide only stops the shelf (as iOS scroll views do).
      // v35: a slow glide or the snap settling into place is not a catch: the tap still opens
      // the spine under the finger (Pete: "any light tap anywhere on a spine should open it").
      const wasMoving = isShelfMovingNow();
      const speed = Math.abs(shelfVel) * 1000; // px/s
      const fastCatch = wasMoving && speed >= TAP_GLIDE_MAX && (Math.abs(shelfX - shelfTargetX) >= TAP_SETTLE_PX || speed >= 900);
      stopShelfAnimation();
      if (fastCatch) {
        caughtMovingShelf = true;
        lastShelfCatchAt = performance.now();
      }
      tap = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), fast: fastCatch, glide: wasMoving && !fastCatch };
      // v36: start decoding the touched book's cover now, so the open animation never flies a blank
      if (!fastCatch) {
        const pb = spineAt(e.clientX, e.clientY);
        const pbook = pb && books[+pb.dataset.i];
        if (pbook?.cover) window.TreeBookMotion?.preloadCover?.(pbook.cover);
      }

      const maxX = targetXForSlot(0);
      const minX = targetXForSlot(Math.max(0, books.length - 1));
      const dim = cachedShelfWidth || 390;

      pId = e.pointerId;
      startX = lastX = e.clientX;
      startY = lastY = e.clientY;
      // Invert rubber-band if caught while stretched so continuing drag has 0px jump
      startUnconstrainedX =
        shelfX > maxX
          ? maxX + invRubberBand(shelfX - maxX, dim)
          : shelfX < minX
            ? minX - invRubberBand(minX - shelfX, dim)
            : shelfX;
      startSlot = nearestSlotAt(shelfX, Math.max(0, books.length - 1));
      axis = "";
      samples = [{ x: e.clientX, t: performance.now() }];
    });

    // Prevent vertical page rubber-band on the fixed single-screen shelf —
    // but never steal horizontal pans that begin in the category chip row / search.
    let shelfChromeTouch = false;
    const isShelfChromeTouch = (t) =>
      Boolean(t?.closest?.("#cat-chips, #shelf-search, .shelf-tools, .cat-chips-wrap"));
    appShell?.addEventListener(
      "touchstart",
      (e) => {
        shelfChromeTouch = isShelfChromeTouch(e.target);
      },
      { passive: true }
    );
    const clearShelfChromeTouch = () => {
      shelfChromeTouch = false;
    };
    appShell?.addEventListener("touchend", clearShelfChromeTouch, { passive: true });
    appShell?.addEventListener("touchcancel", clearShelfChromeTouch, { passive: true });
    appShell?.addEventListener(
      "touchmove",
      (e) => {
        if (openIdx >= 0 || e.touches.length !== 1 || !e.cancelable) return;
        if (shelfChromeTouch || isShelfChromeTouch(e.target)) return;
        e.preventDefault();
      },
      { passive: false }
    );

    // Explicitly lock horizontal touch drag on iOS WebKit so UIScrollView never steals or cancels it
    shelf.addEventListener("touchmove", (e) => {
      if (e.touches.length !== 1) return;
      if (axis === "x") {
        if (e.cancelable) e.preventDefault();
        return;
      }
      if (axis === "" && pId !== null) {
        const dx = e.touches[0].clientX - startX;
        const dy = e.touches[0].clientY - startY;
        if (Math.abs(dx) > 6 && Math.abs(dx) >= Math.abs(dy) * 0.85) {
          if (e.cancelable) e.preventDefault();
        }
      }
    }, { passive: false });

    shelf.addEventListener("pointermove", (e) => {
      if (e.pointerId !== pId) return;
      lastX = e.clientX;
      lastY = e.clientY;
      const dx = lastX - startX;
      const dy = lastY - startY;

      if (axis === "") {
        if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx) * 1.15) {
          axis = "y";
          pId = null;
          shelfDidDrag = false;
          caughtMovingShelf = false;
          startShelfMomentum(0, current);
          return;
        }
        if (Math.abs(dx) > 6 && Math.abs(dx) >= Math.abs(dy) * 0.85) {
          axis = "x";
          shelfDidDrag = true;
          shelf.classList.add("dragging");
          try { shelf.setPointerCapture(e.pointerId); } catch {}
        } else {
          return;
        }
      }

      if (axis !== "x") return;

      const maxX = targetXForSlot(0);
      const minX = targetXForSlot(Math.max(0, books.length - 1));
      const dim = cachedShelfWidth || 390;
      const rawX = startUnconstrainedX + dx;
      const t = performance.now();
      if (samples.length >= 1) {
        const prevS = samples[samples.length - 1];
        const dtMove = Math.max(1, t - prevS.t);
        instantDragSpeed = (lastX - prevS.x) / dtMove;
      }
      // 1:1 finger tracking inside bounds; Apple f(x) = (1 - 1/(x*c/d + 1))*d rubber-band outside bounds
      const nextX =
        rawX > maxX
          ? maxX + rubberBand(rawX - maxX, dim)
          : rawX < minX
            ? minX - rubberBand(minX - rawX, dim)
            : rawX;
      setShelfX(nextX);

      if (samples.length >= 2) {
        const prev = samples[samples.length - 1];
        const prevDir = prev.x - samples[samples.length - 2].x;
        const curDir = lastX - prev.x;
        if (Math.abs(curDir) > 4 && prevDir * curDir < 0) {
          samples = [prev];
        }
      }
      samples.push({ x: lastX, t });
      while (samples.length > 1 && t - samples[0].t > 95) {
        samples.shift();
      }
    });

    const finishShelfDrag = (e) => {
      const press = tap && tap.id === e.pointerId ? tap : null;
      if (press) tap = null;
      if (e.pointerId !== pId) return;
      const wasX = axis === "x";
      if (!wasX && press && e.type === "pointerup" && spineTap(press, e)) {
        pId = null;
        axis = "";
        shelf.classList.remove("dragging");
        return;
      }
      const wasCatch = caughtMovingShelf;
      pId = null;
      axis = "";
      instantDragSpeed = 0;
      shelf.classList.remove("dragging");

      if (!wasX) {
        if (press?.glide) startShelfMomentum(0, current);
        if (wasCatch) {
          lastShelfCatchAt = performance.now();
          setTimeout(() => { caughtMovingShelf = false; }, 120);
          startShelfMomentum(0, current);
        }
        shelfDidDrag = false;
        return;
      }

      lastShelfDragAt = performance.now();
      setTimeout(() => {
        shelfDidDrag = false;
        caughtMovingShelf = false;
      }, 90);

      // On pointercancel (e.g. iOS system gesture), clientX is 0 — settle cleanly with zero velocity
      if (e.type === "pointercancel") {
        startShelfMomentum(0, current);
        return;
      }

      if (Number.isFinite(e.clientX) && (e.clientX !== 0 || Math.abs(lastX) < 30)) {
        lastX = e.clientX;
      }

      const tNow = performance.now();
      while (samples.length > 0 && tNow - samples[0].t > 95) {
        samples.shift();
      }

      // Compute velocity from last ~50–100ms of pointer samples (px/ms)
      let vx = 0;
      if (samples.length >= 1) {
        const dt = tNow - samples[0].t;
        if (dt >= 6 && dt <= 115) {
          vx = (lastX - samples[0].x) / dt;
        }
      }

      const dx = lastX - startX;
      if (Math.abs(dx) > 16 && vx !== 0 && Math.sign(vx) !== Math.sign(dx)) {
        vx = 0;
      }

      startShelfMomentum(vx, startSlot);
    };

    shelf.addEventListener("pointerup", finishShelfDrag);
    shelf.addEventListener("pointercancel", finishShelfDrag);
  }
  wireShelfGestures();

  let resizeRaf = 0;
  const handleViewportResize = () => {
    cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => {
      const keep = openIdx >= 0 ? openIdx : Math.max(0, current);
      sizeSpines();
      measureSlots();
      if (slots.length) centerOn(keep, true);
    });
  };
  addEventListener("resize", handleViewportResize);
  addEventListener("orientationchange", handleViewportResize);
  // The measured size changes late on iOS (and without a resize event when only --app-h moves).
  window.TreeBookMotion?.onViewportChange?.(handleViewportResize);
  window.TreeBookMotion?.onViewportSettle?.(handleViewportResize);
  // Slot margins (vw-based) and filter collapses animate for ~.28s, so a measure taken during
  // the transition leaves the focused spine a few px off centre. Re-measure when they finish.
  let slotSettleRaf = 0;
  shelf.addEventListener("transitionend", (e) => {
    if (!e.target.classList?.contains("slot") || !/^(margin|max-width)/.test(e.propertyName)) return;
    cancelAnimationFrame(slotSettleRaf);
    slotSettleRaf = requestAnimationFrame(() => {
      if (!slots.length || shelf.classList.contains("dragging")) return;
      measureSlots();
      const keep = openIdx >= 0 ? openIdx : current;
      if (keep < 0) return;
      if (shelfAnimRaf) centerOn(keep);
      else centerOn(keep, true);
    });
  });
  // Spanning / unspanning a foldable: re-measure so the shelf bends (or straightens) live.
  window.TreeBookMotion?.onPostureChange(handleViewportResize);
  // Fold angle (spring while folding / unfolding, posture, or ?foldangle): re-bend every frame.
  window.TreeBookMotion?.onFoldChange?.((st) => {
    if (!slots.length || !slotCenters.length) return;
    applyFoldState(st);
    fan(true);
  });
  // Re-fit the spines whenever the shelf's own box changes (fonts loading, chips wrapping,
  // keyboard, search results) so they always fill the space between the chips and the title.
  if (typeof ResizeObserver !== "undefined") {
    let lastShelfBox = "";
    new ResizeObserver(() => {
      const key = shelf.clientWidth + "x" + shelf.clientHeight;
      if (key === lastShelfBox) return;
      lastShelfBox = key;
      handleViewportResize();
    }).observe(shelf);
  }
  /* --------------------------- Bottle shelf ---------------------------- */
  const fmtDate = (ts) => {
    try {
      return new Date(ts).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
    } catch { return ""; }
  };
  function bottleTitle(b, i) { return b.name || "Bottle " + (i + 1); }
  function bottleSub(b) { return [b.kind, (b.quick ? "Added " : "Scanned ") + fmtDate(b.createdAt)].filter(Boolean).join(" · "); }

  function tapAllowed(e) {
    const nowTs = performance.now();
    if (nowTs - spineTapAt < 700 && e.currentTarget === spineTapBtn) return false; // the tap already acted
    return !(shelfDidDrag || caughtMovingShelf || nowTs - lastShelfDragAt < 240 || nowTs - lastShelfCatchAt < 340);
  }

  function buildShelf(opts = {}) {
    shelf.innerHTML = "";
    bottleUrls.forEach((u) => u && URL.revokeObjectURL(u));
    bottleUrls = [];
    const track = document.createElement("div");
    track.className = "shelf-track";
    track.id = "shelf-track";

    books.forEach((b, i) => {
      const url = b.cut ? URL.createObjectURL(b.cut) : "";
      bottleUrls.push(url);
      const ar = Math.max(0.15, Math.min(0.8, b.ar || 0.33));
      const slot = document.createElement("div");
      slot.className = "slot bottle-slot";
      slot.setAttribute("role", "listitem");
      slot.innerHTML = `
        <button class="book3d bottle" type="button" style="--img:url('${url}')" data-ar="${ar.toFixed(4)}" data-i="${i}"
          aria-label="Open ${esc(bottleTitle(b, i))}, ${esc(bottleSub(b))}">
          <span class="face spine-face" aria-hidden="true"><img src="${url}" alt="" draggable="false"></span>
          <span class="bottle-shadow" aria-hidden="true"></span>
        </button>`;
      slot.querySelector("button").addEventListener("click", (e) => {
        if (tapAllowed(e)) open(i, e.currentTarget);
      });
      track.appendChild(slot);
    });

    const ghost = document.createElement("div");
    ghost.className = "slot ghost";
    ghost.setAttribute("role", "listitem");
    ghost.innerHTML = `<button class="book3d bottle-ghost" type="button" style="--w:46px" data-sw="46" aria-label="Scan a bottle">
        <span class="face spine-face" aria-hidden="true"><span class="plus">+</span><span class="spine-author">scan a bottle</span></span></button>`;
    ghost.querySelector("button").addEventListener("click", (e) => {
      if (tapAllowed(e)) ghostTap();
    });
    track.appendChild(ghost);
    shelf.appendChild(track);
    shelfTrack = track;
    slots = $$(".slot", track);
    slotBtns = slots.map((s) => s.firstElementChild);
    slotLastZ = new Array(slots.length).fill(-1);
    slotParked = new Array(slots.length).fill(0);
    displayedCaptionIdx = -2;
    current = -1;

    sizeSpines();
    measureSlots();
    updateCount();

    const keep = opts.focus ?? Math.max(0, books.length - 1);
    centerOn(keep, true);
    showNow(true);
  }

  function updateCount() {
    const n = books.length;
    $("#count").textContent = n ? `${n} ${n === 1 ? "bottle" : "bottles"}` : "";
    $("#shelf-empty").hidden = n > 0;
  }

  function ghostTap() { openPick(); }

  function showCredit(b) {
    const el = $("#detail-credit");
    if (b.stock && b.stock.credit && b.stock.kept !== false) { el.textContent = b.stock.credit; el.hidden = false; }
    else if (b.drawn) { el.textContent = "A drawn bottle, as no picture of this bottle was found. Use Deep scan for a picture of your own."; el.hidden = false; }
    else el.hidden = true;
  }

  /* ---- one bottle, opened ---- */
  function open(i) {
    const b = books[i];
    if (!b) return;
    openIdx = i;
    centerOn(i);
    $("#detail-img").src = bottleUrls[i] || "";
    $("#detail-title").textContent = bottleTitle(b, i);
    $("#detail-sub").textContent = bottleSub(b);
    showCredit(b);
    showCutNote(b);
    showLabel(b);
    loadDetailTurn();
    showShare(b);
    refreshRec(i);
    detail.hidden = false;
    requestAnimationFrame(() => requestAnimationFrame(() => detail.classList.add("open")));
    haptic("light");
  }
  // Read the open bottle again from the phone's storage, so its label and photos are the saved ones and
  // not pictures that went stale when the cut-out saved the bottle again.
  function refreshRec(i) {
    const b = books[i];
    if (!b || !window.MMStore?.get) return Promise.resolve(b);
    return MMStore.get(b.id).then((r) => {
      if (!r || books[i] !== b) return books[i];
      books[i] = r;
      if (openIdx === i) { showLabel(r); showShare(r); }
      return r;
    }).catch(() => b);
  }
  function closeDetail() {
    if (openIdx < 0) return;
    openIdx = -1; closeView();
    detail.classList.remove("open");
    setTimeout(() => { if (openIdx < 0) detail.hidden = true; }, 280);
  }
  /* ---- sharing the photos a scan took (the whole bottle and the label close-up), through the phone's share sheet ---- */
  function scanFiles(b) {
    const out = [], stamp = new Date(b.createdAt || Date.now()).toISOString().slice(0, 16).replace(/[:T]/g, "-");
    const add = (blob, name) => { if (blob && blob.size) out.push(new File([blob], `maltmates-${stamp}-${name}.${/png/.test(blob.type) ? "png" : "jpg"}`, { type: blob.type || "image/jpeg" })); };
    add(b.src, "bottle"); add(b.label, "label"); add(b.cut, "cutout");
    for (const sd of b.sides || []) add(sd.src, sd.angle > 0 ? "from-left" : "from-right");
    return out;
  }
  function showShare(b) {
    const btn = $("#detail-share"); let ok = false;
    try { const f = b && scanFiles(b); ok = !!(f && f.length && navigator.canShare && navigator.canShare({ files: f })); } catch {}
    btn.hidden = !ok;
  }
  $("#detail-share").addEventListener("click", async () => {
    const b = books[openIdx]; if (!b) return;
    try { await navigator.share({ files: scanFiles(b), title: "Maltmates scan" }); } catch {}
  });

  /* ---- turning the bottle with a thumb (a bottle is round: its photo is wrapped round its own outline) ---- */
  const dImg = $("#detail-img"), dCan = $("#detail-turn"), dBtn = $("#detail-open");
  const turnOK = !!window.MMTurn && !!document.createElement("canvas").getContext;
  const showTurn = (can, btn) => (phi) => { const on = Math.abs(phi) > 0.003; can.classList.toggle("on", on); btn?.classList.toggle("turned", on); };
  const dTurn = turnOK ? MMTurn.attach(dCan, { maxH: 760, onAngle: showTurn(dCan, dBtn) }) : null;
  function placeOver(can, img) { can.style.left = img.offsetLeft + "px"; can.style.top = img.offsetTop + "px"; can.style.width = img.offsetWidth + "px"; can.style.height = img.offsetHeight + "px"; }
  // the side pictures the scan took, cut out (older bottles have none: the turn then uses the front alone)
  let sideUrls = [], openSides = [];
  function loadSides(b) {
    sideUrls.forEach((u) => URL.revokeObjectURL(u)); sideUrls = []; openSides = [];
    const list = ((b && b.sides) || []).filter((sd) => sd && sd.cut && typeof sd.angle === "number");
    return Promise.all(list.map((sd) => new Promise((res) => {
      const url = URL.createObjectURL(sd.cut); sideUrls.push(url);
      const im = new Image(); im.onload = () => res({ image: im, angle: sd.angle }); im.onerror = () => res(null); im.src = url;
    }))).then((a) => (openSides = a.filter(Boolean)));
  }
  function loadDetailTurn() {
    if (!dTurn) return;
    dTurn.reset(true); dCan.classList.remove("on"); dBtn.classList.remove("turned");
    const rec = books[openIdx], sidesP = loadSides(rec);
    const go = async () => {
      if (openIdx < 0 || !dImg.naturalWidth) return;
      const sides = await sidesP;
      if (books[openIdx] !== rec && books[openIdx]?.id !== rec?.id) return;
      try { if (!dTurn.load(dImg, sides)) return; } catch { return; }
      requestAnimationFrame(() => placeOver(dCan, dImg));
      // show the turn on its own the first few times, so it's plain it can be done
      const n = +(localStorage.getItem("mm-turn-shown") || 0);
      if (n < 4) { localStorage.setItem("mm-turn-shown", n + 1); setTimeout(() => { if (openIdx >= 0) dTurn.wiggle(); }, 350); }
    };
    dImg.onload = go;
    if (dImg.complete && dImg.naturalWidth) go();
  }
  let dSuppress = false;
  dBtn.addEventListener("pointerdown", (e) => { if (dTurn) dTurn.start(e.clientX, e.clientY); });
  $("#detail-back").addEventListener("click", () => {
    if (!dTurn || !dTurn.ready) return;
    const toBack = Math.abs(dTurn.angle) < 1.6;
    dTurn.turnTo(toBack ? Math.PI : 0);
    $("#detail-back").textContent = toBack ? "See the front" : "See the back";
  });
  dBtn.addEventListener("pointermove", (e) => { if (dTurn && dTurn.move(e.clientX, e.clientY)) { e.preventDefault(); dBtn.setPointerCapture?.(e.pointerId); } });
  const dEnd = () => { if (dTurn && dTurn.end()) dSuppress = true; };
  dBtn.addEventListener("pointerup", dEnd);
  dBtn.addEventListener("pointercancel", () => dTurn?.cancel());
  addEventListener("resize", () => { if (openIdx >= 0) placeOver(dCan, dImg); });

  /* ---- the bottle, close up: pinch or double-tap to zoom, tap the label to read it ---- */
  let labelUrl = "", openRec = null;
  function showLabel(b) {
    if (labelUrl) { URL.revokeObjectURL(labelUrl); labelUrl = ""; }
    openRec = b || null;
    if (b && b.label) labelUrl = URL.createObjectURL(b.label);
    $("#detail-tip").hidden = false;
    $("#detail-label").hidden = !labelUrl;
    $("#detail-label").textContent = b && b.labelStrip ? "Read the whole label" : "Read the label";
    // a deep scan has a picture of the back: a button turns the bottle round to it
    const back = !!(b && (b.sides || []).some((sd) => sd && Math.abs(sd.angle) > 2));
    $("#detail-back").hidden = !back || !dTurn; $("#detail-back").textContent = "See the back";
    $("#detail-tip").textContent = (window.MMTurn ? "Drag sideways to turn it. " : "") + "Tap the bottle to zoom in.";
  }
  // Where the label sits on the cut-out bottle, top to bottom: the crosshair's height during the scan.
  function labelBand(b) {
    const bx = b && b.box, kp = b && b.kp;
    let y = 0.55;
    if (bx && kp && bx.bot > bx.top) y = (kp.y - bx.top) / (bx.bot - bx.top);
    y = Math.min(0.85, Math.max(0.3, y));
    return [y - 0.17, y + 0.17];
  }
  const view = $("#bottleview"), stage = $("#view-stage"), vimg = $("#view-img");
  const Z = { s: 1, x: 0, y: 0, showing: "bottle", ptrs: new Map(), pinch: null, pan: null, tap: null, lastTap: 0, tapTimer: 0 };
  const vCan = $("#view-turn");
  const vTurn = turnOK ? MMTurn.attach(vCan, { maxH: 1250, onAngle: showTurn(vCan, stage) }) : null;
  function applyZ(anim) {
    view.classList.toggle("anim", !!anim);
    vimg.style.transform = `translate(${Z.x}px, ${Z.y}px) scale(${Z.s})`;
    if (vTurn) { placeOver(vCan, vimg); vCan.style.transform = vimg.style.transform; }
  }
  // keep the picture on screen: centred when smaller than the screen, no gaps at the edges when bigger
  function clampZ() {
    const w = vimg.offsetWidth * Z.s, h = vimg.offsetHeight * Z.s, vw2 = stage.clientWidth, vh2 = stage.clientHeight;
    const ox = (vw2 - vimg.offsetWidth) / 2, oy = (vh2 - vimg.offsetHeight) / 2;   // where the grid puts the picture
    const fit = (pos, size, room, off) => size <= room ? (room - size) / 2 - off : Math.min(-off, Math.max(room - size - off, pos));
    Z.x = fit(Z.x, w, vw2, ox); Z.y = fit(Z.y, h, vh2, oy);
  }
  function zoomAt(cx, cy, s2, anim) {
    const r = vimg.getBoundingClientRect(), ns = Math.min(8, Math.max(1, s2));
    // the point under the finger stays under the finger
    const px = (cx - r.left) / Z.s, py = (cy - r.top) / Z.s;
    Z.x += px * (Z.s - ns); Z.y += py * (Z.s - ns); Z.s = ns; clampZ(); applyZ(anim);
  }
  function resetZ() { Z.s = 1; Z.x = 0; Z.y = 0; applyZ(false); }
  // Size the picture to fit the space between the buttons and the hint, in pixels. (Left to CSS, iPhones
  // sometimes laid it out at its full size, so the view opened zoomed in on the neck.)
  function fitImg() {
    const nw = vimg.naturalWidth, nh = vimg.naturalHeight, sw = stage.clientWidth, sh = stage.clientHeight;
    if (!nw || !nh || !sw || !sh) return false;
    const k = Math.min(sw / nw, sh / nh);
    vimg.style.width = Math.round(nw * k) + "px"; vimg.style.height = Math.round(nh * k) + "px";
    return true;
  }
  let viewTry = 0;
  function showView(which, retry) {
    Z.showing = which;
    if (!retry) viewTry = 0;
    vimg.style.visibility = "hidden"; vimg.style.width = vimg.style.height = "";
    vimg.onerror = () => {
      if (Z.showing !== which || openIdx < 0) return;
      if (viewTry++ < 1) {   // a stale picture: read the bottle again and try once more
        refreshRec(openIdx).then((r) => {
          if (which === "bottle" && r && r.cut) { if (bottleUrls[openIdx]) URL.revokeObjectURL(bottleUrls[openIdx]); bottleUrls[openIdx] = URL.createObjectURL(r.cut); }
          showView(which, true);
        });
      } else $("#view-tip").textContent = "This picture didn't load. Close the bottle and open it again.";
    };
    vimg.src = which === "label" ? labelUrl : (bottleUrls[openIdx] || "");
    vimg.alt = which === "label" ? "The bottle's label, close up" : "The bottle";
    $("#view-back").hidden = which !== "label";
    $("#view-tip").textContent = which === "label" ? "Pinch or double-tap to zoom"
      : (vTurn ? "Drag sideways to turn it · " : "") + (labelUrl ? "tap the label to read it · pinch to zoom" : "pinch to zoom");
    if (vTurn) { vTurn.reset(true); vCan.classList.remove("on"); }
    const ready = () => {
      fitImg(); vimg.style.visibility = ""; resetZ();
      if (vTurn && which === "bottle") { try { vTurn.load(vimg, openSides); } catch {} placeOver(vCan, vimg); }
      // the whole label unrolled flat is long and thin: open it filling the height, so it can be read by dragging along it
      if (which === "label" && vimg.offsetHeight && stage.clientHeight / vimg.offsetHeight > 1.6) {
        const r = stage.getBoundingClientRect();
        zoomAt(r.left + r.width / 2, r.top + r.height / 2, Math.min(6, stage.clientHeight * 0.92 / vimg.offsetHeight), false);
        $("#view-tip").textContent = "Drag along the label to read it · pinch to zoom";
      }
    };
    resetZ(); vimg.onload = ready;
    if (vimg.complete && vimg.naturalWidth) ready();
  }
  function openView(which) { if (openIdx < 0) return; view.hidden = false; showView(which); haptic("light"); }
  addEventListener("resize", () => { if (!view.hidden && fitImg()) { resetZ(); if (vTurn) placeOver(vCan, vimg); } });
  function closeView() { view.hidden = true; }
  // a tap on the bottle's label band (when not zoomed in) shows the close-up of the label
  function tapAt(cx, cy) {
    if (Z.showing !== "bottle" || !labelUrl || Z.s > 1.05) return false;
    const r = vimg.getBoundingClientRect(), fy = (cy - r.top) / r.height, fx = (cx - r.left) / r.width;
    const [a, b] = labelBand(openRec);
    if (fx > 0.05 && fx < 0.95 && fy >= a && fy <= b) { showView("label"); return true; }
    return false;
  }
  $("#detail-open").addEventListener("click", (e) => {
    if (openIdx < 0) return;
    if (dSuppress) { dSuppress = false; return; }   // that was a turn, not a tap
    const r = $("#detail-img").getBoundingClientRect(), fy = (e.clientY - r.top) / r.height;
    const [a, b] = labelBand(openRec);
    openView(labelUrl && e.clientY && fy >= a && fy <= b ? "label" : "bottle");
  });
  stage.addEventListener("pointerdown", (e) => {
    stage.setPointerCapture?.(e.pointerId);
    Z.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (Z.ptrs.size === 1) {
      Z.tap = { x: e.clientX, y: e.clientY, t: performance.now() }; Z.pan = { x: e.clientX, y: e.clientY, zx: Z.x, zy: Z.y };
      if (vTurn && Z.showing === "bottle" && Z.s <= 1.05) vTurn.start(e.clientX, e.clientY);
    }
    if (Z.ptrs.size === 2) {
      if (vTurn) vTurn.cancel();   // zooming keeps the angle you turned to: the side pictures are as sharp as the front
      const [p, q] = [...Z.ptrs.values()];
      Z.pinch = { d: Math.hypot(p.x - q.x, p.y - q.y) || 1, s: Z.s }; Z.tap = null; Z.pan = null;
    }
  });
  stage.addEventListener("pointermove", (e) => {
    if (!Z.ptrs.has(e.pointerId)) return;
    Z.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (Z.tap && Math.hypot(e.clientX - Z.tap.x, e.clientY - Z.tap.y) > 10) Z.tap = null;
    if (vTurn && Z.ptrs.size === 1 && Z.s <= 1.05 && vTurn.move(e.clientX, e.clientY)) { Z.tap = null; return; }
    if (Z.pinch && Z.ptrs.size >= 2) {
      const [p, q] = [...Z.ptrs.values()];
      zoomAt((p.x + q.x) / 2, (p.y + q.y) / 2, Z.pinch.s * Math.hypot(p.x - q.x, p.y - q.y) / Z.pinch.d, false);
    } else if (Z.pan && Z.s > 1) {
      Z.x = Z.pan.zx + e.clientX - Z.pan.x; Z.y = Z.pan.zy + e.clientY - Z.pan.y; clampZ(); applyZ(false);
    }
  });
  const ptrEnd = (e) => {
    if (!Z.ptrs.has(e.pointerId)) return;
    Z.ptrs.delete(e.pointerId);
    if (Z.ptrs.size < 2) Z.pinch = null;
    if (Z.ptrs.size === 1) { const [p] = [...Z.ptrs.values()]; Z.pan = { x: p.x, y: p.y, zx: Z.x, zy: Z.y }; }
    if (Z.ptrs.size === 0) {
      Z.pan = null;
      if (vTurn) vTurn.end();
      if (Z.s < 1.05) resetZ();
      const tp = Z.tap; Z.tap = null;
      if (!tp || e.type === "pointercancel" || performance.now() - tp.t > 350) return;
      const t = performance.now();
      if (t - Z.lastTap < 300) {      // double tap: zoom in on that spot, or back out
        clearTimeout(Z.tapTimer); Z.lastTap = 0;
        if (Z.s > 1.05) { Z.s = 1; Z.x = 0; Z.y = 0; applyZ(true); } else zoomAt(e.clientX, e.clientY, 3, true);
        return;
      }
      Z.lastTap = t;
      const cx = e.clientX, cy = e.clientY;
      clearTimeout(Z.tapTimer); Z.tapTimer = setTimeout(() => { tapAt(cx, cy); }, 300);
    }
  };
  stage.addEventListener("pointerup", ptrEnd);
  stage.addEventListener("pointercancel", ptrEnd);
  // iPhone's own pinch gesture events would zoom the whole page
  stage.addEventListener("gesturestart", (e) => e.preventDefault());
  $("#view-back").addEventListener("click", () => showView("bottle"));
  $("#detail-label").addEventListener("click", () => { if (labelUrl) openView("label"); });
  $("#view-close").addEventListener("click", closeView);
  addEventListener("keydown", (e) => { if (e.key === "Escape" && !view.hidden) { e.stopImmediatePropagation(); closeView(); } }, true);
  $("#detail-close").addEventListener("click", closeDetail);
  $("#detail-scrim").addEventListener("click", closeDetail);
  addEventListener("keydown", (e) => { if (e.key === "Escape" && openIdx >= 0) closeDetail(); });
  $("#detail-remove").addEventListener("click", async () => {
    const i = openIdx, b = books[i];
    if (!b || !confirm(`Take ${bottleTitle(b, i)} off your shelf? You can't undo this.`)) return;
    closeDetail();
    try { await MMStore.remove(b.id); } catch {}
    await reloadShelf({ focus: Math.max(0, i - 1) });
  });

  async function reloadShelf(opts = {}) {
    try {
      await MMStore.idle();
      books = await MMStore.all();
    } catch {
      books = [];
    }
    buildShelf(opts);
  }

  /* ---- scanner: opens over the shelf; Done brings you back to it ---- */
  const themeMeta = $('meta[name="theme-color"]');
  function openScanner() {
    if (!window.MMScanner || MMScanner.isOpen) return;
    if (openIdx >= 0) closeDetail();
    history.pushState({ mmScan: 1 }, "", "#scan");
    themeMeta?.setAttribute("content", "#120c07");
    MMScanner.open();
  }
  function closeScanner() {
    if (!window.MMScanner?.isOpen) return;
    const scanned = MMScanner.close();
    themeMeta?.setAttribute("content", "#f4f0e8");
    reloadShelf(scanned ? {} : { focus: Math.max(0, current) }).then(() => {
      if (scanned) haptic("medium");
      startCutouts();
    });
  }
  /* ---- choosing quick or deep scan ---- */
  const pick = $("#scanpick");
  function openPick() {
    if (window.MMScanner?.isOpen || window.MMQuick?.isOpen) return;
    if (!window.MMQuick) { openScanner(); return; }
    pick.hidden = false;
    window.MMQuick.warm?.();
  }
  function closePick() { pick.hidden = true; }
  $("#pickCancel").addEventListener("click", closePick);
  $("#pick-scrim").addEventListener("click", closePick);
  $("#pickDeep").addEventListener("click", () => { closePick(); openScanner(); });
  $("#pickQuick").addEventListener("click", () => { closePick(); openQuick(); });
  function openQuick() {
    if (!window.MMQuick || MMQuick.isOpen) return;
    if (openIdx >= 0) closeDetail();
    history.pushState({ mmScan: 1 }, "", "#scan");
    themeMeta?.setAttribute("content", "#120c07");
    MMQuick.open();
  }
  function closeQuick() {
    if (!window.MMQuick?.isOpen) return;
    const added = MMQuick.close();
    themeMeta?.setAttribute("content", "#f4f0e8");
    MMStore.idle().then(() => reloadShelf(added ? {} : { focus: Math.max(0, current) })).then(() => {
      if (added) haptic("medium");
      startCutouts();
    });
  }
  function doneScanning() {
    if (history.state?.mmScan) history.back(); // popstate closes it, so the back gesture and Done act the same
    else { closeScanner(); closeQuick(); }
  }
  addEventListener("popstate", () => { if (window.MMScanner?.isOpen) closeScanner(); if (window.MMQuick?.isOpen) closeQuick(); });
  $("#scan-btn").addEventListener("click", openPick);
  $("#qDone").addEventListener("click", doneScanning);
  // a quick-scanned bottle got its real picture: cut it out once the scanner is closed
  addEventListener("mm-bottle-changed", () => { if (!window.MMQuick?.isOpen && !window.MMScanner?.isOpen) reloadShelf({ focus: Math.max(0, current) }).then(startCutouts); });
  $("#scDone").addEventListener("click", doneScanning);
  $("#scShelf").addEventListener("click", doneScanning);
  // A reload while the scanner was open lands back on the shelf.
  if (location.hash === "#scan") history.replaceState({}, "", location.pathname + location.search);

  /* ---- cut-outs: each bottle is cut cleanly out of its photo, one at a time ---- */
  function showCutNote(b) {
    const el = $("#detail-cut");
    if (!el) return;
    if ((b.cutV || 0) >= 2 || !window.MMCutout) { el.hidden = true; return; }
    el.hidden = false;
    el.textContent = b.cutErr && (b.cutTries || 0) >= 3
      ? `I couldn't cut this bottle out of its photo: ${b.cutErr}`
      : b.cutErr
        ? `Cutting this bottle out didn't work yet (${b.cutErr}). I'll try again next time you open Maltmates.`
        : "Tidying this bottle's picture. It will look sharper in a moment.";
  }
  let fingerDown = false;
  shelf.addEventListener("pointerdown", () => { fingerDown = true; }, true);
  addEventListener("pointerup", () => { fingerDown = false; }, true);
  addEventListener("pointercancel", () => { fingerDown = false; }, true);
  const fresh = new Map(); // id -> updated record, waiting for the shelf to be still
  let applyTimer = 0;
  function applyFresh() {
    applyTimer = 0;
    if (!fresh.size) return;
    if (fingerDown || isShelfMovingNow() || window.MMScanner?.isOpen) { applyTimer = setTimeout(applyFresh, 300); return; }
    const focus = nearestSlotAt(shelfX);
    let changed = false;
    for (const [id, rec] of fresh) {
      const i = books.findIndex((b) => b.id === id);
      if (i < 0) continue;
      books[i] = rec;
      if (!rec.cut || !(rec.cutV >= 2)) { if (openIdx === i) showCutNote(rec); continue; }
      const btn = slotBtns[i];
      if (!btn) continue;
      if (bottleUrls[i]) URL.revokeObjectURL(bottleUrls[i]);
      const url = URL.createObjectURL(rec.cut);
      bottleUrls[i] = url;
      const ar = Math.max(0.15, Math.min(0.8, rec.ar || 0.33));
      btn.style.setProperty("--img", `url('${url}')`);
      btn.dataset.ar = ar.toFixed(4);
      const img = btn.querySelector("img");
      if (img) img.src = url;
      if (openIdx === i) { $("#detail-img").src = url; showCutNote(rec); refreshRec(i); }
      changed = true;
    }
    fresh.clear();
    if (changed) {
      sizeSpines();
      measureSlots();
      centerOn(focus, true);
    }
  }
  function startCutouts() {
    if (!window.MMCutout) return;
    MMCutout.run((rec) => {
      fresh.set(rec.id, Object.assign({}, rec));
      if (!applyTimer) applyTimer = setTimeout(applyFresh, 60);
    });
  }

  reloadShelf().then(startCutouts);

  /* ---- install as an app ---- */
  if ("serviceWorker" in navigator && window.top === window.self && location.protocol === "https:") {
    // A new version takes over as soon as it's installed; reload once so it shows straight away.
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController || reloaded || window.MMScanner?.isOpen) return;
      reloaded = true;
      location.reload();
    });
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then((reg) => {
      // Check for a new version each time the app comes back to the front.
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") reg.update().catch(() => {});
      });
    }).catch(() => {});
  }
})();
