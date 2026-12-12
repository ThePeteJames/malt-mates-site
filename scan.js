
"use strict";
/* ---------- basics ---------- */
const $ = s => document.querySelector(s);
let scannerOn = false, loopOn = false, sessionCount = 0;
const cv = $('#view'), cx2 = cv.getContext('2d');
const hintEl = $('#hint'), shelfEl = $('#scShelf'), countEl = $('#scCount'), toastEl = $('#toast');
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
let vw = 0, vh = 0, dpr = 1;
function resize(){
  dpr = Math.min(2, devicePixelRatio || 1);
  vw = innerWidth; vh = innerHeight;
  cv.width = Math.round(vw*dpr); cv.height = Math.round(vh*dpr);
}
addEventListener('resize', resize); resize();
const clamp = (v,a,b) => v<a?a:v>b?b:v;
const lerp = (a,b,t) => a+(b-a)*t;
const ease = t => { t = clamp(t,0,1); return t<.5 ? 4*t*t*t : 1-Math.pow(-2*t+2,3)/2; };
const easeOut = t => 1-Math.pow(1-clamp(t,0,1),3);
const rand = (a,b) => a+Math.random()*(b-a);
function toast(msg, ms=3200){ toastEl.textContent = msg; toastEl.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(()=>toastEl.classList.remove('on'), ms); }
let hintText = '';
// Words stay hidden while the scan goes well; they show only when nothing has moved on for a few seconds.
const SHORT = { 'Pull back slowly':'Step back', 'Keep it in the middle':'Line up the bottle', 'Aim at the label':'Move closer', 'Get the whole bottle in view':'Step back', 'Fit the whole bottle in view':'Step back', 'Fill the screen with the label':'Closer',
  'Move round it a little, either way':'Move round it', 'Now a little round the other way':'Now the other way' };
let hintShown = false, introUntil = 0;
function hint(t){ t = SHORT[t] || t; if (t !== hintText){ hintText = t; hintEl.textContent = t; } }
const stepEl = $('#scStep');
function stepTick(){
  const k = !S ? '' : S.phase === 'back' ? 'back' : (S.phase === 'label' || S.phase === 'sweep') ? 'label' : S.phase === 'rear' ? 'rear' : S.phase === 'check' ? (S.rear ? 'rear' : 'label') : '';
  sweepUi();
  if (stepEl && stepEl.dataset.on !== k){ stepEl.dataset.on = k; stepEl.hidden = !k; }
}
function hintTick(t){
  let show = false;
  if (S && hintText && !['check','done','next'].includes(S.phase)){
    if (!S.stuckAt || S.hold > 0.05) S.stuckAt = t;   // any progress starts the wait again
    show = t - S.stuckAt > 1 || ((S.phase === 'sweep' || S.phase === 'rear') && t - (S.stepIn||0) > LABEL_IN) || (S.phase === 'label' && !S.ok && t - (S.stepIn||0) > LABEL_IN) || (!!S.retake && t - S.t0 < 2.5) || (t < introUntil && S.phase === 'back') || false;
  }
  if (show !== hintShown){ hintShown = show; hintEl.classList.toggle('on', show); }
}


/* ---------- bottle shapes ---------- */
const SHAPES = {
  classic:{ ratio:6.2, square:false, guideTop:0.93,
    pts:[[0,.96],[.02,1],[.56,1],[.62,.93],[.68,.72],[.73,.42],[.76,.33],[.88,.31],[.9,.36],[.92,.36],[.93,.30],[1,.30]] },
  decanter:{ ratio:4.4, square:true, guideTop:0.86,
    pts:[[0,.97],[.03,1],[.6,1],[.66,.82],[.7,.42],[.73,.3],[.82,.3],[.84,.52],[.98,.5],[1,.44]] },
  squat:{ ratio:4.5, square:false, guideTop:0.9,
    pts:[[0,.95],[.03,1],[.5,1],[.6,.66],[.67,.36],[.84,.32],[.86,.38],[.89,.38],[.9,.3],[1,.3]] }
};
function prof(shape, y){
  const p = shape.pts;
  if (y <= p[0][0]) return p[0][1];
  for (let i=0;i<p.length-1;i++){
    const [y0,r0]=p[i],[y1,r1]=p[i+1];
    if (y>=y0 && y<=y1){ const t=(y-y0)/(y1-y0||1), s=t*t*(3-2*t); return r0+(r1-r0)*s; }
  }
  return p[p.length-1][1];
}
// geometry of the guide on screen
const TILT = 0.16;
function sq(v){ return Math.sign(v)*Math.pow(Math.abs(v), 0.34); }
function project(G, y, th, rs=1){
  const r = prof(G.shape, y)*G.W*rs;
  let s = Math.sin(th), c = Math.cos(th);
  if (G.shape.square){ s = sq(s); c = sq(c); }
  const x = G.cx + G.tx + r*s, yy = G.base + G.ty - y*G.H + r*TILT*c;
  if (!G.rot) return { x, y: yy, d: c };
  // lean the guide with the bottle, about the middle of the label
  const px = G.cx + G.tx, py = G.base + G.ty - LABEL_MID*G.H, cs = Math.cos(G.rot), sn = Math.sin(G.rot);
  const dx = x - px, dy = yy - py;
  return { x: px + dx*cs - dy*sn, y: py + dx*sn + dy*cs, d: c };
}
// where the label sits on the bottle, as a share of its height (bottom to top)
const LABEL_LO = 0.1, LABEL_MID = 0.34, LABEL_HI = 0.58;

/* ---------- glow sprites ---------- */
function sprite(rgb, size=64){
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d'), h = size/2;
  const gr = g.createRadialGradient(h,h,0,h,h,h);
  gr.addColorStop(0, `rgba(255,252,240,1)`);
  gr.addColorStop(.18, `rgba(${rgb},1)`);
  gr.addColorStop(.42, `rgba(${rgb},.35)`);
  gr.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = gr; g.fillRect(0,0,size,size);
  return c;
}
const SP_CREAM = sprite('246,231,200'), SP_AMBER = sprite('232,163,61'), SP_COPPER = sprite('214,110,40');
let fadeMul = 1;
function dot(sp, x, y, r, a){ if (a<=0.01) return; cx2.globalAlpha = a*fadeMul; cx2.drawImage(sp, x-r, y-r, r*2, r*2); cx2.globalAlpha = fadeMul; }

/* ---------- sound and touch feedback ---------- */
let actx = null, soundOn = true;
function audioInit(){ try { actx = actx || new (window.AudioContext||window.webkitAudioContext)(); actx.resume(); } catch(e){} }
function clink(big=true){
  if (!actx || !soundOn) return;
  const t = actx.currentTime, out = actx.createGain(); out.gain.value = big?0.22:0.08; out.connect(actx.destination);
  const parts = big ? [[2093,1],[3140,.6],[4186,.45],[5274,.3],[6644,.2]] : [[2637,1],[3951,.4]];
  parts.forEach(([f,a],i)=>{
    const o = actx.createOscillator(), g = actx.createGain();
    o.type='sine'; o.frequency.value = f*(1+(Math.random()-.5)*0.004);
    g.gain.setValueAtTime(0,t); g.gain.linearRampToValueAtTime(a,t+0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t+(big?1.1:0.25)/(1+i*0.35));
    o.connect(g); g.connect(out); o.start(t); o.stop(t+1.2);
  });
}
function buzz(p){ try { navigator.vibrate && navigator.vibrate(p); } catch(e){} }

/* ---------- sources: camera, demo, video ---------- */
let mode = 'none';        // camera | demo | video
let video = null, stream = null, rot = +(localStorage.getItem('mm-rot')||0);
async function startCamera(){
  stopVideo();
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('nocam');
  if (!stream || !stream.active){
    // ask for the camera's best picture (4K on recent iPhones), so the label's small print is readable
    stream = await navigator.mediaDevices.getUserMedia({ audio:false,
      video:{ facingMode:{ideal:'environment'}, width:{ideal:3840}, height:{ideal:2160}, frameRate:{ideal:30} } });
    try {
      const tr = stream.getVideoTracks()[0], cap = tr.getCapabilities ? tr.getCapabilities() : null, st = tr.getSettings();
      const long = Math.max(st.width||0, st.height||0), capLong = cap && cap.width && cap.height ? Math.max(cap.width.max||0, cap.height.max||0) : 0;
      if (capLong > long && long < 1920) await tr.applyConstraints({ width:{ideal: Math.min(3840, cap.width.max)}, height:{ideal: Math.min(3840, cap.height.max)} });
    } catch(e){}
    // keep refocusing as the phone moves closer and further (where the browser lets a page ask)
    try { const tr = stream.getVideoTracks()[0], cap = tr.getCapabilities ? tr.getCapabilities() : {};
      if (cap.focusMode && cap.focusMode.includes('continuous')) await tr.applyConstraints({ advanced:[{ focusMode:'continuous' }] }); } catch(e){}
  }
  video = document.createElement('video');
  video.setAttribute('playsinline',''); video.muted = true; video.autoplay = true;
  video.srcObject = stream; await video.play();
  mode = 'camera'; resetScan();
}
function startVideoFile(file){
  stopVideo();
  const url = URL.createObjectURL(file);
  if (file.type.startsWith('image/')){
    const img = new Image(); img.onload = () => { video = img; mode = 'video'; resetScan(); }; img.src = url; return;
  }
  video = document.createElement('video');
  video.setAttribute('playsinline',''); video.muted = true; video.loop = true; video.src = url;
  video.play().catch(()=>{}); mode = 'video'; resetScan();
}
function stopVideo(){
  if (video && video.tagName === 'VIDEO' && !video.srcObject){ video.pause(); URL.revokeObjectURL(video.src); }
  video = null;   // keep the camera stream alive, so iOS doesn't ask again
}
function srcDims(){
  if (!video) return [0,0];
  return video.tagName === 'IMG' ? [video.naturalWidth, video.naturalHeight] : [video.videoWidth, video.videoHeight];
}
function drawCover(ctx, src, sw, sh, dw, dh, q){
  const odd = q % 2 !== 0, ew = odd?sh:sw, eh = odd?sw:sh;
  const s = Math.max(dw/ew, dh/eh);
  ctx.save(); ctx.translate(dw/2, dh/2); ctx.rotate(q*Math.PI/2); ctx.scale(s,s);
  ctx.drawImage(src, -sw/2, -sh/2, sw, sh); ctx.restore();
}

/* ---------- demo scene (a pretend bar with pretend bottles) ---------- */
const DEMO = [
  { name:'GLEN ARDACH', sub:'12 YEAR OLD · SINGLE MALT', shape:'classic', liquid:[184,100,30], label:'#efe3c8', ink:'#3a2414', cap:'#2b1a10' },
  { name:'KILNAVE', sub:'CASK STRENGTH · ISLAY', shape:'decanter', liquid:[140,63,18], label:'#1d2b24', ink:'#d9b66a', cap:'#c9a45c' },
  { name:'BRAEMORE', sub:'SHERRY CASK · 15', shape:'squat', liquid:[161,73,26], label:'#6e1f1f', ink:'#f1d9a0', cap:'#141010' }
];
const bokeh = Array.from({length:26}, () => ({ x:Math.random(), y:Math.random()*0.55, r:rand(10,46), a:rand(.05,.22), h:Math.random() }));
let demoIdx = 0, cam = {x:0,y:0, vx:0, vy:0}, camGoal = {x:0,y:0};
function demoGeom(){
  const b = DEMO[demoIdx], shape = SHAPES[b.shape];
  let H = Math.min(vh*0.62, vw*1.35), W = H/shape.ratio;
  return { shape, W, H, cx: vw/2, base: RET().y + H*0.4, tx:0, ty:0, rot:0 };
}
function bottlePath(ctx, G, y0=0, y1=1){
  const N = 60; ctx.beginPath();
  for (let i=0;i<=N;i++){ const y = lerp(y0,y1,i/N), r = prof(G.shape,y)*G.W; const p = {x:G.cx+G.tx-r, y:G.base+G.ty-y*G.H}; i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y); }
  for (let i=N;i>=0;i--){ const y = lerp(y0,y1,i/N), r = prof(G.shape,y)*G.W; ctx.lineTo(G.cx+G.tx+r, G.base+G.ty-y*G.H); }
  ctx.closePath();
}
function drawDemoScene(ctx, t){
  const b = DEMO[demoIdx];
  // back bar
  const g = ctx.createLinearGradient(0,0,0,vh);
  g.addColorStop(0,'#24160c'); g.addColorStop(.62,'#140c06'); g.addColorStop(.63,'#3b2312'); g.addColorStop(1,'#1a0f07');
  ctx.fillStyle = g; ctx.fillRect(0,0,vw,vh);
  const px = -cam.x*0.35, py = -cam.y*0.35;
  for (const k of bokeh){
    const x = ((k.x*vw*1.6 + px) % (vw*1.6) + vw*1.6) % (vw*1.6) - vw*0.3, y = k.y*vh + py;
    const rg = ctx.createRadialGradient(x,y,0,x,y,k.r);
    rg.addColorStop(0, k.h>.5?`rgba(232,163,61,${k.a})`:`rgba(246,231,200,${k.a*.7})`); rg.addColorStop(1,'rgba(0,0,0,0)');
    ctx.fillStyle = rg; ctx.fillRect(x-k.r,y-k.r,k.r*2,k.r*2);
  }
  // the bottle
  const G = demoGeom(); G.tx = -cam.x; G.ty = -cam.y;
  // shadow
  ctx.save(); ctx.globalAlpha=.5; ctx.fillStyle='#000';
  ctx.beginPath(); ctx.ellipse(G.cx+G.tx, G.base+G.ty+4, G.W*1.15, G.W*0.22, 0, 0, Math.PI*2); ctx.fill(); ctx.restore();
  // glass + liquid
  ctx.save(); bottlePath(ctx, G, 0, 0.93); ctx.clip();
  const L = b.liquid, lg = ctx.createLinearGradient(G.cx+G.tx-G.W, 0, G.cx+G.tx+G.W, 0);
  lg.addColorStop(0,`rgb(${L[0]*.35|0},${L[1]*.35|0},${L[2]*.35|0})`);
  lg.addColorStop(.35,`rgb(${L})`); lg.addColorStop(.55,`rgb(${Math.min(255,L[0]*1.25)|0},${Math.min(255,L[1]*1.3)|0},${L[2]*1.2|0})`);
  lg.addColorStop(1,`rgb(${L[0]*.3|0},${L[1]*.3|0},${L[2]*.3|0})`);
  ctx.fillStyle = lg; ctx.fillRect(G.cx+G.tx-G.W*1.2, G.base+G.ty-G.H, G.W*2.4, G.H);
  // empty glass above the liquid
  const fillTop = b.shape==='decanter'?0.62:0.66;
  ctx.fillStyle='rgba(30,22,16,.85)'; ctx.fillRect(G.cx+G.tx-G.W*1.2, G.base+G.ty-G.H, G.W*2.4, G.H*(1-fillTop));
  // highlights
  const hl = ctx.createLinearGradient(G.cx+G.tx-G.W, 0, G.cx+G.tx+G.W, 0);
  hl.addColorStop(.12,'rgba(255,255,255,0)'); hl.addColorStop(.2,'rgba(255,255,255,.38)'); hl.addColorStop(.26,'rgba(255,255,255,0)');
  hl.addColorStop(.8,'rgba(255,255,255,0)'); hl.addColorStop(.86,'rgba(255,255,255,.12)'); hl.addColorStop(.9,'rgba(255,255,255,0)');
  ctx.fillStyle = hl; ctx.fillRect(G.cx+G.tx-G.W*1.2, G.base+G.ty-G.H, G.W*2.4, G.H);
  ctx.restore();
  // label
  const ly0 = b.shape==='squat'?0.14:0.16, ly1 = b.shape==='squat'?0.46:0.5;
  const lw = G.W*1.62, lx = G.cx+G.tx-lw/2, lyTop = G.base+G.ty-ly1*G.H, lh = (ly1-ly0)*G.H;
  ctx.fillStyle = b.label; ctx.beginPath(); ctx.roundRect ? ctx.roundRect(lx,lyTop,lw,lh,3) : ctx.rect(lx,lyTop,lw,lh); ctx.fill();
  const lab = ctx.createLinearGradient(lx,0,lx+lw,0);
  lab.addColorStop(0,'rgba(0,0,0,.45)'); lab.addColorStop(.3,'rgba(0,0,0,0)'); lab.addColorStop(.75,'rgba(0,0,0,0)'); lab.addColorStop(1,'rgba(0,0,0,.5)');
  ctx.fillStyle = lab; ctx.fillRect(lx,lyTop,lw,lh);
  ctx.strokeStyle = b.ink; ctx.globalAlpha=.6; ctx.lineWidth=1; ctx.strokeRect(lx+5,lyTop+5,lw-10,lh-10); ctx.globalAlpha=1;
  ctx.fillStyle = b.ink; ctx.textAlign='center';
  ctx.font = `700 ${Math.max(9,lw*0.13)|0}px Georgia, serif`; ctx.fillText(b.name, G.cx+G.tx, lyTop+lh*0.42);
  ctx.font = `600 ${Math.max(6,lw*0.055)|0}px -apple-system, sans-serif`; ctx.fillText(b.sub, G.cx+G.tx, lyTop+lh*0.62);
  ctx.beginPath(); ctx.arc(G.cx+G.tx, lyTop+lh*0.8, lw*0.04, 0, Math.PI*2); ctx.fill();
  // cap
  ctx.save(); bottlePath(ctx, G, b.shape==='decanter'?0.83:0.88, 1); ctx.fillStyle = b.cap; ctx.fill();
  ctx.clip(); ctx.fillStyle='rgba(255,255,255,.18)'; ctx.fillRect(G.cx+G.tx-G.W*0.2, G.base+G.ty-G.H, G.W*0.08, G.H); ctx.restore();
  // outline of glass
  bottlePath(ctx, G, 0, 0.93); ctx.strokeStyle='rgba(255,240,220,.18)'; ctx.lineWidth=1; ctx.stroke();
  // fake glare spot on the second bottle, so the glare feedback shows
  if (demoGlare > 0){
    const gx = G.cx+G.tx+G.W*0.35, gy = G.base+G.ty-G.H*0.38, rg = ctx.createRadialGradient(gx,gy,0,gx,gy,G.W*0.9);
    rg.addColorStop(0,`rgba(255,255,255,${0.95*demoGlare})`); rg.addColorStop(.25,`rgba(255,250,235,${0.5*demoGlare})`); rg.addColorStop(1,'rgba(255,255,255,0)');
    ctx.fillStyle = rg; ctx.fillRect(gx-G.W, gy-G.W, G.W*2, G.W*2);
  }
}
let demoGlare = 0;

/* ---------- vision helpers (tiny, on-device) ---------- */
const AW = 96; let AH = 200;
const acv = document.createElement('canvas'), actx2 = acv.getContext('2d', { willReadFrequently:true });
let gPrev = null, gCur = null, lastAnalyse = 0;
const vis = { moving:0, diff:0, glare:0, sharp:0, sharpRef:0 };
function grabGray(){
  AH = Math.max(80, Math.round(AW*vh/vw)); if (acv.width!==AW || acv.height!==AH){ acv.width = AW; acv.height = AH; gPrev = null; }
  const [sw,sh] = srcDims(); if (!sw) return null;
  drawCover(actx2, video, sw, sh, AW, AH, mode==='camera'?rot:0);
  const d = actx2.getImageData(0,0,AW,AH).data, g = new Uint8Array(AW*AH);
  for (let i=0,j=0;i<g.length;i++,j+=4) g[i] = (d[j]*77 + d[j+1]*150 + d[j+2]*29) >> 8;
  return g;
}
function matchShift(a, b, w, h, R=9){
  const D = 2*R+1, sad = new Float64Array(D*D); let best = Infinity, bx = 0, by = 0;
  for (let dy=-R; dy<=R; dy++) for (let dx=-R; dx<=R; dx++){
    let s = 0;
    for (let y=R+2; y<h-R-2; y+=2){ const ro = y*w, ra = (y-dy)*w - dx;
      for (let x=R+2; x<w-R-2; x+=2) s += Math.abs(b[ro+x] - a[ra+x]); }
    sad[(dy+R)*D + dx+R] = s; if (s < best){ best = s; bx = dx; by = dy; }
  }
  const at = (dx,dy) => (Math.abs(dx)<=R && Math.abs(dy)<=R) ? sad[(dy+R)*D + dx+R] : best;
  const sub = (m,p) => { const den = 2*(m + p - 2*best); return den > 0 ? clamp((m - p)/den, -.5, .5) : 0; };
  return [bx + sub(at(bx-1,by), at(bx+1,by)), by + sub(at(bx,by-1), at(bx,by+1))];
}
function regionStats(g, G){
  // glare and sharpness inside the bottle's box, in analysis pixels
  const k = AW/vw, x0 = clamp((G.cx+G.tx-G.W)*k|0, 1, AW-2), x1 = clamp((G.cx+G.tx+G.W)*k|0, 1, AW-2);
  const y0 = clamp((G.base+G.ty-G.H*0.9)*k|0, 1, AH-2), y1 = clamp((G.base+G.ty)*k|0, 1, AH-2);
  let hot=0, n=0, lap=0;
  for (let y=y0;y<y1;y++) for (let x=x0;x<x1;x++){
    const i=y*AW+x, v=g[i]; if (v>246) hot++;
    const L = 4*v - g[i-1] - g[i+1] - g[i-AW] - g[i+AW]; lap += L*L; n++;
  }
  return n ? { glare: hot/n, sharp: lap/n } : { glare:0, sharp:0 };
}
function findBottle(g){
  // look for the two strongest upright edges either side of the middle
  const col = new Float32Array(AW), y0 = AH*0.4|0, y1 = AH*0.72|0;
  for (let y=y0;y<y1;y++) for (let x=1;x<AW-1;x++) col[x] += Math.abs(g[y*AW+x+1]-g[y*AW+x-1]);
  let mean = 0; for (let x=1;x<AW-1;x++) mean += col[x]; mean /= (AW-2);
  let L=-1, Lv=0, R=-1, Rv=0;
  for (let x=AW*0.1|0; x<AW*0.45; x++) if (col[x]>Lv){ Lv=col[x]; L=x; }
  for (let x=AW*0.55|0; x<AW*0.9; x++) if (col[x]>Rv){ Rv=col[x]; R=x; }
  const k = vw/AW;
  if (L<0 || R<0 || Lv < mean*1.5 || Rv < mean*1.5) return null;
  return { cx:(L+R)/2*k, W:(R-L)/2*k };
}

/* ---------- the phone's tilt and turn (motion sensors, when allowed) ---------- */
const ori = { beta:null, t:0, rate:null, rt:0, gx:0, gy:0, gt:0 };
let sensorsAsked = false;
function onOri(e){ if (e.beta != null){ ori.beta = e.beta; ori.t = now(); } }
function onMotion(e){
  const r = e.rotationRate; if (r && r.gamma != null){ ori.rate = r.gamma; ori.rt = now(); }
  const a = e.accelerationIncludingGravity; if (a && a.x != null && a.y != null){ ori.gx = a.x; ori.gy = a.y; ori.gt = now(); }
}
// Must run straight from a tap: iOS asks once for "motion and orientation".
function startSensors(){
  if (sensorsAsked) return; sensorsAsked = true;
  const listen = () => { addEventListener('deviceorientation', onOri); addEventListener('devicemotion', onMotion); };
  try {
    const asks = [window.DeviceOrientationEvent, window.DeviceMotionEvent]
      .filter(E => E && typeof E.requestPermission === 'function')
      .map(E => E.requestPermission().catch(() => 'denied'));
    if (asks.length) Promise.all(asks).then(listen); else listen();
  } catch(e){ listen(); }
}
function portraitUp(){ const a = (screen.orientation && screen.orientation.angle) || window.orientation || 0; return a % 360 === 0; }
// How far the camera looks up (+) or down (-) from level, in degrees; null when unknown.
function pitch(){ return (ori.beta == null || now() - ori.t > 1 || !portraitUp()) ? null : ori.beta - 90; }
// How far the phone is tipped to one side, in degrees (size only; platforms disagree on the sign); null when unknown.
function roll(){ return (now() - ori.gt > 0.5 || !portraitUp() || Math.abs(ori.gy) < 4) ? null : Math.abs(Math.atan2(ori.gx, Math.abs(ori.gy))*180/Math.PI); }
// How fast the phone turns left or right, in degrees a second; null when unknown.
function turnRate(){ return (ori.rate == null || now() - ori.rt > 0.4) ? null : ori.rate; }

/* ---------- the bottle's own sides: where it is, how wide, how it leans ---------- */
const EW = 144; let EH = 300;
const ecv = document.createElement('canvas'), ectx = ecv.getContext('2d', { willReadFrequently:true });
let lastEdges = 0;
const bot = { conf:0, cx:0, W:0 };
function sidesIn(g, y0, y1, c0){
  // The label is busy with detail and the background around a bottle mostly isn't: walk out from the
  // middle until the detail dies away. That finds the bottle's sides without being fooled by a door frame.
  const col = new Float32Array(EW), sm = new Float32Array(EW);
  for (let y=y0; y<y1; y++){ const o = y*EW; for (let x=1; x<EW-1; x++) col[x] += Math.abs(g[o+x+1] - g[o+x-1]); }
  for (let x=2; x<EW-2; x++) sm[x] = (col[x-2]+col[x-1]+col[x]+col[x+1]+col[x+2])/5;
  c0 = clamp(Math.round(c0), 10, EW-11);
  let ref = 0; for (let x=c0-6; x<=c0+6; x++) ref += sm[x]; ref /= 13;
  const thr = Math.max(ref*0.28, (y1-y0)*3);
  const walk = (dir) => {
    let run = 0, edge = -1;
    for (let x=c0; x>2 && x<EW-3; x+=dir){
      if (sm[x] < thr){ if (++run >= 4){ edge = x - dir*4; break; } } else run = 0;
    }
    if (edge < 0) return null;
    // settle on the sharpest step near there: the glass's own edge
    let bx = edge, bv = -1; for (let x=edge-3; x<=edge+3; x++) if (x>0 && x<EW-1 && col[x] > bv){ bv = col[x]; bx = x; }
    return bx;
  };
  const L = walk(-1), R = walk(1);
  return { L, R, ok: L != null && R != null && R - L > EW*0.12 && R - L < EW*0.96 && ref > (y1-y0)*5 };
}
function findSides(t){
  if (mode==='demo' || !video || t - lastEdges < 1/8) return; lastEdges = t;
  EH = Math.max(120, Math.round(EW*vh/vw)); if (ecv.width!==EW || ecv.height!==EH){ ecv.width = EW; ecv.height = EH; }
  const [sw,sh] = srcDims(); if (!sw) return;
  drawCover(ectx, video, sw, sh, EW, EH, mode==='camera'?rot:0);
  const d = ectx.getImageData(0,0,EW,EH).data, g = new Uint8Array(EW*EH);
  for (let i=0,j=0;i<g.length;i++,j+=4) g[i] = (d[j]*77 + d[j+1]*150 + d[j+2]*29) >> 8;
  // two bands across the label: just above and just below the middle of the circle
  const k = EW/vw, R = RET(), half = (S && S.G ? S.G.H : vh*0.5)*0.17;
  const a0 = clamp((R.y - half*1.7)*k|0, 1, EH-2), a1 = clamp((R.y - half*0.2)*k|0, 1, EH-2);
  const b0 = clamp((R.y + half*0.2)*k|0, 1, EH-2), b1 = clamp((R.y + half*1.7)*k|0, 1, EH-2);
  const c0 = bot.conf > 0.5 ? bot.cx*k : EW/2;
  const A = sidesIn(g, a0, a1, c0), B = sidesIn(g, b0, b1, c0);
  const got = [A, B].filter(x => x.ok);
  bot.conf = lerp(bot.conf, got.length ? 1 : 0, 0.35);
  if (!got.length) return;
  // the wider band is the body of the bottle (the other may catch the shoulder)
  const w = got.reduce((m, x) => (x.R - x.L > m.R - m.L ? x : m));
  const cx = (w.L + w.R)/2/k, W = (w.R - w.L)/2/k;
  bot.cx = bot.cx ? lerp(bot.cx, cx, 0.5) : cx;
  bot.W = bot.W ? lerp(bot.W, W, 0.5) : W;
}

/* ---------- pictures kept during a scan ---------- */
// A plain picture of the whole view (no guide), with the guide's position at that moment.
function snap(){
  const k = Math.min(dpr, 1600/vh), c = document.createElement('canvas');
  c.width = Math.round(vw*k); c.height = Math.round(vh*k);
  const tc = c.getContext('2d'); tc.setTransform(k,0,0,k,0,0);
  if (mode==='demo') drawDemoScene(tc, now()); else { const [sw,sh] = srcDims(); if (sw) drawCover(tc, video, sw, sh, vw, vh, mode==='camera'?rot:0); }
  return { c, k, G: { ...S.G, tx:S.shown.x, ty:S.shown.y } };
}
// The strip of a picture around the bottle, at most 1280 pixels tall, and where the label's middle is in it.
function cropAround(f){
  const { c, k, G } = f, tw = c.width/k, th = c.height/k;
  const half = Math.max(G.W*1.7, vw*0.24), bx = G.cx+G.tx, by = G.base+G.ty;
  const sl = Math.max(0, bx-half), sr = Math.min(tw, bx+half);
  const st = 0, sb = th;   // the whole height of the view, so the base and the cap are never cut off
  const sh = Math.min(1280, Math.round((sb-st)*k)), ss = sh/(sb-st), sw = Math.round((sr-sl)*ss);
  const o = document.createElement('canvas'); o.width = sw; o.height = sh;
  o.getContext('2d').drawImage(c, sl*k, st*k, (sr-sl)*k, (sb-st)*k, 0, 0, sw, sh);
  return { canvas: o, kp: { x: clamp((bx-sl)/(sr-sl), .05, .95), y: clamp((by-G.H*LABEL_MID-st)/(sb-st), .05, .95) } };
}
const toJpeg = (cv, q=0.88) => new Promise(res => cv.toBlob(b => res(b), 'image/jpeg', q));
// Camera pixels per screen point: how much more detail the camera has than the screen shows.
function nativeScale(){
  if (mode==='demo') return 2;
  const [sw,sh] = srcDims(); if (!sw) return dpr;
  const odd = mode==='camera' && rot % 2 !== 0, ew = odd?sh:sw, eh = odd?sw:sh;
  return 1/Math.max(vw/ew, vh/eh);
}
// Part of the view (r in screen points), straight from the camera at its own resolution (at most maxPx on the long side).
function grabView(r, maxPx){
  const k = Math.min(nativeScale(), maxPx/Math.max(r.w, r.h));
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(r.w*k)); c.height = Math.max(1, Math.round(r.h*k));
  const tc = c.getContext('2d', { willReadFrequently:true }); tc.setTransform(k,0,0,k,-r.x*k,-r.y*k);
  if (mode==='demo') drawDemoScene(tc, now()); else { const [sw,sh] = srcDims(); if (sw) drawCover(tc, video, sw, sh, vw, vh, mode==='camera'?rot:0); }
  return c;
}

/* ---------- the scan ---------- */
const RET = () => ({ x: vw/2, y: vh*0.47 });
let style = localStorage.getItem('mm-style') || 'dots';
let S = null;              // scan state
const shelf = [];
function newGeom(found){
  const shape = SHAPES.classic, R = RET();
  let W = found ? clamp(found.W, vw*0.1, vw*0.3) : vw*0.2;
  let H = W*shape.ratio; if (H > vh*0.64){ H = vh*0.64; W = H/shape.ratio; }
  const cx = found ? clamp(found.cx, vw*0.3, vw*0.7) : vw/2;
  // the middle of the label sits in the circle
  return { shape, W, H, cx, base: R.y + H*LABEL_MID, tx:0, ty:0, rot:0 };
}
function resetScan(){
  S = { phase:'search', t0: now(), G:null, lock:0, targets:[], next:0, fill:0, fillShown:0, rotPh:0,
        steadyFor:0, movedSince:0, doneAt:0, sweep:0, glareHint:0, blurHint:0, track:{x:0,y:0}, shown:{x:0,y:0},
        hold:0, cand:null, candSc:0, sc:0, sMax:0, whole:null, label:null, sides:[], verify:null, tight:0, tightBot:0, retake:'', ok:false, steadyOk:false, sharpOk:false, lostFor:0, burst:-9,
        bubbles: Array.from({length: reduced?12:34}, ()=>({ x:rand(-1,1), y:Math.random(), s:rand(.4,1), w:rand(0,6.28) })),
        pour: [], comet: [], dots: { label:0, cap:0, base:0, left:0, right:0 }, dotPop: null, dotWarn: -9 };
  introUntil = sessionCount ? 0 : now() + 2.5;   // the first bottle: say once where to aim
  gPrev = null; bot.conf = 0; bot.cx = 0; bot.W = 0; det.box = null; det.at = 0; det.alt = null;
  if (mode==='demo'){ demoIdx = demoIdx % DEMO.length; cam.x = -vw*1.05; cam.y = vh*0.03; camGoal = {x:0,y:0}; }
}
const now = () => performance.now()/1000;

function lockOn(G){
  S.G = G; S.phase = 'lock'; S.t0 = now(); S.lock = 0;
  S.targets = []; S.next = 0; S.fill = 0; S.fillShown = 0;
  S.track = {x:0,y:0}; S.shown = {x:0,y:0};
  S.pour = Array.from({length: reduced?60:220}, ()=>({ th:rand(-Math.PI,Math.PI), y:rand(0,1), v:rand(.18,.42), p:0 }));
  clink(false); buzz(8);
}
function analyse(t){
  if (mode==='demo' || !video) return;
  if (t - lastAnalyse < 1/18) return; lastAnalyse = t;
  const g = grabGray(); if (!g) return;
  if (gPrev && gPrev.length === g.length){
    const [dx,dy] = matchShift(gPrev, g, AW, AH);
    let diff = 0; for (let i=0;i<g.length;i+=7) diff += Math.abs(g[i]-gPrev[i]); diff /= g.length/7;
    const k = vw/AW, mag = Math.hypot(dx,dy);
    vis.moving = lerp(vis.moving, mag, .5); vis.diff = lerp(vis.diff, diff, .5);
    S.track.x += dx*k; S.track.y += dy*k; S.movedSince += mag*k;
    if (S.G){ const st = regionStats(g, {...S.G, tx:S.track.x, ty:S.track.y}); vis.glare = lerp(vis.glare, st.glare, .4); vis.sharp = lerp(vis.sharp, st.sharp, .3);
      vis.sharpRef = Math.max(vis.sharpRef*0.995, vis.sharp); }
  }
  gPrev = g; S._g = g;
}

/* ---------- state machine ----------
   label -> back -> check -> done -> next. Two things to do, nothing else:
   1 "Get close to the label": crosshair on the label, close enough that the bottle fills most of the width.
     Hold still for a moment and the sharpest close-up is kept, at the camera's full resolution.
   2 "Pull back slowly": until the whole bottle, cap to base, is inside the view. It's kept the moment
     you're still, then cut out; if the cap or base turns out to be cut off, it asks you to pull back a bit more.
   Where the bottle is comes from the cut-out model itself, a few times a second, looking at the spot under
   the crosshair: busy kitchens and door frames don't fool it. */
const HOLD = 0.45;                 // seconds of steady, sharp aiming that a picture needs
const CLOSE = 0.55, LABEL_W = 0.5;                // the label step wants the bottle at least this share of the view's width

// Sharpness at the camera's own resolution: a small patch under the crosshair, scored by how much fine
// detail it has compared with its contrast. Only compared within one step, so any label works.
const SP = 128, spCv = document.createElement('canvas'), spCtx = spCv.getContext('2d', { willReadFrequently:true });
spCv.width = SP; spCv.height = SP;
function sharpNative(x, y){
  if (mode==='demo') return 1;
  const [sw,sh] = srcDims(); if (!sw) return 0;
  const ks = nativeScale(), half = SP/2/ks;
  spCtx.setTransform(ks,0,0,ks,-(x-half)*ks,-(y-half)*ks);
  drawCover(spCtx, video, sw, sh, vw, vh, mode==='camera'?rot:0);
  spCtx.setTransform(1,0,0,1,0,0);
  const d = spCtx.getImageData(0,0,SP,SP).data, g = new Float32Array(SP*SP);
  let m = 0;
  for (let i=0,j=0;i<g.length;i++,j+=4){ g[i] = d[j]*0.3 + d[j+1]*0.59 + d[j+2]*0.11; m += g[i]; }
  m /= g.length; let v = 0, lap = 0, n = 0;
  for (let yy=1; yy<SP-1; yy++) for (let xx=1; xx<SP-1; xx++){
    const i = yy*SP+xx, L = 4*g[i] - g[i-1] - g[i+1] - g[i-SP] - g[i+SP];
    lap += L*L; v += (g[i]-m)*(g[i]-m); n++;
  }
  return Math.sqrt(lap/n) / (Math.sqrt(v/n) + 8);
}

/* where the bottle is: the model's outline round the point under the crosshair, in screen points */
const det = { box:null, at:0, busy:false, fails:0, ms:0, off:false, alt:null };
const dcv = document.createElement('canvas'), dctx = dcv.getContext('2d', { willReadFrequently:true });
function detectTick(t){
  if (det.busy || det.off || t - det.at < 0.2) return;
  if (mode==='demo'){ det.box = demoBox(t); det.rows = det.box ? demoRows(det.box) : null; det.trackAt = { x: S.track.x, y: S.track.y }; det.fresh = true; det.at = t; return; }
  if (!video || !window.MMCutout?.detect) { det.off = true; return; }
  const [sw,sh] = srcDims(); if (!sw) return;
  const W = 200, H = Math.round(W*vh/vw);
  if (dcv.width !== W || dcv.height !== H){ dcv.width = W; dcv.height = H; }
  dctx.setTransform(W/vw,0,0,W/vw,0,0); drawCover(dctx, video, sw, sh, vw, vh, mode==='camera'?rot:0); dctx.setTransform(1,0,0,1,0,0);
  // Usually the model is asked about the point under the crosshair. If all it found there was the label
  // (wide and short), the next look is just below it, at the glass, and the two outlines are joined.
  const R = RET(), t0 = performance.now(), alt = S.phase === 'net' ? null : det.alt, tk = { x: S.track.x, y: S.track.y }; det.busy = true; det.alt = null;
  const seed = alt ? { x: alt.x/vw, y: alt.y/vh } : { x: R.x/vw, y: R.y/vh };
  MMCutout.detect(dcv, seed).then(r => {
    det.ms = performance.now() - t0; det.fails = 0;
    let b = r && r.found ? { x0: r.box.left*vw, x1: r.box.right*vw, y0: r.box.top*vh, y1: r.box.bot*vh } : null;
    if (alt && alt.prev){
      const p = alt.prev;
      if (b && b.x0 < p.x1 && b.x1 > p.x0 && b.y0 <= p.y1 + vh*0.02) b = { x0: Math.min(b.x0,p.x0), x1: Math.max(b.x1,p.x1), y0: Math.min(b.y0,p.y0), y1: Math.max(b.y1,p.y1) };
      else b = p;
    }
    det.box = b; det.trackAt = tk; det.fresh = true;
    det.rows = b && r.rows ? r.rows.map(([y, l, rr]) => [y*vh, l*vw, rr*vw]) : null;
    if (b && S.phase === 'net' && !S.net?.M && det.rows) det.energy = rowEnergy(det.rows, W/vw);
    if (!alt && b && S.phase === 'back' && (b.y1 - b.y0) < 1.6*(b.x1 - b.x0) && b.y1 < vh*0.9)
      det.alt = { x: (b.x0 + b.x1)/2, y: b.y1 + Math.min(vh*0.05, (b.y1 - b.y0)*0.25), prev: b };
  }).catch(() => { if (++det.fails >= 3) det.off = true; det.box = null; })
    .finally(() => { det.busy = false; det.at = now(); });
}
// The demo's pretend bottle: close up first, then further away as you "pull back".
function demoZoom(t){ const zl = clamp(0.72*vw/(2*demoGeom().W), 1, 3);
  if (S && (S.phase === 'net' || S.phase === 'check')){
    const n = S.net, g = S.demoZ ?? 0.75, want = n && n.M && t - n.lockT > 0.8 && n.dots.some(d => d.label && !d.done) ? zl*0.85 : 0.75;
    S.demoZ = g + clamp(want - g, -0.012, 0.012); return S.demoZ;
  }
  const zb = OUTLINE().h*0.9/demoGeom().H;
  return !S ? 1 : S.phase === 'label' ? Math.min(zl, zb + Math.max(0, t - S.t0 - 0.6)*0.8) : zb; }
function demoBox(t){
  if (Math.abs(cam.x) > vw*0.2) return null;
  const G = demoGeom(), z = demoZoom(t);
  const cx = vw/2 + cam.x, cy = RET().y, w = G.W*2*z, top = G.base - G.H, bot = G.base;
  return { x0: cx - w/2, x1: cx + w/2, y0: cy + (top - cy)*z, y1: cy + (bot - cy)*z };
}

function startStep(kind){
  S.phase = kind; S.t0 = now(); S.hold = 0; S.cand = null; S.candSc = 0; S.sMax = 0; S.lastGrab = 0; S.lastSharp = 0; S.sc = 0;
  S.ok = false; S.steadyOk = false; S.sharpOk = false; S.stuckAt = 0;
}
// Is the bottle where this step wants it? Returns [ok, words to show].
function placeCheck(kind){
  const b = det.box;
  if (det.off){   // no model on this phone: go by time and stillness alone
    return kind === 'label' ? [true, 'Hold still'] : [now() - S.t0 > 1.8, 'Pull back slowly'];
  }
  if (kind === 'label'){
    // Close up, the model often loses the bottle or sees it wider than the view. Either is fine here: we know
    // which bottle it is from step 1. Too far away is the only thing to fix.
    if (b && (b.x1 - b.x0) < vw*LABEL_W) return [false, 'Move closer'];
    if (!b && now() - S.t0 < 1.2) return [false, 'Move closer'];
    return [true, 'Hold still'];
  }
  if (!b) return [false, 'Keep it in the middle'];
  // (a tipped phone is not asked about: the saved bottle is straightened afterwards)
  const w = (b.x1 - b.x0)/vw;
  if (kind === 'label'){
    // close, but with both sides of the bottle in view, so the label's edges are in the picture
    const edges = b.x0 > vw*0.03 && b.x1 < vw*0.97;
    if (!edges && w > 0.8) return [false, 'Back a little'];
    if (w < CLOSE) return [false, 'Closer'];
    return [edges, edges ? 'Hold still' : 'Back a little'];
  }
  // whole bottle: inside the view with a margin. If the outline looks short for a bottle, the model
  // probably missed a dark neck, so leave room above it for the neck and cap.
  // If the outline is short for a bottle, the model probably missed a dark neck and cap, so leave room
  // above the shoulders for them (most necks and caps stand about 0.6 to 1 times the body's width).
  const hgt = b.y1 - b.y0, bw = b.x1 - b.x0, tall = hgt/bw >= 2.6;
  const roomTop = Math.max(vh*0.03, tall ? 0.04*hgt : 0.6*bw) + (S.tight||0)*0.1*hgt, roomBot = vh*0.03 + (S.tightBot||0)*hgt*0.08;
  const inside = b.x0 > vw*0.02 && b.x1 < vw*0.98 && b.y0 > roomTop && b.y1 < vh - roomBot;
  // a whole bottle is clearly taller than it is wide; if the model keeps seeing only part of it,
  // after a while go by the cut-out check instead
  const shaped = hgt >= 1.6*(b.x1 - b.x0) || (now() - S.t0 > 6 && w < 0.5);
  const big = hgt >= OUTLINE().h*0.5;   // about the size of the outline, so the picture is sharp
  if (inside && shaped && !big) return [false, 'Closer'];
  return [inside && shaped, inside && shaped ? 'Hold still' : 'Step back'];
}
// One step: wait until the bottle is placed, still and sharp, keeping the sharpest moment.
function stepAim(t, dt, kind){
  const R = RET();
  const [placed, words] = placeCheck(kind);
  S.ok = placed;
  S.steadyOk = mode==='demo' || (kind === 'label' ? vis.moving < 0.95 && vis.diff < 22 : vis.moving < 0.9 && vis.diff < 14);
  if (placed && t - S.lastSharp > 0.08){
    S.lastSharp = t; S.sc = sharpNative(R.x, R.y);
    S.sMax = Math.max(S.sMax*Math.pow(0.97, t - (S.sMaxT||t)), S.sc); S.sMaxT = t;
  }
  S.sharpOk = S.sc > 0 && S.sc >= S.sMax*(kind === 'label' ? 0.75 : 0.78);
  const good = placed && S.steadyOk && S.sharpOk;
  if (good){
    S.hold += dt;
    if ((!S.cand || S.sc > S.candSc*1.02) && t - S.lastGrab > 0.15){ S.cand = grabShot(kind); S.candSc = S.sc; S.lastGrab = t; }
  } else S.hold = Math.max(0, S.hold - dt*1.5);
  // The same words in the same order on every scan, so the movement becomes a habit:
  // fill the screen with the label, hold still; pull back slowly, hold still.
  if (placed && !S.steadyOk) S.dotWarn = t;
  hint(placed ? (S.steadyOk ? 'Hold still' : 'Slower') : kind === 'label' ? (words === 'Back a little' ? 'Back a little' : 'Move closer') : det.box ? words : 'Line up the bottle');
  return S.hold >= HOLD && S.cand;
}

// Step 2. Close up, a phone shakes and refocuses all the time, so this step doesn't wait for a still, sharp
// moment: once the bottle is close it keeps the sharpest picture from a short window and moves on. It never
// waits more than a few seconds: with no label picture the bottle is still saved.
const LABEL_IN = 1.8, LABEL_HOLD = 1.3, LABEL_MAX = 15, LABEL_FILL = 0.6;
// Step 2: the label fills the frame, then a steady moment of a second or so, keeping the sharpest picture
// taken while the phone was still. The frame fills green only while the phone is still, so it's plain what
// passing needs. It never waits more than LABEL_MAX seconds: the sharpest picture so far is kept.
function stepLabel(t, dt){
  const R = RET(), since = t - (S.stepIn || S.t0);
  if (since < LABEL_IN){ S.ok = false; S.hold = 0; return false; }   // "Now the label" is showing
  const b = det.box;
  const placed = det.off || (b ? (b.x1 - b.x0) >= vw*LABEL_FILL : since > LABEL_IN + 1.2);
  const steady = mode === 'demo' || (vis.moving < 0.9 && vis.diff < 18);
  S.ok = placed;
  if (placed && t - S.lastSharp > 0.08){
    S.lastSharp = t; S.sc = mode === 'demo' ? 1 : sharpNative(R.x, R.y);
    S.sMax = Math.max(S.sMax || 0, S.sc);
    if (steady && (!S.cand || S.sc > S.candSc) && t - S.lastGrab > 0.12){ S.cand = grabShot('label'); S.candSc = S.sc; S.lastGrab = t; }
  }
  if (placed && steady) S.hold += dt; else S.hold = Math.max(0, S.hold - dt*(placed ? 0.6 : 1.2));
  hint(!placed ? 'Move closer' : steady ? 'Hold still' : 'Slower');
  if (S.hold >= LABEL_HOLD && S.cand && S.candSc >= (S.sMax || 0)*0.8) return true;
  if (since > LABEL_MAX){ if (!S.cand && placed) S.cand = grabShot('label'); return true; }   // never stuck here
  return false;
}
/* ---------- deep scan step 2: the label sweep ----------
   Close to the label, the person moves slowly round the bottle from left to right (or turns the bottle). The middle
   of each frame faces the phone, so laying those middles side by side unrolls the label into one flat picture
   (sweep.mjs). The label so far shows above a bar that fills as it goes by, so the person can see when all of it is
   in; from a quarter of the way round they can say "That's the label", and it finishes by itself at about 250 degrees. */
const SWEEP_MIN = 0.5, SWEEP_FULL = 1.4, SWEEP_MAX = 30, SWEEP_PX = 640, SWEEP_DT = 1/15;
const sweepEl = $('#scSweep'), sweepBar = $('#scBar'), sweepDone = $('#scSweepDone'), skipBtn = $('#scSkip'), sweepPrev = $('#scPrev');
sweepDone?.addEventListener('click', () => { if (S && S.phase === 'sweep') S.sweepEnd = true; });
skipBtn?.addEventListener('click', () => { if (S && (S.phase === 'rear' || S.phase === 'sweep')) S.skip = true; });
function sweepUi(){
  const sw = !!S && S.phase === 'sweep' && now() - (S.stepIn||0) > LABEL_IN, rr = !!S && S.phase === 'rear' && now() - (S.stepIn||0) > LABEL_IN + 4;
  if (!sweepEl) return;
  sweepEl.hidden = !(sw || rr);
  const p = sw ? clamp((S.swProg || 0)/SWEEP_FULL, 0, 1) : 0;
  sweepBar.style.width = (p*100).toFixed(1) + '%';
  sweepEl.querySelector('.sc-bar').hidden = !sw;
  if (sweepPrev) sweepPrev.hidden = !sw || !S.swShown;
  sweepDone.hidden = !(sw && (S.swProg || 0) >= SWEEP_MIN);
  skipBtn.hidden = !rr;
}
// the label so far, small, above the bar
function showSweepPreview(img){
  const room = Math.min(340, vw*0.86), ph = Math.max(24, Math.min(64, Math.round(room*img.height/img.width))), pw = Math.max(1, Math.round(img.width*ph/img.height)), tmp = document.createElement('canvas');
  tmp.width = img.width; tmp.height = img.height; tmp.getContext('2d').putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
  sweepPrev.width = pw*2; sweepPrev.height = ph*2; sweepPrev.style.width = pw + 'px'; sweepPrev.style.height = ph + 'px';
  sweepPrev.getContext('2d').drawImage(tmp, 0, 0, pw*2, ph*2); S.swShown = true;
}
function startSweep(t){
  S.swShown = false; S.swPrevAt = 0;
  startStep('sweep'); S.stepIn = t; S.sw = null; S.swProg = 0; S.swLast = 0; S.swBad = 0; S.sweepEnd = false; S.skip = false; S.swFast = false;
}
// the part of the view that is swept: the full width, the label frame's height
function sweepRect(){ const L = labelRect(); return { x: 0, y: L.y, w: vw, h: L.h }; }
function stepSweep(t, dt){
  const since = t - (S.stepIn || S.t0);
  if (since < LABEL_IN){ S.ok = false; S.hold = 0; return false; }   // "Now the label" is showing
  if (mode === 'demo' || !window.MMSweep){   // the demo bottle doesn't turn, and an old phone may lack the module
    S.swProg += dt*0.45; S.ok = true; hint('Move slowly round it');
    if (S.swProg >= SWEEP_FULL || S.sweepEnd){ S.label = grabShot('label'); return true; }
    return false;
  }
  const r = sweepRect();
  if (!S.sw){
    const k = Math.min(nativeScale(), SWEEP_PX/r.w), b = det.box;
    // the bottle's radius in the swept picture: from its outline when the whole width is in view, otherwise
    // about the label frame's half width (the step asks for the label to fill the frame)
    const bw = b && b.x0 > vw*0.01 && b.x1 < vw*0.99 && (b.x1 - b.x0) > vw*0.3 ? b.x1 - b.x0 : labelRect().w;
    S.swK = k; S.swR = bw/2*k;
    const c = grabView(r, SWEEP_PX);
    S.sw = new MMSweep.Sweep(c.width, c.height, { radius: S.swR });
    S.sw.add(c.getContext('2d').getImageData(0, 0, c.width, c.height));
    S.swLast = t; hint('Move slowly round it'); return false;
  }
  if (t - S.swLast >= SWEEP_DT){
    const gap = Math.max(1/60, t - S.swLast); S.swLast = t;
    const t0 = performance.now(), c = grabView(r, SWEEP_PX), res = S.sw.add(c.getContext('2d').getImageData(0, 0, c.width, c.height));
    S.swMs = lerp(S.swMs || 0, performance.now() - t0, 0.2);
    if (S.swMs > 45) S.swLast += SWEEP_DT*0.5;   // a slow phone: look a little less often, so the camera stays smooth
    if (!res.ok) S.swBad++; else S.swBad = Math.max(0, S.swBad - 1);
    // faster than about half the view's width a second smears the small print, so ask to slow down
    S.swFast = !res.ok || Math.abs(res.dx)/gap > S.sw.w*0.5;
    S.swProg = S.sw.width/(Math.PI*S.swR);
    if (sweepPrev && t - (S.swPrevAt || 0) > 0.4 && S.swProg > 0.05){ S.swPrevAt = t; showSweepPreview(S.sw.image()); }
  }
  S.ok = !S.swFast; S.hold = S.swProg;
  if (S.swFast) S.dotWarn = t;
  hint(S.swFast ? 'Slower' : S.swProg < 0.08 ? 'Move slowly round it' : 'Keep going round');
  if (S.swProg >= SWEEP_FULL || S.sweepEnd || since > SWEEP_MAX || S.skip){
    if (S.swProg >= 0.15){
      const img = S.sw.image(), c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      c.getContext('2d').putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
      S.label = { c, r, kp: { x: 0.5, y: 0.5 }, strip: true };
    } else S.label = grabShot('label');   // hardly moved: keep a plain close-up
    S.sw = null;
    return true;
  }
  return false;
}

/* ---------- deep scan step 3: the back ----------
   Turn the bottle round (or walk round it) and step back, as for the front: the picture is taken by itself.
   The bottle page shows it when you turn the bottle half way round. It can be skipped. */
function startRear(t){ startStep('rear'); S.stepIn = t; S.skip = false; }
function stepRear(t, dt){
  const since = t - (S.stepIn || S.t0);
  if (since < LABEL_IN){ S.ok = false; S.hold = 0; return false; }
  if (S.skip) return true;
  if (stepAim(t, dt, 'whole')){
    S.rear = S.cand; S.rear.angle = Math.PI; clink(false); buzz(10); S.burst = t;
    return true;
  }
  if (!det.box) hint('Turn the bottle round');
  return false;
}
function drawLabelSweep(t){
  if (t - (S.stepIn || 0) < LABEL_IN) return drawStepChange(t, (t - (S.stepIn || 0))/LABEL_IN);
  const r = sweepRect(), L = labelRect();
  dimOutside(() => rrect(cx2, { x: 0, y: r.y, w: vw, h: r.h, r: 0 }, true));
  cx2.save();
  // the middle strip that is being laid down, and an arrow showing which way to go
  const R = RET(), col = S.swFast ? '#e8a33d' : '#78dc8c';
  cx2.strokeStyle = col; cx2.lineWidth = 3; cx2.setLineDash([10, 8]);
  cx2.beginPath(); cx2.moveTo(R.x, L.y + 8); cx2.lineTo(R.x, L.y + L.h - 8); cx2.stroke(); cx2.setLineDash([]);
  const a = reduced ? 0 : (t*1.2) % 1, ay = L.y + L.h + 34, ax = R.x - 60 + a*120;
  cx2.globalAlpha = 0.9; cx2.fillStyle = 'rgba(246,231,200,.95)'; cx2.beginPath();
  cx2.moveTo(ax + 16, ay); cx2.lineTo(ax - 8, ay - 13); cx2.lineTo(ax - 8, ay + 13); cx2.closePath(); cx2.fill();
  cx2.restore();
}
function drawRear(t){
  if (t - (S.stepIn || 0) < LABEL_IN){
    const R = RET(), k = (t - (S.stepIn || 0))/LABEL_IN;
    cx2.save(); cx2.globalAlpha = clamp(k*4, 0, 1)*clamp((1 - k)*5, 0, 1); cx2.textAlign = 'center'; cx2.textBaseline = 'middle';
    cx2.fillStyle = 'rgba(18,12,7,.7)'; const bw = 270, bh = 86; rrect(cx2, { x: R.x - bw/2, y: R.y - bh/2, w: bw, h: bh, r: 20 }); cx2.fill();
    cx2.fillStyle = '#f6e7c8'; cx2.font = '700 28px -apple-system, system-ui, sans-serif'; cx2.fillText('Now the back', R.x, R.y - 13);
    cx2.fillStyle = '#c9b48e'; cx2.font = '600 17px -apple-system, system-ui, sans-serif'; cx2.fillText('Turn the bottle round', R.x, R.y + 20);
    cx2.restore(); return;
  }
  return drawBottleGuide(t);
}

// A picture straight from the camera at its full resolution: for the label, a crop round it; for the
// whole bottle, a strip the full height of the view.
function grabShot(kind, bx){
  const R = RET(), b = bx || det.box || { x0: vw*0.3, x1: vw*0.7, y0: vh*0.15, y1: vh*0.85 };
  let r;
  if (kind === 'label' && bx){ const m = vw*0.03; r = { x: b.x0 - m, y: b.y0, w: b.x1 - b.x0 + 2*m, h: b.y1 - b.y0 }; }
  else if (kind === 'label'){ const L = labelRect(), mx = L.w*0.12, my = L.h*0.18; r = { x: L.x - mx, y: L.y - my, w: L.w + 2*mx, h: L.h + 2*my }; }   // the frame, with a margin
  else { const half = Math.max((b.x1 - b.x0)*0.8, vw*0.2); r = { x: (b.x0+b.x1)/2 - half, y: 0, w: half*2, h: vh }; }
  r.x = clamp(r.x, 0, vw - 10); r.w = Math.min(r.w, vw - r.x); r.y = clamp(r.y, 0, vh - 10); r.h = Math.min(r.h, vh - r.y);
  const c = grabView(r, kind === 'whole' ? 2800 : 3000);
  return { c, r, kp: { x: clamp((R.x - r.x)/r.w, .05, .95), y: clamp((R.y - r.y)/r.h, .05, .95) } };
}

// Cut the whole-bottle picture out now, and check the cap and base are both inside it.
function verifyWhole(shot){
  const v = { state:'pending', t: now() }; S.verify = v;
  if (mode==='demo' || !window.MMCutout?.cutCanvas){ v.state = mode==='demo' ? 'ok' : 'skip'; return; }
  MMCutout.cutCanvas(shot.c, shot.kp, 1600).then(res => {
    if (S.verify !== v) return;
    const b = res.box || {}, e = 0.006;
    v.res = res;
    if (b.top <= e) v.why = 'cap'; else if (b.bot >= 1-e) v.why = 'base'; else if (b.left <= e || b.right >= 1-e) v.why = 'side';
    else if (res.raw && res.raw.asym > 0.6) v.why = 'shape';   // the outline took in something beside the bottle: one more go
    else if (!hasNeck(res.prof)) v.why = 'cap';   // no narrow neck on top: the cap or neck is missing
    v.state = v.why ? 'bad' : 'ok';
  }).catch(err => { if (S.verify === v){ v.state = 'error'; v.err = String(err && err.message || err); } });
}

// A whole bottle narrows to a neck: rows in the top third at most 45% of the widest, 6% of the height or more.
function hasNeck(prof){
  const hw = prof && prof.hw; if (!hw || !hw.length) return true;
  const mx = Math.max(...hw), n = Math.round(hw.length * 0.35);
  let k = 0; for (let i = 0; i < n; i++) if (hw[i] > 0 && hw[i] <= mx * 0.45) k++;
  return k / hw.length >= 0.06;
}

// If the cut-out check found the cap or base cut off, only the step back needs doing again, a little further.
function retakeIfBad(){
  const v = S.verify;
  if (!v || v.state !== 'bad') return false;
  if ((S.tries = (S.tries || 0) + 1) > 2){ v.state = 'ok'; return false; } // asked twice: keep the best there is
  if (v.why === 'base') S.tightBot = (S.tightBot||0) + 1; else if (v.why !== 'shape') S.tight = (S.tight||0) + 1;
  S.retake = v.why;   // no new words: it just asks for a little more pulling back
  S.whole = null; S.sides = []; S.verify = null; dotsReset(['cap', 'base', 'left', 'right']); buzz([30,60,30]); startStep('back');
  return true;
}

/* ---------- the two side pictures ----------
   3 "Move round to the left", 4 "Now round to the right": keeping the bottle in the middle, the phone goes a
   little way round it each side, and a picture is taken by itself at about 25 degrees. These are what the
   bottle page shows when you turn the bottle, and they see the label's edges (the strength, the size).
   How far round you are is measured from the label: a small grey strip across it is compared with the
   straight-on picture turned by each angle (see MMTurn.estimate). */
const SIDE = 0.3, SIDE_MAX = 0.9, SIDE_WAIT = 9, SIDE_HOLD = 0.25, FAST = 1.4;
const GW = 48, GH = 32, bcv = document.createElement('canvas'), bctx = bcv.getContext('2d', { willReadFrequently:true });
bcv.width = GW; bcv.height = GH;
function strip(draw, box, rel){
  const bw = box.x1 - box.x0, bh = box.y1 - box.y0, yc = box.y0 + rel*bh, hh = Math.max(8, bh*0.11);
  const sx = GW/bw, sy = GH/(2*hh);
  bctx.setTransform(1,0,0,1,0,0); bctx.fillStyle = '#000'; bctx.fillRect(0,0,GW,GH);
  bctx.setTransform(sx,0,0,sy,-box.x0*sx,-(yc-hh)*sy); draw(bctx); bctx.setTransform(1,0,0,1,0,0);
  const d = bctx.getImageData(0,0,GW,GH).data, g = new Float32Array(GW*GH);
  for (let i=0,j=0;i<g.length;i++,j+=4) g[i] = d[j]*0.3 + d[j+1]*0.59 + d[j+2]*0.11;
  return { g, gw: GW, gh: GH };
}
// the straight-on strip, from the whole-bottle picture just taken
function sideRef(w, rel){
  w.ref = null; const b = w.box; if (!b || mode==='demo' || !window.MMTurn) return;
  w.rel = rel ?? clamp((RET().y - b.y0)/(b.y1 - b.y0), 0.3, 0.8);
  try { w.ref = strip(ctx => ctx.drawImage(w.c, w.r.x, w.r.y, w.r.w, w.r.h), b, w.rel); } catch { w.ref = null; }
}
/* ---------- tracking dots ----------
   Every scan has the same five dots, stuck to the bottle in the camera view: the middle of the label, the cap,
   the base, and the label's left and right edges. A dot turns green only once its part has been captured still
   and sharp; if the phone moves too fast its ring empties again. The edge dots sit on the round of the label,
   so as you move round the bottle they slide towards the middle: move the phone towards a dot and it comes to
   the crosshair, in either order. */
const EDGE = 0.62, DOT_IDS = ['label', 'cap', 'base', 'left', 'right'];
function dotsReset(ids){ S.dots = S.dots || {}; for (const k of ids) S.dots[k] = 0; }
function dotDone(id, v=1){ if (!S.dots[id]){ S.dots[id] = v; if (v === 1) S.dotPop = { id, t: now() }; } }
function startSide(){
  startStep('side'); S.sidePhi = 0; S.sideScore = 0; S.lastEst = 0; S.estAt = 0; S.rate = 0; S.fast = false;
  S.sideHold = { left: 0, right: 0 }; S.sideCand = { left: null, right: null }; S.sideSc = { left: 0, right: 0 }; S.target = '';
}
// Returns true once both edge dots are done (or can't be done).
function stepSide(t, dt){
  const R = RET(), b = det.box, w = S.whole;
  if (mode==='demo'){
    const tt = t - S.t0, goal = !S.dots.left ? 0.6 : !S.dots.right ? -0.6 : 0;
    S.sidePhi += clamp(goal - S.sidePhi, -dt*0.7, dt*0.7); S.sideScore = 1; void tt;
  }
  else if (!w || !w.ref || det.off){ dotDone('left', 'skip'); dotDone('right', 'skip'); return true; }
  else if (b && t - S.lastEst > 0.1){
    const [sw,sh] = srcDims();
    if (sw){
      const e = MMTurn.estimate(w.ref, strip(ctx => drawCover(ctx, video, sw, sh, vw, vh, mode==='camera'?rot:0), b, w.rel), SIDE_MAX, 0.035);
      S.sideScore = e.score;
      if (e.score > 0.45){
        const prev = S.sidePhi, gap = t - (S.estAt || t);
        S.sidePhi = lerp(S.sidePhi, e.phi, 0.6);
        if (gap > 0) S.rate = lerp(S.rate, Math.abs(S.sidePhi - prev)/gap, 0.5);
        S.estAt = t;
      }
    }
    S.lastEst = t;
  }
  // moving round towards the left brings the label's left edge to the middle (and the other way)
  const id = S.sidePhi > 0 ? 'left' : 'right', a = Math.abs(S.sidePhi);
  const inside = mode==='demo' || (b && b.x0 > vw*0.01 && b.x1 < vw*0.99 && b.y0 > vh*0.01 && b.y1 < vh*0.99);
  const reached = !S.dots[id] && a >= SIDE && a <= SIDE_MAX && inside && S.sideScore > 0.4;
  S.fast = mode !== 'demo' && (S.rate > FAST || vis.moving >= 0.9 || vis.diff >= 10);
  S.ok = reached && !S.fast; S.target = reached ? id : '';
  for (const k of ['left', 'right']) if (k !== id || !reached) S.sideHold[k] = Math.max(0, S.sideHold[k] - dt*2);
  if (reached){
    if (S.fast){ S.sideHold[id] = Math.max(0, S.sideHold[id] - dt*3); S.dotWarn = t; }
    else {
      S.sideHold[id] += dt;
      if (t - S.lastSharp > 0.08){ S.lastSharp = t; S.sc = sharpNative(R.x, R.y); }
      if ((!S.sideCand[id] || S.sc > S.sideSc[id]*1.02) && t - S.lastGrab > 0.12){
        const c = grabShot('whole'); c.angle = S.sidePhi; S.sideCand[id] = c; S.sideSc[id] = S.sc; S.lastGrab = t;
      }
      if (S.sideHold[id] >= SIDE_HOLD && S.sideCand[id]){
        S.sides.push(S.sideCand[id]); dotDone(id); clink(false); buzz(10); S.burst = t; S.sideHold[id] = 0;
      }
    }
  }
  S.hold = reached ? S.sideHold[id] : 0;
  const left = (S.dots.left ? 0 : 1) + (S.dots.right ? 0 : 1);
  hint(reached ? (S.fast ? 'Slower' : 'Hold still') : left === 2 ? 'Move round it a little, either way' : 'Now a little round the other way');
  if (!left) return true;
  if (t - S.t0 > SIDE_WAIT){ dotDone('left', 'skip'); dotDone('right', 'skip'); return true; }
  return false;
}

/* ---------- the dot net ----------
   Back to basics: find the bottle's outline, find the label on it, and cover both with a net of dots. Each dot
   fills in once its part of the bottle has been in view for a moment while the phone isn't moving fast; the
   label's dots (closer together) also need the phone near enough to read it. Move about naturally until
   every dot is filled. There are no steps to pass: the pictures are taken by themselves at the best moments,
   the whole bottle when all of it is in view, the label close up, and a view from each side if you happen to
   go round a little.
   The net is fixed to the bottle: it is laid out once, from the first good view of the whole bottle, and from
   then on follows the outline the model finds (and the picture's movement in between). */
const NET_SEEN = 0.2, NET_CLOSE = 0.25, NET_STEP = 0.4, NET_LSTEP = 0.3;
const VIEW_T = () => vh*0.07, VIEW_B = () => vh*0.88;
function startNet(){
  startStep('net');
  S.net = { M: null, P: null, dots: [], lockN: 0, lockBox: null, lockT: 0, lastNew: now(), track: { x: S.track.x, y: S.track.y }, wholeSc: 0, labelSc: 0, sideSc: { l: 0, r: 0 }, sideCand: { l: null, r: null }, lastGrab: 0, lastWhole: 0, lastLabel: 0, lastEst: 0, phi: 0, fast: false, seenAll: 0 };
  S.whole = null; S.label = null; S.sides = []; S.tight = 0; S.tightBot = 0;
}
// how busy each row of the small picture is inside the outline: labels have print, glass mostly doesn't
function rowEnergy(rows, k){
  const W = dcv.width, H = dcv.height; let d;
  try { d = dctx.getImageData(0, 0, W, H).data; } catch { return null; }
  const g = (x, y) => { const i = (y*W + x)*4; return d[i]*0.3 + d[i+1]*0.59 + d[i+2]*0.11; };
  return rows.map(([y, l, r]) => {
    const yy = clamp(Math.round(y*k), 1, H - 2), w = r - l, x0 = clamp(Math.round((l + w*0.15)*k), 1, W - 2), x1 = clamp(Math.round((r - w*0.15)*k), 1, W - 2);
    let e = 0, n = 0;
    for (let x = x0; x <= x1; x++){ e += Math.abs(g(x+1, yy) - g(x-1, yy)) + Math.abs(g(x, yy+1) - g(x, yy-1)); n++; }
    return n ? e/n : 0;
  });
}
function demoRows(b){
  const out = [], h = b.y1 - b.y0, w = b.x1 - b.x0, cx = (b.x0 + b.x1)/2;
  for (let i = 0; i <= 60; i++){
    const f = i/60, y = b.y0 + f*h; if (y < 0 || y > vh) continue;
    const hw = f < 0.22 ? w*0.17 : f < 0.36 ? w*(0.17 + 0.33*(f - 0.22)/0.14) : w/2;
    out.push([y, Math.max(0, cx - hw), Math.min(vw, cx + hw)]);
  }
  return out;
}
const median = (a) => { if (!a.length) return 0; const b = a.slice().sort((x, y) => x - y); return b[b.length >> 1]; };
const clippedX = (l, r) => l <= vw*0.012 || r >= vw*0.988;

// Lay the net out from a view with the whole bottle in it (rows: [y, left, right] in screen points).
function buildNet(rows, energy){
  const top = rows[0][0], bot = rows[rows.length - 1][0], hgt = bot - top;
  const mid = rows.filter(([y]) => y > top + hgt*0.4 && y < top + hgt*0.85);
  const r = median(mid.map(([, l, rr]) => (rr - l)/2)), cxRef = median(mid.map(([, l, rr]) => (l + rr)/2));
  if (!(r > 4)) return null;
  // did the model catch the neck? If the top is nearly as wide as the body, it stopped at the shoulders:
  // the net carries on upwards for a neck and cap of a usual size
  const topRows = rows.filter(([y]) => y < top + hgt*0.08), topW = median(topRows.map(([, l, rr]) => rr - l));
  const guess = topW > 1.1*r ? 1.4*r : 0, y0 = top - guess, H = (bot - y0)/r;
  const N = 48, prof = [];
  const topC = median(topRows.map(([, l, rr]) => (l + rr)/2));
  for (let i = 0; i <= N; i++){
    const y = y0 + (i/N)*(bot - y0);
    if (y < top){ prof.push({ c: (topC - cxRef)/r, hw: 0.4 }); continue; }
    let best = rows[0]; for (const row of rows) if (Math.abs(row[0] - y) < Math.abs(best[0] - y)) best = row;
    prof.push({ c: ((best[1] + best[2])/2 - cxRef)/r, hw: Math.max(0.12, (best[2] - best[1])/2/r) });
  }
  // the label: the busiest stretch of the body below the shoulders, about 40% of its height
  const shoulderY = (rows.find(([, l, rr]) => rr - l >= 1.7*r) || rows[0])[0];
  const bodyLen = bot - shoulderY, win = bodyLen*0.42;
  let lab = { y0: shoulderY + bodyLen*0.35, y1: shoulderY + bodyLen*0.77 };
  if (energy && energy.length === rows.length && bodyLen > 0){
    let best = -1;
    for (let a = shoulderY; a + win <= bot - bodyLen*0.04; a += bodyLen*0.02){
      let e = 0, n = 0;
      rows.forEach(([y], i) => { if (y >= a && y <= a + win){ e += energy[i]; n++; } });
      if (n && e/n > best){ best = e/n; lab = { y0: a, y1: a + win }; }
    }
  }
  const F = (y) => (y - y0)/(bot - y0);
  const M = { H, prof, topF: F(top), label: { f0: F(lab.y0), f1: F(lab.y1) } };
  const dots = [];
  const profAt = (f) => M.prof[clamp(Math.round(f*N), 0, N)];
  const addRow = (f, step, isLabel) => {
    const { hw } = profAt(f), n = Math.max(1, Math.floor(1.7*hw/step) + 1);
    for (let i = 0; i < n; i++) dots.push({ f, u: n === 1 ? 0 : -0.85 + 1.7*i/(n - 1), label: isLabel, seen: 0, done: false });
  };
  let f = 0.025;
  while (f < 0.975){
    const inLabel = f >= M.label.f0 && f <= M.label.f1, step = inLabel ? NET_LSTEP : NET_STEP;
    addRow(f, step, inLabel); f += step/H;
  }
  M.N = N; M.profAt = profAt;
  return { M, dots, pose: { cx: cxRef, s: r, y0 } };
}
// where a point of the bottle is on screen now
function netXY(P, M, f, u){ const p = M.profAt(f); return [P.cx + (p.c + u*p.hw)*P.s, P.y0 + f*M.H*P.s]; }
function netBox(P, M){
  let w = 0; for (const p of M.prof) w = Math.max(w, Math.abs(p.c) + p.hw);
  return { x0: P.cx - w*P.s, x1: P.cx + w*P.s, y0: P.y0, y1: P.y0 + M.H*P.s };
}
// follow the bottle: a new outline from the model, carried forward by how the picture moved since it was taken
function netPose(n){
  const rows = det.rows, M = n.M, P = n.P;
  if (det.fresh && rows && rows.length > 3){
    det.fresh = false;
    const top = rows[0][0], bot = rows[rows.length - 1][0];
    const ok = rows.filter(([, l, r]) => !clippedX(l, r));
    // the width of the body: rows that aren't the neck and aren't cut off at the sides
    const wide = ok.filter(([, l, r]) => r - l > 0.6*Math.max(...ok.map(([, a, b]) => b - a)));
    const sNew = wide.length > 2 ? median(wide.map(([, l, r]) => (r - l)/2)) : P.s;
    const cNew = wide.length > 2 ? median(wide.map(([, l, r]) => (l + r)/2)) : P.cx;
    let y0;
    if (bot < vh*0.985) y0 = bot - M.H*sNew;
    else if (top > vh*0.015) y0 = top - M.topF*M.H*sNew;
    else y0 = vh/2 + (P.y0 - vh/2)*(sNew/P.s);
    const dx = S.track.x - (det.trackAt?.x ?? S.track.x), dy = S.track.y - (det.trackAt?.y ?? S.track.y);
    // a look that disagrees a lot with where the bottle was followed to (the model sometimes sees just the
    // label) is ignored, unless the next few agree with it
    const odd = Math.abs(sNew/P.s - 1) > 0.6 || Math.abs(y0 + dy - P.y0) > 0.2*M.H*P.s;
    n.odd = odd ? (n.odd || 0) + 1 : 0;
    if (!odd || n.odd >= 3){
      const k = n.odd >= 3 || mode === 'demo' ? 1 : 0.6; n.odd = 0;
      P.s = lerp(P.s, sNew, k); P.cx = lerp(P.cx, cNew + dx, k); P.y0 = lerp(P.y0, y0 + dy, k);
    } else if (Math.abs(sNew/P.s - 1) < 0.35) P.cx = lerp(P.cx, cNew + dx, 0.5);
    n.seenAt = now();
  } else if (det.fresh) { det.fresh = false; }
  // in between, follow the picture's own movement
  P.cx += S.track.x - n.track.x; P.y0 += S.track.y - n.track.y;
  n.track = { x: S.track.x, y: S.track.y };
}
function inView(x, y, f){
  const top = VIEW_T() + (f < 0.15 ? (S.tight||0)*vh*0.05 : 0), bot = VIEW_B() - (f > 0.85 ? (S.tightBot||0)*vh*0.04 : 0);
  return x > 6 && x < vw - 6 && y > top && y < bot;
}
// Returns true once every dot is filled (or nearly all and nothing new for a while) and the pictures are in.
function stepNet(t, dt){
  const n = S.net, rows = det.rows, R = RET();
  n.track = n.track || { x: S.track.x, y: S.track.y };
  if (!n.M){
    // waiting for a first view of the whole bottle, still enough for two looks in a row to agree
    if (det.off){ hint('Point at a bottle'); return false; }
    if (det.fresh && rows && rows.length > 6){
      det.fresh = false;
      const b = det.box, whole = b.y0 > vh*0.02 && b.y1 < vh*0.98 && !clippedX(b.x0, b.x1);
      const same = n.lockBox && Math.abs(b.y1 - n.lockBox.y1) < vh*0.05 && Math.abs(b.x0 + b.x1 - n.lockBox.x0 - n.lockBox.x1) < vw*0.06 && Math.abs((b.x1 - b.x0) - (n.lockBox.x1 - n.lockBox.x0)) < vw*0.06;
      n.lockN = whole ? (same ? n.lockN + 1 : 1) : 0; n.lockBox = whole ? { ...b } : null;
      if (n.lockN >= 2){
        const built = buildNet(rows, det.energy);
        if (built){ n.M = built.M; n.dots = built.dots; n.P = built.pose; n.lockT = t; n.lastNew = t; n.track = { x: S.track.x, y: S.track.y }; clink(false); buzz(8); }
      }
    }
    n.track = { x: S.track.x, y: S.track.y };
    hint(det.box ? 'Fit the whole bottle in view' : 'Point at a bottle');
    return false;
  }
  netPose(n);
  const M = n.M, P = n.P, fresh = t - (n.seenAt || n.lockT) < 1;
  n.fast = mode !== 'demo' && (vis.moving >= 1.8 || vis.diff >= 18);
  const close = P.s >= vw*NET_CLOSE, steady = !n.fast && fresh;
  let newDots = 0, openIn = 0, openLabel = 0, openAbove = 0, openBelow = 0, done = 0;
  for (const d of n.dots){
    if (d.done){ done++; continue; }
    const [x, y] = netXY(P, M, d.f, d.u), iv = inView(x, y, d.f);
    if (d.label) openLabel++;
    if (!iv){ if (y < VIEW_T() + 30) openAbove++; else if (y > VIEW_B() - 30) openBelow++; continue; }
    if (d.label && !close) continue;
    openIn++;
    if (steady){ d.seen += dt; if (d.seen >= NET_SEEN){ d.done = true; newDots++; done++; } }
    else d.seen = Math.max(0, d.seen - dt*0.5);
  }
  if (newDots){ n.lastNew = t; if (!reduced) S.netPing = t; }
  const total = n.dots.length; n.frac = total ? done/total : 0;

  // the pictures: the whole bottle whenever all of it is in view; the label when close and all of it in view
  const box = netBox(P, M);
  const allIn = n.dots.every(d => d.label || (([x, y]) => inView(x, y, d.f))(netXY(P, M, d.f, d.u)));
  const lab0 = P.y0 + M.label.f0*M.H*P.s, lab1 = P.y0 + M.label.f1*M.H*P.s;
  const labIn = close && box.x0 > 2 && box.x1 < vw - 2 && lab0 > VIEW_T() - 10 && lab1 < VIEW_B() + 10;
  if (steady && allIn && t - n.lastWhole > 0.25){
    const sc = sharpNative(P.cx, (lab0 + lab1)/2)*P.s;
    if (!S.whole || sc > n.wholeSc*1.04){ S.whole = grabShot('whole', box); S.whole.box = { ...box }; n.wholeSc = sc; n.lastWhole = t;
      S.whole.rel = clamp(((lab0 + lab1)/2 - box.y0)/(box.y1 - box.y0), 0.3, 0.85); sideRef(S.whole, S.whole.rel); n.sideSc = { l: 0, r: 0 }; n.sideCand = { l: null, r: null }; }
  }
  if (steady && labIn && t - n.lastLabel > 0.25){
    const sc = sharpNative(P.cx, (lab0 + lab1)/2)*P.s;
    if (!S.label || sc > n.labelSc*1.04){ const pad = (lab1 - lab0)*0.1;
      S.label = grabShot('label', { x0: box.x0, x1: box.x1, y0: lab0 - pad, y1: lab1 + pad }); n.labelSc = sc; n.lastLabel = t; }
  }
  // a view from each side, if you happen to go round a little (never asked for)
  if (S.whole && S.whole.ref && steady && allIn && t - n.lastEst > 0.15 && mode !== 'demo'){
    n.lastEst = t;
    const [sw, sh] = srcDims();
    if (sw){
      const e = MMTurn.estimate(S.whole.ref, strip(ctx => drawCover(ctx, video, sw, sh, vw, vh, mode==='camera'?rot:0), box, S.whole.rel), SIDE_MAX, 0.035);
      if (e.score > 0.5){ n.phi = e.phi;
        const k = e.phi > 0 ? 'l' : 'r', a = Math.abs(e.phi);
        if (a >= 0.35 && a <= SIDE_MAX && t - n.lastGrab > 0.25){
          const sc = sharpNative(P.cx, (lab0 + lab1)/2)*a;
          if (!n.sideCand[k] || sc > n.sideSc[k]*1.05){ const c = grabShot('whole', box); c.angle = e.phi; n.sideCand[k] = c; n.sideSc[k] = sc; n.lastGrab = t; }
        }
      }
    }
  }

  // what to say: the one thing that would fill the most open dots
  let words;
  if (n.fast) words = 'Slower';
  else if (!fresh) words = 'Point at the bottle';
  else if (openLabel && !close && !openAbove && !openBelow) words = 'Closer to the label';
  else if (openAbove && openBelow) words = 'Back a little';
  else if (openAbove) words = 'Show the top';
  else if (openBelow) words = 'Show the base';
  else if (openLabel && !close) words = 'Closer to the label';
  else if (openIn) words = 'Hold steady';
  else if (!S.whole) words = 'Back a little';
  else words = 'Move slowly over the open dots';
  hint(words);

  const quiet = t - n.lastNew;
  const finished = (n.frac >= 1 && S.whole && (S.label || quiet > 1.5)) || (n.frac >= 0.9 && S.whole && quiet > 3);
  if (finished){ S.sides = ['l', 'r'].map(k => n.sideCand[k]).filter(Boolean); return true; }
  return false;
}
// the cut-out found the cap or the base cut off: open those dots again and leave more room there
function netRetake(){
  const v = S.verify;
  if (!v || v.state !== 'bad') return false;
  const n = S.net;
  if (v.why === 'base') S.tightBot = (S.tightBot||0) + 1; else S.tight = (S.tight||0) + 1;
  for (const d of n.dots) if ((v.why === 'base' ? d.f > 0.85 : v.why === 'cap' ? d.f < 0.15 : Math.abs(d.u) > 0.6)){ d.done = false; d.seen = 0; }
  S.whole = null; n.wholeSc = 0; S.verify = null; buzz([30,60,30]);
  S.phase = 'net'; S.t0 = now(); n.lastNew = now();
  return true;
}
function drawNet(t){
  const n = S.net, R = RET();
  cx2.save(); cx2.globalAlpha = 1;
  if (!n.M){
    // the outline the model sees now, dashed, until the whole bottle is in view
    const rows = det.rows;
    if (rows && rows.length > 2){
      cx2.setLineDash([6, 6]); cx2.lineWidth = 2.5; cx2.strokeStyle = 'rgba(246,231,200,.85)';
      cx2.beginPath(); rows.forEach(([y, l], i) => i ? cx2.lineTo(l, y) : cx2.moveTo(l, y));
      for (let i = rows.length - 1; i >= 0; i--) cx2.lineTo(rows[i][2], rows[i][0]);
      cx2.closePath(); cx2.stroke(); cx2.setLineDash([]);
    }
    cx2.strokeStyle = 'rgba(246,231,200,.9)'; cx2.lineWidth = 3; cx2.beginPath(); cx2.arc(R.x, R.y, 22, 0, 7); cx2.stroke();
    cx2.restore(); return;
  }
  const M = n.M, P = n.P;
  // the outline, following the bottle
  cx2.lineWidth = 2; cx2.strokeStyle = 'rgba(246,231,200,.55)'; cx2.beginPath();
  for (let i = 0; i <= M.N; i++){ const [x, y] = netXY(P, M, i/M.N, -1); i ? cx2.lineTo(x, y) : cx2.moveTo(x, y); }
  for (let i = M.N; i >= 0; i--){ const [x, y] = netXY(P, M, i/M.N, 1); cx2.lineTo(x, y); }
  cx2.closePath(); cx2.stroke();
  // the label, marked with corners
  const [lx0, ly0] = netXY(P, M, M.label.f0, -1.08), [lx1, ly1] = netXY(P, M, M.label.f1, 1.08), L = Math.min(18, (lx1 - lx0)*0.2);
  cx2.strokeStyle = '#e8a33d'; cx2.lineWidth = 3; cx2.lineCap = 'round';
  for (const [x, y, sx, sy] of [[lx0, ly0, 1, 1], [lx1, ly0, -1, 1], [lx0, ly1, 1, -1], [lx1, ly1, -1, -1]]){ cx2.beginPath(); cx2.moveTo(x, y + sy*L); cx2.lineTo(x, y); cx2.lineTo(x + sx*L, y); cx2.stroke(); }
  cx2.font = '600 11px system-ui, sans-serif'; cx2.fillStyle = '#e8a33d'; cx2.textBaseline = 'bottom'; cx2.fillText('LABEL', lx0 + 2, ly0 - 4);
  // the dots
  const rd = clamp(P.s*0.07, 2.5, 6);
  for (const d of n.dots){
    const [x, y] = netXY(P, M, d.f, d.u);
    if (x < -10 || x > vw + 10 || y < -10 || y > vh + 10) continue;
    const r = d.label ? rd*0.9 : rd;
    if (d.done){ cx2.fillStyle = '#78dc8c'; cx2.beginPath(); cx2.arc(x, y, r, 0, 7); cx2.fill(); }
    else {
      const p = clamp(d.seen/NET_SEEN, 0, 1);
      cx2.fillStyle = 'rgba(0,0,0,.35)'; cx2.beginPath(); cx2.arc(x, y, r + 1.5, 0, 7); cx2.fill();
      cx2.strokeStyle = d.label ? '#f3c27a' : 'rgba(246,231,200,.95)'; cx2.lineWidth = 1.6; cx2.beginPath(); cx2.arc(x, y, r, 0, 7); cx2.stroke();
      if (p > 0){ cx2.fillStyle = `rgba(120,220,140,${0.3 + 0.6*p})`; cx2.beginPath(); cx2.arc(x, y, r*p, 0, 7); cx2.fill(); }
    }
  }
  // the circle in the middle fills as the net does
  const f = n.frac || 0;
  for (const [w, c] of [[7, 'rgba(0,0,0,.45)'], [3, 'rgba(246,231,200,.9)']]){ cx2.strokeStyle = c; cx2.lineWidth = w; cx2.beginPath(); cx2.arc(R.x, R.y, 22, 0, 7); cx2.stroke(); }
  if (f > 0){ cx2.strokeStyle = '#78dc8c'; cx2.lineWidth = 5; cx2.beginPath(); cx2.arc(R.x, R.y, 22, -Math.PI/2, -Math.PI/2 + f*Math.PI*2); cx2.stroke(); }
  if (S.phase === 'check'){ const a = t*5; cx2.strokeStyle = '#e8a33d'; cx2.lineWidth = 5; cx2.beginPath(); cx2.arc(R.x, R.y, 22, a, a + 1.6); cx2.stroke(); }
  cx2.restore();
}

function step(t, dt){
  if (mode==='demo') demoDrive(t, dt); else analyse(t);
  if (S.phase === 'net' || S.phase === 'label' || S.phase === 'back' || S.phase === 'rear' || S.phase === 'sweep' || S.phase === 'side' || S.phase === 'next') detectTick(t);
  S.rotPh += dt * (reduced ? 0 : 0.35);

  if (S.phase === 'search'){ startStep('back'); S.whole = null; S.label = null; S.rear = null; S.sides = []; S.tries = 0; }
  if (S.phase === 'net'){
    if (stepNet(t, dt)){ verifyWhole(S.whole); S.phase = 'check'; S.t0 = t; clink(false); buzz(10); }
  }
  else if (S.phase === 'label'){
    if (stepLabel(t, dt)){ S.label = S.cand; dotDone('label'); clink(false); buzz(10); S.burst = t; S.phase = 'check'; S.t0 = t; }
  }
  else if (S.phase === 'back'){
    if (stepAim(t, dt, 'whole')){
      S.whole = S.cand; S.whole.box = det.box ? { ...det.box } : null; sideRef(S.whole);
      clink(false); buzz(10); S.burst = t; verifyWhole(S.whole); S.retake = ''; S.sides = [];
      dotDone('cap'); dotDone('base');
      // step 2, the label close up (the cut-out check runs meanwhile); a redo of step 1 keeps the label
      if (S.label){ S.phase = 'check'; S.t0 = t; } else startSweep(t);
    }
  }
  else if (S.phase === 'sweep'){
    if (stepSweep(t, dt)){ dotDone('label'); clink(false); buzz(10); S.burst = t; startRear(t); }
  }
  else if (S.phase === 'rear'){
    if (stepRear(t, dt)){ S.phase = 'check'; S.t0 = t; }
  }
  else if (S.phase === 'side'){
    if (retakeIfBad()) {}
    else {
      if (stepSide(t, dt)){ S.phase = 'check'; S.t0 = t; }
    }
  }
  else if (S.phase === 'check'){
    const v = S.verify || { state:'skip' };
    hint('Checking');
    if (S.net && S.net.M){ if (netRetake()) {} else if (v.state === 'ok' || v.state === 'skip' || v.state === 'error' || t - v.t > 12){ S.phase = 'done'; S.t0 = t; S.doneAt = t; } }
    else if (retakeIfBad()) {}
    else if (v.state === 'ok' || v.state === 'skip' || v.state === 'error' || t - v.t > 12){ S.phase = 'done'; S.t0 = t; S.doneAt = t; }
  }
  else if (S.phase === 'done'){
    hint('Got it');
    S.sweep = clamp((t - S.t0)/0.55, 0, 1);
    if (S.sweep >= 1 && !S.captured){ S.captured = true; capture(); clink(true); buzz([12,40,18]); }
    if (t - S.t0 > 1.15){ S.phase = 'next'; S.t0 = t; S.movedSince = 0; S.sawGone = false; }
  }
  else if (S.phase === 'next'){
    hint('Next bottle');
    // wait for a different bottle: the view has moved on, or this bottle left the view and another came in
    if (!det.box) S.sawGone = true;
    const moved = mode==='demo' ? cam.x > vw*0.92 : (S.movedSince > vw*0.45 || (S.sawGone && det.box));
    if (moved && t - S.t0 > 0.8){
      if (mode==='demo'){ demoIdx = (demoIdx+1) % DEMO.length; demoGlare = 0; }
      resetScan(); S.t0 = t;
    }
  }
  if (demoGlare > 0) demoGlare = Math.max(0, demoGlare - dt*0.55);
}

// pretend hand movement for the demo
function demoDrive(t, dt){
  if (S.phase === 'next'){ camGoal.x = vw*1.1; } else if (S.phase !== 'done'){ camGoal.x = 0; camGoal.y = 0; }
  const kx = 12, damp = 6.6, wob = reduced ? 0 : 1;
  const gx = camGoal.x + wob*Math.sin(t*1.7)*4 + wob*Math.sin(t*4.1)*1.5, gy = camGoal.y + wob*Math.cos(t*1.3)*3;
  cam.vx += ((gx - cam.x)*kx - cam.vx*damp)*dt; cam.vy += ((gy - cam.y)*kx - cam.vy*damp)*dt;
  cam.x += cam.vx*dt; cam.y += cam.vy*dt;
}

/* ---------- drawing the guide ---------- */
function coverageAt(y, th){
  // how "scanned" this bit of the bottle is: rises with the amber fill line
  const fy = 0.02 + S.fillShown*0.92;
  let c = y < fy ? 1 : clamp(1 - (y - fy)/0.06, 0, 1);
  for (const tg of (S.targets||[])) if (tg.hit){
    const dd = Math.hypot((y - tg.y)*3, Math.atan2(Math.sin(th - tg.th), Math.cos(th - tg.th)));
    c = Math.max(c, clamp(1 - dd/0.9, 0, 1)*0.85);
  }
  return c;
}
function drawSearch(t){
  const R = RET(), a = 0.55 + 0.25*Math.sin(t*2.2);
  // corner brackets that breathe
  const bw = vw*0.32, bh = vh*0.32, s = 1 + (reduced?0:0.025*Math.sin(t*2.2));
  cx2.save(); cx2.translate(R.x, R.y); cx2.scale(s,s);
  cx2.strokeStyle = `rgba(246,231,200,${a*0.7})`; cx2.lineWidth = 2; cx2.lineCap = 'round';
  for (const [sx,sy] of [[-1,-1],[1,-1],[-1,1],[1,1]]){
    cx2.beginPath(); cx2.moveTo(sx*bw, sy*(bh-26)); cx2.lineTo(sx*bw, sy*bh); cx2.lineTo(sx*(bw-26), sy*bh); cx2.stroke();
  }
  cx2.restore();
  // amber bubbles drifting up, like a freshly poured dram
  cx2.globalCompositeOperation = 'lighter';
  for (const b of S.bubbles){
    b.y -= 0.0025*b.s*(reduced?0.3:1); if (b.y < 0){ b.y = 1; b.x = rand(-1,1); }
    const x = R.x + b.x*bw*0.8 + Math.sin(t*1.5 + b.w)*8, y = R.y + bh - b.y*bh*2;
    const fade = Math.sin(b.y*Math.PI);
    dot(b.s>.7?SP_AMBER:SP_CREAM, x, y, 5 + b.s*6, 0.55*fade);
  }
  cx2.globalCompositeOperation = 'source-over'; cx2.globalAlpha = fadeMul;
}
function ringYs(G, n){ const top = G.shape.guideTop; return Array.from({length:n}, (_,i)=> 0.03 + i*(top-0.03)/(n-1)); }

function drawDots(t, G, k){
  // k: 0..1 lock progress. Each ring is born at the base and climbs, dots spin out from the front.
  const ys = ringYs(G, 15), breathe = 1 + (S.phase==='guide' ? 0 : 0) ;
  const tooClose = G.W > vw*0.4 ? 1 : 0, bre = 1 + (reduced?0:0.02*Math.sin(t*3))*(tooClose);
  const shimmer = S.glareHint, blur = S.blurHint;
  cx2.globalCompositeOperation = 'lighter';
  ys.forEach((y, i) => {
    const born = clamp((k - i/ys.length*0.62)/0.38, 0, 1); if (born <= 0) return;
    const spread = easeOut(born), r = prof(G.shape, y);
    const n = Math.max(10, Math.round(44*r));
    for (let j=0;j<n;j++){
      const base = (j/n)*Math.PI*2 - Math.PI, th = base*spread + S.rotPh*(G.shape.square?0.6:1);
      const p = project(G, y, th, 1.12*bre);
      if (p.d < -0.12) continue;
      const depth = (p.d + 1)/2, cov = coverageAt(y, th);
      let a = (0.18 + 0.82*depth*depth) * born;
      if (shimmer > 0.05) a *= 1 - shimmer*0.6*Math.random();
      const size = (1.6 + 2.8*depth) * (1 + blur*1.2) * (1 + cov*0.25);
      dot(SP_CREAM, p.x, p.y, size*2.2, a*(1-cov)*(1-blur*0.4));
      dot(SP_AMBER, p.x, p.y, size*2.5, a*cov*(1-blur*0.4));
    }
  });
  // the tracer that draws the bottle from base to neck as it locks on
  if (k < 1){
    const y = k*G.shape.guideTop, p = project(G, y, 0, 1.12);
    dot(SP_CREAM, p.x, p.y, 22, 0.9); dot(SP_AMBER, p.x, p.y, 40, 0.5);
  }
  cx2.globalCompositeOperation = 'source-over'; cx2.globalAlpha = fadeMul;
}

function drawRings(t, G, k){
  const ys = ringYs(G, 11), shimmer = S.glareHint, blur = S.blurHint;
  cx2.globalCompositeOperation = 'lighter'; cx2.lineCap = 'round';
  const seg = 56;
  ys.forEach((y, i) => {
    const born = clamp((k - i/ys.length*0.6)/0.4, 0, 1); if (born <= 0) return;
    const ext = easeOut(born)*Math.PI;
    let prev = null;
    for (let s=0; s<=seg; s++){
      const th = -ext + (2*ext)*(s/seg), p = project(G, y, th, 1.1);
      if (prev && p.d > -0.2){
        const depth = (p.d+1)/2, cov = coverageAt(y, th);
        let a = (0.12 + 0.88*depth*depth)*born; if (shimmer>.05) a *= 1 - shimmer*0.5*Math.random();
        const col = cov > 0.5 ? '232,163,61' : '246,231,200';
        cx2.strokeStyle = `rgba(${col},${a*0.22})`; cx2.lineWidth = 7 + blur*6;
        cx2.beginPath(); cx2.moveTo(prev.x, prev.y); cx2.lineTo(p.x, p.y); cx2.stroke();
        cx2.strokeStyle = `rgba(${col},${a*(1-blur*.5)})`; cx2.lineWidth = 1.6;
        cx2.beginPath(); cx2.moveTo(prev.x, prev.y); cx2.lineTo(p.x, p.y); cx2.stroke();
      }
      prev = p;
    }
  });
  // faint meridians, so it reads as a net that wraps the glass
  if (k > 0.5){
    const a = (k-0.5)*2;
    for (let m=0; m<6; m++){
      const th = -Math.PI/2 + m*Math.PI/5 + (S.rotPh*0.5 % (Math.PI/5));
      cx2.strokeStyle = `rgba(246,231,200,${0.16*a*((Math.cos(th)+1)/2)})`; cx2.lineWidth = 1;
      cx2.beginPath();
      for (let s=0;s<=40;s++){ const y = 0.03 + (G.shape.guideTop-0.03)*s/40, p = project(G, y, th, 1.1); s?cx2.lineTo(p.x,p.y):cx2.moveTo(p.x,p.y); }
      cx2.stroke();
    }
  }
  // the scan band sweeping up and down the bottle
  const sy = 0.05 + (G.shape.guideTop-0.1)*(0.5 + 0.5*Math.sin(t*(reduced?0.6:1.6)));
  if (k >= 1 || k > 0.2){
    for (let s=0; s<=seg; s++){
      const th = -Math.PI + 2*Math.PI*s/seg, p = project(G, sy, th, 1.12); if (p.d < 0) continue;
      dot(SP_AMBER, p.x, p.y, 9 + 6*p.d, 0.35*p.d*Math.min(1,k*1.5));
    }
  }
  cx2.globalCompositeOperation = 'source-over'; cx2.globalAlpha = fadeMul;
}

function drawPour(t, G, k, dt){
  const fy = 0.02 + S.fillShown*0.92;
  // the outline traced in light
  const top = G.shape.guideTop * easeOut(k);
  cx2.globalCompositeOperation = 'lighter';
  for (const side of [-1,1]){
    cx2.beginPath();
    for (let s=0;s<=60;s++){ const y = top*s/60, r = prof(G.shape,y)*G.W*1.1; const x = G.cx+G.tx+side*r, yy = G.base+G.ty-y*G.H; s?cx2.lineTo(x,yy):cx2.moveTo(x,yy); }
    cx2.strokeStyle = 'rgba(246,231,200,.18)'; cx2.lineWidth = 6; cx2.stroke();
    cx2.strokeStyle = 'rgba(246,231,200,.75)'; cx2.lineWidth = 1.4; cx2.stroke();
  }
  // amber liquid filling the shape as you scan
  if (S.fillShown > 0.005){
    cx2.save();
    const Gs = {...G, W:G.W*1.1};
    bottlePath(cx2, Gs, 0.02, fy); cx2.clip();
    const lg = cx2.createLinearGradient(0, G.base+G.ty, 0, G.base+G.ty - fy*G.H);
    lg.addColorStop(0, 'rgba(196,106,43,.42)'); lg.addColorStop(1, 'rgba(232,163,61,.22)');
    cx2.fillStyle = lg; cx2.fillRect(G.cx+G.tx-G.W*1.3, G.base+G.ty-G.H, G.W*2.6, G.H);
    cx2.restore();
    // the meniscus, a bright wobbling ellipse at the fill line
    const r = prof(G.shape, fy)*G.W*1.1, my = G.base+G.ty-fy*G.H, wob = reduced?0:Math.sin(t*5)*1.5;
    cx2.strokeStyle = 'rgba(255,214,140,.9)'; cx2.lineWidth = 2;
    cx2.beginPath(); cx2.ellipse(G.cx+G.tx, my+wob*0.3, r, r*TILT + wob*0.4, 0, 0, Math.PI*2); cx2.stroke();
    cx2.strokeStyle = 'rgba(232,163,61,.25)'; cx2.lineWidth = 10; cx2.stroke();
  }
  // streams of light poured down the glass
  for (const q of S.pour){
    const born = clamp((k*1.4) - (1-q.y)*0.4, 0, 1); if (born <= 0) continue;
    const py = q.y; q.y -= q.v*dt*(reduced?0.3:1)*(0.6 + 0.4*k);
    if (q.y < fy || q.y < 0.02){ q.y = G.shape.guideTop - rand(0,0.08); q.th = rand(-Math.PI, Math.PI); continue; }
    const th = q.th + S.rotPh*0.4, a = project(G, py, th, 1.12), b = project(G, q.y, th, 1.12);
    if (b.d < -0.05) continue;
    const depth = (b.d+1)/2, alpha = (0.15+0.85*depth*depth)*born*(1 - S.blurHint*0.4);
    cx2.strokeStyle = `rgba(240,180,80,${alpha*0.9})`; cx2.lineWidth = 1 + depth*1.6;
    cx2.beginPath(); cx2.moveTo(a.x, a.y - (b.y-a.y)*3); cx2.lineTo(b.x, b.y); cx2.stroke();
    dot(SP_AMBER, b.x, b.y, 4+depth*4, alpha*0.6);
  }
  cx2.globalCompositeOperation = 'source-over'; cx2.globalAlpha = fadeMul;
}

// The aiming cues: the dot to put the crosshair on, and two bars showing how wide the bottle should look.
// Corner brackets round the bottle the model sees: amber while it isn't placed yet, green when it is.
// In the pull-back step, arrows at the screen's corners point inward.
// The one target: a ring in the middle. Nothing else is drawn on the bottle.
function drawCues(t){
  const R = RET();
  if (S.phase === 'side') drawTurnArrows(t);
  const bt = t - S.burst;
  if (bt >= 0 && bt < 0.5){ const e = easeOut(bt/0.5); cx2.strokeStyle = `rgba(120,220,140,${1-e})`; cx2.lineWidth = 4; cx2.beginPath(); cx2.arc(R.x, R.y, RING + e*80, 0, 7); cx2.stroke(); }
}
// Going round: an arrow each side of the ring for the way still to go. As you go round, the ring's side
// fills green, and a tick replaces the arrow once that side's picture is taken.
function drawTurnArrows(t){
  const R = RET(), phi = S.sidePhi || 0;
  cx2.save(); cx2.lineCap = 'round'; cx2.lineJoin = 'round';
  for (const [id, sx] of [['left', -1], ['right', 1]]){
    const done = S.dots[id] === 1, skip = S.dots[id] === 'skip';
    if (skip) continue;
    const x = R.x + sx*(RING + 34), y = R.y;
    if (done){
      cx2.fillStyle = '#78dc8c'; cx2.strokeStyle = 'rgba(0,0,0,.5)'; cx2.lineWidth = 3;
      cx2.beginPath(); cx2.arc(x, y, 13, 0, 7); cx2.stroke(); cx2.fill();
      cx2.strokeStyle = '#123'; cx2.lineWidth = 2.6; cx2.beginPath(); cx2.moveTo(x - 6, y); cx2.lineTo(x - 1.5, y + 5); cx2.lineTo(x + 6.5, y - 4.5); cx2.stroke();
      continue;
    }
    // how far round towards this side (moving round to the left turns the bottle's left edge to you)
    const toward = sx < 0 ? phi : -phi, p = clamp(toward/SIDE, 0, 1);
    const slide = reduced ? 0 : ((t*0.9) % 1)*10;
    for (const [w, c] of [[9, 'rgba(0,0,0,.45)'], [4.5, p >= 1 ? '#78dc8c' : 'rgba(246,231,200,.95)']]){
      cx2.strokeStyle = c; cx2.lineWidth = w;
      for (const k of [0, 1]){
        const ax = x + sx*(k*12 + slide);
        cx2.globalAlpha = k ? 0.55 : 1;
        cx2.beginPath(); cx2.moveTo(ax - sx*7, y - 11); cx2.lineTo(ax + sx*3, y); cx2.lineTo(ax - sx*7, y + 11); cx2.stroke();
      }
      cx2.globalAlpha = 1;
    }
    if (p > 0){   // the ring's own side fills as you go round
      cx2.strokeStyle = '#78dc8c'; cx2.lineWidth = 6;
      const mid = sx < 0 ? Math.PI : 0, half = p*Math.PI/2;
      cx2.beginPath(); cx2.arc(R.x, R.y, RING, mid - half, mid + half); cx2.stroke();
    }
  }
  cx2.restore();
}
function sideRing(b){
  const R = RET(), r = b ? (b.x1 - b.x0)/2 : vw*0.15, rx = clamp(r*2.3, vw*0.3, vw*0.44), ry = rx*0.16;
  return { cx: R.x, cy: R.y - ry, rx, ry };
}
// Where each dot sits on the camera picture. The edge dots ride round the label: at a turn of phi, the
// label's point at longitude L shows at sin(L + phi) of the half-width from the bottle's middle.
function dotSpots(){
  const R = RET(), b = det.box, ph = S.phase, out = {};
  if (!b) { out.label = { x: R.x, y: R.y, v: 1 }; return out; }
  const cx = (b.x0 + b.x1)/2, r = (b.x1 - b.x0)/2, bh = b.y1 - b.y0;
  const m = 16, cl = (x, y) => ({ x: clamp(x, m, vw - m), y: clamp(y, m + 60, vh - m - 70), cut: x < m || x > vw - m || y < m + 60 || y > vh - m - 70 });
  if (ph === 'label'){
    out.label = { x: R.x, y: R.y, v: 1 };
    out.left = { ...cl(b.x0 + r*0.22, R.y), v: 0.5 }; out.right = { ...cl(b.x1 - r*0.22, R.y), v: 0.5 };
    return out;
  }
  // the label dots ride on a ring round the bottle (a turntable seen from a little above), whose front point
  // is the crosshair: moving round brings an edge dot along the ring into the circle
  const ring = sideRing(b), phi = ph === 'side' ? S.sidePhi : 0;
  for (const [id, L] of [['label', 0], ['left', -EDGE], ['right', EDGE]]){
    const be = L + phi, c = Math.cos(be);
    out[id] = { ...cl(ring.cx + ring.rx*Math.sin(be), ring.cy + ring.ry*c), v: clamp(0.35 + c*0.9, 0.35, 1) };
  }
  out.cap = { ...cl(cx, b.y0 + Math.min(14, bh*0.02)), v: 1 };
  out.base = { ...cl(cx, b.y1 - Math.min(14, bh*0.02)), v: 1 };
  return out;
}
function drawDot(t, x, y, state, prog, warn, alpha, pop){
  const r = 11 * (pop ? 1 + 0.45*Math.sin(Math.PI*clamp(pop, 0, 1)) : 1);
  cx2.save(); cx2.globalAlpha = alpha;
  if (state === 1){
    cx2.fillStyle = '#78dc8c'; cx2.strokeStyle = 'rgba(0,0,0,.5)'; cx2.lineWidth = 3;
    cx2.beginPath(); cx2.arc(x, y, r, 0, 7); cx2.stroke(); cx2.fill();
    cx2.strokeStyle = '#123'; cx2.lineWidth = 2.6; cx2.lineCap = 'round'; cx2.lineJoin = 'round';
    cx2.beginPath(); cx2.moveTo(x - r*0.45, y + r*0.02); cx2.lineTo(x - r*0.1, y + r*0.36); cx2.lineTo(x + r*0.5, y - r*0.34); cx2.stroke();
  } else if (state === 'skip'){
    cx2.strokeStyle = 'rgba(200,200,200,.6)'; cx2.lineWidth = 2; cx2.setLineDash([3, 3]); cx2.beginPath(); cx2.arc(x, y, r, 0, 7); cx2.stroke();
  } else {
    const pulse = reduced ? 0 : 0.5 + 0.5*Math.sin(t*5);
    cx2.fillStyle = 'rgba(0,0,0,.28)'; cx2.beginPath(); cx2.arc(x, y, r, 0, 7); cx2.fill();
    for (const [w, c] of [[6, 'rgba(0,0,0,.45)'], [3, warn ? '#e8a33d' : 'rgba(246,231,200,.95)']]){ cx2.strokeStyle = c; cx2.lineWidth = w; cx2.beginPath(); cx2.arc(x, y, r, 0, 7); cx2.stroke(); }
    if (prog > 0){ cx2.strokeStyle = '#78dc8c'; cx2.lineWidth = 5; cx2.lineCap = 'round'; cx2.beginPath(); cx2.arc(x, y, r + 6, -Math.PI/2, -Math.PI/2 + prog*Math.PI*2); cx2.stroke(); }
    else { cx2.globalAlpha = alpha*(0.25 + 0.35*pulse); cx2.strokeStyle = 'rgba(246,231,200,1)'; cx2.lineWidth = 2; cx2.beginPath(); cx2.arc(x, y, r + 5 + 3*pulse, 0, 7); cx2.stroke(); }
  }
  cx2.restore();
}
function drawTrackDots(t){
  const sp = dotSpots(), ph = S.phase, warn = t - (S.dotWarn || -9) < 0.4;
  const prog = (id) => {
    if (S.dots[id]) return 0;
    if (ph === 'label' && id === 'label') return clamp(S.hold/(HOLD*1.4), 0, 1);
    if (ph === 'back' && (id === 'cap' || id === 'base')) return clamp(S.hold/HOLD, 0, 1);
    if (ph === 'side' && (id === 'left' || id === 'right')) return clamp((S.sideHold?.[id] || 0)/SIDE_HOLD, 0, 1);
    return 0;
  };
  const live = (id) => (ph === 'label' && id === 'label') || (ph === 'back' && (id === 'cap' || id === 'base')) || (ph === 'side' && id === S.target);
  if (ph === 'side' || ph === 'check'){
    const g = sideRing(det.box);
    for (const [w, c] of [[5, 'rgba(0,0,0,.35)'], [2, 'rgba(246,231,200,.45)']]){ cx2.strokeStyle = c; cx2.lineWidth = w; cx2.beginPath(); cx2.ellipse(g.cx, g.cy, g.rx, g.ry, 0, 0, Math.PI); cx2.stroke(); }
  }
  for (const id of DOT_IDS){
    const p = sp[id]; if (!p) continue;
    if (ph === 'label' && id === 'label') continue;   // the crosshair is this dot
    const pop = S.dotPop && S.dotPop.id === id ? (t - S.dotPop.t)/0.35 : 0;
    drawDot(t, p.x, p.y, S.dots[id], prog(id), warn && live(id), p.v, pop > 0 && pop < 1 ? pop : 0);
    // a dot pushed off the picture shows an arrow out towards where it is
    if (p.cut && !S.dots[id]){
      const R = RET(), dx = p.x - R.x, dy = p.y - R.y, d = Math.hypot(dx, dy) || 1, ux = dx/d, uy = dy/d;
      const ax = p.x - ux*22, ay = p.y - uy*22;
      cx2.fillStyle = '#e8a33d'; cx2.beginPath(); cx2.moveTo(ax + ux*8, ay + uy*8); cx2.lineTo(ax - uy*6 - ux*4, ay + ux*6 - uy*4); cx2.lineTo(ax + uy*6 - ux*4, ay - ux*6 - uy*4); cx2.closePath(); cx2.fill();
    }
  }
  drawDotMap(t);
}
// A small bottle in the corner with the five dots: which parts are done and which are left.
function drawDotMap(t){
  const x = vw - 34, y = 112, s = 1;
  cx2.save();
  cx2.fillStyle = 'rgba(0,0,0,.4)'; cx2.beginPath(); cx2.roundRect ? cx2.roundRect(x - 24, y - 12, 48, 98, 12) : cx2.rect(x - 24, y - 12, 48, 98); cx2.fill();
  cx2.strokeStyle = 'rgba(246,231,200,.6)'; cx2.lineWidth = 1.5; cx2.beginPath();
  cx2.moveTo(x - 4*s, y); cx2.lineTo(x - 4*s, y + 18); cx2.quadraticCurveTo(x - 14, y + 24, x - 14, y + 34); cx2.lineTo(x - 14, y + 78);
  cx2.lineTo(x + 14, y + 78); cx2.lineTo(x + 14, y + 34); cx2.quadraticCurveTo(x + 14, y + 24, x + 4, y + 18); cx2.lineTo(x + 4, y); cx2.closePath(); cx2.stroke();
  cx2.fillStyle = 'rgba(246,231,200,.12)'; cx2.fillRect(x - 13, y + 42, 26, 22);
  const at = { cap: [x, y + 2], label: [x, y + 53], left: [x - 10, y + 53], right: [x + 10, y + 53], base: [x, y + 75] };
  for (const id of DOT_IDS){
    const [px, py] = at[id], st = S.dots[id];
    cx2.beginPath(); cx2.arc(px, py, 3.6, 0, 7);
    if (st === 1){ cx2.fillStyle = '#78dc8c'; cx2.fill(); }
    else { cx2.strokeStyle = st === 'skip' ? 'rgba(200,200,200,.5)' : 'rgba(246,231,200,.95)'; cx2.lineWidth = 1.5; cx2.stroke(); }
  }
  cx2.restore();
}
// The crosshair: fixed in the middle of the screen. Green when it's on the dot at the right distance;
// the ring fills while you hold, and spins while the pictures are checked.
// Step 1's target: a bottle-shaped outline to line the bottle up with. Step 2's: a wide frame for the label.
const OUTLINE = () => { const top = vh*0.12, h = Math.min(vh*0.66, vw*2.4); return { cx: vw/2, top, h, bw: h*0.17 }; };
// half-width along the outline, top (0) to base (1), as a share of the body's half-width
function outlineHW(f){
  if (f < 0.08) return 0.36;                                  // cap
  if (f < 0.28) return 0.30;                                  // neck
  if (f < 0.42){ const u = (f - 0.28)/0.14; return 0.30 + 0.70*(1 - Math.pow(1 - u, 2)); }   // shoulders
  return 1;                                                   // body
}
function outlinePath(ctx, O, keep){
  const N = 60, pts = [];
  for (let i = 0; i <= N; i++){ const f = i/N; pts.push([O.bw*outlineHW(f), O.top + f*O.h]); }
  const rc = O.bw*0.18;
  if (!keep) ctx.beginPath(); ctx.moveTo(O.cx - pts[0][0], pts[0][1]);
  for (const [x, y] of pts) ctx.lineTo(O.cx + x, y === O.top + O.h ? y - rc : y);
  ctx.quadraticCurveTo(O.cx + O.bw, O.top + O.h, O.cx + O.bw - rc, O.top + O.h);
  ctx.lineTo(O.cx - O.bw + rc, O.top + O.h);
  ctx.quadraticCurveTo(O.cx - O.bw, O.top + O.h, O.cx - O.bw, O.top + O.h - rc);
  for (let i = pts.length - 2; i >= 0; i--) ctx.lineTo(O.cx - pts[i][0], pts[i][1]);
  ctx.closePath();
}
function dimOutside(path){
  cx2.save(); cx2.beginPath(); cx2.rect(0, 0, vw, vh); path(); cx2.fillStyle = 'rgba(0,0,0,.38)'; cx2.fill('evenodd'); cx2.restore();
}
function drawBottleGuide(t){
  const O = OUTLINE(), on = S.ok, f = clamp(S.hold/HOLD, 0, 1);
  const pulse = det.box || reduced ? 0 : 0.5 + 0.5*Math.sin(t*3);
  dimOutside(() => outlinePath(cx2, O, true));
  cx2.save(); cx2.lineJoin = 'round';
  outlinePath(cx2, O);
  cx2.setLineDash(on ? [] : [14, 9]);
  for (const [w, c] of [[8, 'rgba(0,0,0,.45)'], [3.5, on ? '#78dc8c' : `rgba(246,231,200,${0.75 + 0.25*pulse})`]]){ cx2.strokeStyle = c; cx2.lineWidth = w; cx2.stroke(); }
  // where the bottle is seen now, as four amber corners, so it's plain which way to move to fit the outline
  const b = det.box;
  if (b && !on && S.phase === 'back'){
    cx2.setLineDash([]); const k = Math.min(26, (b.x1 - b.x0)*0.25);
    for (const [w, c] of [[7, 'rgba(0,0,0,.4)'], [3, '#f2b544']]){
      cx2.strokeStyle = c; cx2.lineWidth = w; cx2.beginPath();
      for (const [x, y, sx, sy] of [[b.x0, b.y0, 1, 1], [b.x1, b.y0, -1, 1], [b.x0, b.y1, 1, -1], [b.x1, b.y1, -1, -1]]){ cx2.moveTo(x, y + sy*k); cx2.lineTo(x, y); cx2.lineTo(x + sx*k, y); }
      cx2.stroke();
    }
  }
  if (f > 0){   // fills up from the base while you hold still, like a pour
    cx2.setLineDash([]); cx2.save(); cx2.beginPath(); cx2.rect(0, O.top + O.h*(1 - f) - 4, vw, O.h*f + 12); cx2.clip();
    outlinePath(cx2, O); cx2.fillStyle = 'rgba(120,220,140,.22)'; cx2.fill(); cx2.strokeStyle = '#78dc8c'; cx2.lineWidth = 6; cx2.stroke(); cx2.restore();
  }
  cx2.restore();
}
function labelRect(){ const w = vw*0.8, h = Math.min(vh*0.42, w*1.15), c = RET(); return { x: c.x - w/2, y: c.y - h/2, w, h, r: 18 }; }
function rrect(ctx, r, keep){ if (!keep) ctx.beginPath(); ctx.roundRect ? ctx.roundRect(r.x, r.y, r.w, r.h, r.r) : ctx.rect(r.x, r.y, r.w, r.h); }
function drawStepChange(t, k){
  const O = OUTLINE(), R = RET();
  cx2.save();
  if (k < 0.45){   // step 1 done: the outline full and green, with a tick
    const a = 1;
    outlinePath(cx2, O); cx2.fillStyle = 'rgba(120,220,140,.28)'; cx2.fill(); cx2.strokeStyle = '#78dc8c'; cx2.lineWidth = 6; cx2.stroke();
    const r = 44*easeOut(k/0.15);
    cx2.fillStyle = '#78dc8c'; cx2.strokeStyle = 'rgba(0,0,0,.45)'; cx2.lineWidth = 4; cx2.globalAlpha = a;
    cx2.beginPath(); cx2.arc(R.x, R.y, r, 0, 7); cx2.stroke(); cx2.fill();
    cx2.strokeStyle = '#123'; cx2.lineWidth = 7; cx2.lineCap = 'round'; cx2.lineJoin = 'round';
    cx2.beginPath(); cx2.moveTo(R.x - r*0.42, R.y + r*0.02); cx2.lineTo(R.x - r*0.1, R.y + r*0.34); cx2.lineTo(R.x + r*0.45, R.y - r*0.3); cx2.stroke();
  } else {          // then the outline opens out into the label frame, and the words say so
    const e = ease((k - 0.45)/0.35), L = labelRect();
    const o = { x: O.cx - O.bw, y: O.top + O.h*0.42, w: O.bw*2, h: O.h*0.58 };
    const F = { x: lerp(o.x, L.x, e), y: lerp(o.y, L.y, e), w: lerp(o.w, L.w, e), h: lerp(o.h, L.h, e), r: L.r };
    cx2.globalAlpha = 1 - e; outlinePath(cx2, O); cx2.strokeStyle = '#78dc8c'; cx2.lineWidth = 4; cx2.stroke();
    cx2.globalAlpha = 1; rrect(cx2, F); cx2.strokeStyle = 'rgba(246,231,200,.95)'; cx2.lineWidth = 4; cx2.stroke();
    const ta = clamp((k - 0.45)/0.15, 0, 1);
    cx2.globalAlpha = ta; cx2.textAlign = 'center'; cx2.textBaseline = 'middle';
    cx2.fillStyle = 'rgba(18,12,7,.7)'; const bw = 250, bh = 86; rrect(cx2, { x: R.x - bw/2, y: R.y - bh/2, w: bw, h: bh, r: 20 }); cx2.fill();
    cx2.fillStyle = '#f6e7c8'; cx2.font = '700 28px -apple-system, system-ui, sans-serif'; cx2.fillText('Now the label', R.x, R.y - 13);
    cx2.fillStyle = '#c9b48e'; cx2.font = '600 17px -apple-system, system-ui, sans-serif'; cx2.fillText(S.phase === 'sweep' ? 'Then move slowly round it' : 'Move closer to it', R.x, R.y + 20);
  }
  cx2.restore();
}
function drawLabelFrame(t){
  if (S.phase === 'label' && t - (S.stepIn || 0) < LABEL_IN) return drawStepChange(t, (t - (S.stepIn || 0))/LABEL_IN);
  const L = labelRect(), on = S.phase === 'label' && S.ok, f = S.phase === 'label' ? clamp(S.hold/LABEL_HOLD, 0, 1) : 1;
  dimOutside(() => rrect(cx2, L, true));
  cx2.save(); cx2.lineCap = 'round';
  const col = on || S.phase === 'check' ? '#78dc8c' : 'rgba(246,231,200,.95)', k = Math.min(46, L.w*0.16);
  for (const [w, c] of [[9, 'rgba(0,0,0,.45)'], [4.5, col]]){
    cx2.strokeStyle = c; cx2.lineWidth = w; cx2.beginPath();
    for (const [x, y, sx, sy] of [[L.x, L.y, 1, 1], [L.x + L.w, L.y, -1, 1], [L.x, L.y + L.h, 1, -1], [L.x + L.w, L.y + L.h, -1, -1]]){
      cx2.moveTo(x, y + sy*k); cx2.lineTo(x, y + sy*L.r*0.4); cx2.quadraticCurveTo(x, y, x + sx*L.r*0.4, y); cx2.lineTo(x + sx*k, y);
    }
    cx2.stroke();
  }
  if (f > 0 && f < 1){ cx2.save(); rrect(cx2, L); cx2.clip(); cx2.fillStyle = 'rgba(120,220,140,.16)'; cx2.fillRect(L.x, L.y + L.h*(1 - f), L.w, L.h*f); cx2.restore(); }
  if (S.phase === 'check'){ const R = RET(), a = t*5; cx2.strokeStyle = '#78dc8c'; cx2.lineWidth = 6; cx2.beginPath(); cx2.arc(R.x, R.y, 26, a, a + 1.6); cx2.stroke(); }
  cx2.restore();
}
const RING = 34;
function drawCrosshair(t){
  if (S.phase === 'rear') return drawRear(t);
  if (S.phase === 'back') return drawBottleGuide(t);
  if (S.phase === 'sweep') return drawLabelSweep(t);
  if (S.phase === 'label' || S.phase === 'check') return drawLabelFrame(t);
  const R = RET(), aiming = S.phase === 'back' || S.phase === 'label' || S.phase === 'side';
  const side = S.phase === 'side', found = !!det.box || mode === 'demo';
  const pulse = found || reduced ? 0 : 0.5 + 0.5*Math.sin(t*3);
  const col = aiming && S.ok ? '#78dc8c' : 'rgba(246,231,200,.95)';
  const f = aiming && !side ? clamp(S.hold/(S.phase === 'label' ? HOLD*1.4 : HOLD), 0, 1) : 0;
  const r = RING + pulse*4;
  for (const [w, c] of [[9, 'rgba(0,0,0,.45)'], [4, col]]){
    cx2.strokeStyle = c; cx2.lineWidth = w; cx2.beginPath(); cx2.arc(R.x, R.y, r, 0, 7); cx2.stroke();
  }
  cx2.fillStyle = col; cx2.beginPath(); cx2.arc(R.x, R.y, 4, 0, 7); cx2.fill();
  if (f > 0){ cx2.strokeStyle = '#78dc8c'; cx2.lineWidth = 7; cx2.lineCap = 'round'; cx2.beginPath(); cx2.arc(R.x, R.y, RING, -Math.PI/2, -Math.PI/2 + f*Math.PI*2); cx2.stroke(); }
  if (S.phase === 'check'){ const a = t*5; cx2.strokeStyle = '#78dc8c'; cx2.lineWidth = 6; cx2.beginPath(); cx2.arc(R.x, R.y, RING, a, a + 1.6); cx2.stroke(); }
}
function drawSweep(G){
  const e = ease(S.sweep), y = 0.02 + e*G.shape.guideTop, a = 1 - Math.max(0, S.sweep-0.85)/0.15;
  cx2.globalCompositeOperation = 'lighter';
  for (let s=0;s<=64;s++){
    const th = -Math.PI + 2*Math.PI*s/64, p = project(G, y, th, 1.15); if (p.d < -0.3) continue;
    dot(SP_CREAM, p.x, p.y, 10 + 8*(p.d+1)/2, a*(0.4+0.6*(p.d+1)/2));
  }
  cx2.globalCompositeOperation = 'source-over'; cx2.globalAlpha = fadeMul;
}

/* ---------- capture: the bottle flies onto the shelf ---------- */
function capture(){
  const w = S.whole, lab = S.label; if (!w) return;
  const r = w.r, oh = 140, ow = Math.max(1, Math.round(oh*r.w/r.h));
  const thumb = document.createElement('canvas'); thumb.width = ow; thumb.height = oh;
  thumb.getContext('2d').drawImage(w.c, 0, 0, ow, oh);
  const url = thumb.toDataURL('image/jpeg', 0.85);
  const img = new Image(); img.src = url; img.alt = 'Scanned bottle';
  const fly = new Image(); fly.src = url; fly.className = 'sc-fly';
  Object.assign(fly.style, { left:r.x+'px', top:r.y+'px', width:r.w+'px', height:r.h+'px' });
  document.body.appendChild(fly);
  img.style.opacity = 0; shelfEl.insertBefore(img, shelfEl.firstChild);
  shelf.push(url); sessionCount++;
  countEl.textContent = sessionCount + ' scanned · Done';
  const sides = (S.sides || []).slice(); if (S.rear) sides.push(S.rear);
  if (mode !== 'demo'){ const job = saveBottle(w, lab, S.verify, thumb, sides); window.MMStore?.track?.(job); }
  fly.style.transformOrigin = '0 0';
  requestAnimationFrame(()=>{
    const ir = img.getBoundingClientRect(), sc = 70/r.h;
    const ex = (ir.left || 14) - r.x, ey = (ir.top || (vh-84)) - r.y;
    const anim = fly.animate([
      { transform:'translate(0px,0px) scale(1)', filter:'brightness(1.6)' },
      { transform:`translate(${ex*0.45}px,${ey*0.35 - 50}px) scale(${lerp(1,sc,0.55)}) rotate(-4deg)`, filter:'brightness(1.25)', offset:.55 },
      { transform:`translate(${ex}px,${ey}px) scale(${sc})`, filter:'brightness(1)' }
    ], { duration: reduced?250:750, easing:'cubic-bezier(.5,0,.2,1)', fill:'forwards' });
    anim.onfinish = () => { fly.remove(); img.style.transition='opacity .2s'; img.style.opacity = 1; };
  });
}

/* ---------- details readout (⋯ menu > Show details) ---------- */
let debugOn = localStorage.getItem('mm-debug') === '1';
{ const b = document.querySelector('#menu [data-act="debug"]'); if (b && debugOn) b.textContent = 'Hide details'; }
function drawDebug(t){
  const f2 = v => v == null ? '–' : (+v).toFixed(2), f1 = v => v == null ? '–' : (+v).toFixed(1);
  const [sw,sh] = srcDims(), v = S.verify, b = v && v.res && v.res.box, d = det.box;
  const lines = [
    `${S.phase} ${f1(t - S.t0)}s  hold ${f2(S.hold)}/${HOLD}  ${S.retake||''}`,
    `seen ${d ? `x ${f2(d.x0/vw)}-${f2(d.x1/vw)} y ${f2(d.y0/vh)}-${f2(d.y1/vh)}` : 'nothing'}  ${det.off?'model off':Math.round(det.ms)+'ms'}  placed ${S.ok?'yes':'no'}`,
    `still ${S.steadyOk?'ok':'no'} (move ${f1(vis.moving)} diff ${f1(vis.diff)})  sharp ${f2(S.sc)}/${f2(S.sMax)} ${S.sharpOk?'ok':'no'}`,
    `camera ${sw}x${sh}  x${f1(nativeScale())}  pitch ${f1(pitch())}  roll ${f1(roll())}`,
    `dots ${DOT_IDS.map(k=>k[0]+(S.dots[k]===1?'+':S.dots[k]?'~':'-')).join('')} turn ${f2(S.sidePhi)} match ${f2(S.sideScore)} rate ${f2(S.rate)} sides ${(S.sides||[]).map(x=>f2(x.angle)).join(',')||'–'}`,
    `whole ${S.whole ? S.whole.c.width+'x'+S.whole.c.height : '–'}  label ${S.label ? S.label.c.width+'x'+S.label.c.height : '–'}`,
    `check ${v ? v.state : '–'} ${v && v.why || ''}${v && v.err ? ' '+v.err.slice(0,30) : ''}${b ? ` top ${f2(b.top)} base ${f2(b.bot)}` : ''}`
  ];
  cx2.save(); cx2.font = '11px ui-monospace, Menlo, monospace'; cx2.textBaseline = 'top';
  const y0 = vh - 120 - lines.length*15 - 10;
  cx2.fillStyle = 'rgba(0,0,0,.62)'; cx2.fillRect(8, y0, Math.min(vw-16, 360), lines.length*15 + 10);
  cx2.fillStyle = '#e8f0e0'; lines.forEach((l, i) => cx2.fillText(l, 14, y0 + 5 + i*15));
  cx2.restore();
}

/* ---------- main loop ---------- */
let last = now();
function frame(){
  if (!scannerOn){ loopOn = false; return; }
  const t = now(), dt = Math.min(0.05, t - last); last = t;
  cx2.setTransform(dpr,0,0,dpr,0,0);
  // the picture
  if (mode === 'demo'){ const R = RET(), z = demoZoom(t); cx2.save(); cx2.translate(R.x, R.y); cx2.scale(z, z); cx2.translate(-R.x, -R.y); drawDemoScene(cx2, t); cx2.restore(); }
  else if (video){ const [sw,sh] = srcDims(); cx2.fillStyle='#120c07'; cx2.fillRect(0,0,vw,vh); if (sw) drawCover(cx2, video, sw, sh, vw, vh, mode==='camera'?rot:0); }
  else { cx2.fillStyle = '#120c07'; cx2.fillRect(0,0,vw,vh); }
  if (S && mode !== 'none'){
    step(t, dt);
    // soft vignette so the light reads on a bright picture
    const vg = cx2.createRadialGradient(vw/2, vh*0.47, Math.min(vw,vh)*0.25, vw/2, vh*0.47, Math.max(vw,vh)*0.75);
    vg.addColorStop(0,'rgba(0,0,0,0)'); vg.addColorStop(1,'rgba(0,0,0,.55)'); cx2.fillStyle = vg; cx2.fillRect(0,0,vw,vh);
    if (S.phase === 'net' || (S.phase === 'check' && S.net)) drawNet(t);
    else if (S.phase === 'label' || S.phase === 'back' || S.phase === 'sweep' || S.phase === 'rear' || S.phase === 'side' || S.phase === 'check') drawCues(t);
    if (S.phase === 'done'){ const bt = t - S.burst; if (bt >= 0 && bt < 0.5){ const R = RET(), e = easeOut(bt/0.5); cx2.strokeStyle = `rgba(120,220,140,${1-e})`; cx2.lineWidth = 4; cx2.beginPath(); cx2.arc(R.x, R.y, 30 + e*80, 0, 7); cx2.stroke(); } }
    if (S.phase !== 'done' && S.phase !== 'next' && S.phase !== 'net' && !(S.phase === 'check' && S.net)) drawCrosshair(t);
    hintTick(t); stepTick();
    if (debugOn) drawDebug(t);
  }
  requestAnimationFrame(frame);
}

/* ---------- UI ---------- */
function setStyle(s){ style = s; localStorage.setItem('mm-style', s);
  document.querySelectorAll('#scanner .sc-chip').forEach(c => c.setAttribute('aria-pressed', c.dataset.style===s)); }
document.querySelectorAll('#scanner .sc-chip').forEach(c => c.onclick = () => setStyle(c.dataset.style));
setStyle(style);
async function goCamera(){
  audioInit(); $('#start').hidden = true;
  try { await startCamera(); }
  catch(e){
    const inFrame = window.top !== window.self;
    toast(inFrame ? "The camera can't open inside this preview, so here's the demo. Open the app's own web address for the live camera."
                  : "I couldn't open the camera, so here's the demo. Check the camera permission for this site.", 6000);
    goDemo();
  }
}
function goDemo(){ audioInit(); $('#start').hidden = true; stopVideo(); mode = 'demo'; demoIdx = 0; resetScan(); }
function goVideo(){ audioInit(); $('#file').click(); }
$('#goCamera').onclick = goCamera; $('#goDemo').onclick = goDemo; $('#goVideo').onclick = goVideo;
$('#file').onchange = e => { const f = e.target.files[0]; if (f){ $('#start').hidden = true; startVideoFile(f); } e.target.value=''; };
$('#menuBtn').onclick = () => { $('#menu').hidden = !$('#menu').hidden; };
$('#menu').onclick = e => {
  const act = e.target.dataset.act; if (!act) return; $('#menu').hidden = true;
  if (act==='camera') goCamera(); else if (act==='demo') goDemo(); else if (act==='video') goVideo();
  else if (act==='rotate'){ rot = rot===0 ? 1 : rot===1 ? -1 : 0; localStorage.setItem('mm-rot', rot); toast('Camera picture turned'); gPrev = null; }
  else if (act==='sound'){ soundOn = !soundOn; e.target.textContent = 'Sound: ' + (soundOn?'on':'off'); }
  else if (act==='debug'){ debugOn = !debugOn; localStorage.setItem('mm-debug', debugOn?'1':'0'); e.target.textContent = debugOn ? 'Hide details' : 'Show details'; }
};
// tap the screen to force a fresh lock on whatever is in front of the camera
cv.addEventListener('click', () => { if (!S || mode==='demo') return; if (S.phase==='search' || S.phase==='next'){ resetScan(); S.phase='search'; S.steadyFor = 1; S.t0 = now()-2; } });

// iOS stops the camera when the app goes to the background; pick it back up on return
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && scannerOn && mode === 'camera' && !(stream && stream.active)) startCamera().catch(()=>{});
});


/* ---------- saving a scan to the shelf ---------- */
// whole: the full-height picture of the bottle; label: the close-up; v: the cut-out check made during the scan.
async function saveBottle(whole, label, v, thumb, sides = []){
  try {
    const rec = { id: 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2,6),
                  createdAt: Date.now(), source: mode, shape: 'classic', kp: whole.kp, pitch: pitch(), views: [],
                  checked: v ? v.state : '' };
    rec.src = await toJpeg(whole.c, 0.92);
    rec.photo = await toJpeg(thumb, 0.85);
    if (label) rec.label = await toJpeg(label.c, 0.93);
    if (label && label.strip) rec.labelStrip = true;   // the whole label unrolled flat, from the sweep
    // the pictures from each side: cut out later, on the shelf
    if (sides.length) rec.sides = await Promise.all(sides.map(async (sd) => ({ src: await toJpeg(sd.c, 0.92), kp: sd.kp, angle: +sd.angle.toFixed(3) })));
    if (v && v.res){ Object.assign(rec, { cut: v.res.cut, ar: v.res.ar, cutV: v.res.cutV, cutAngle: v.res.cutAngle, box: v.res.box }); }
    else {
      // not cut out yet: the shelf shows the plain picture until the cut-out runs
      rec.cut = await toJpeg(whole.c, 0.85); rec.ar = whole.c.width/whole.c.height;
      if (v && v.err) rec.cutErr = v.err;
    }
    await window.MMStore?.add(rec);
  } catch(e){ toast("I couldn't save that bottle on this phone."); }
}

/* ---------- open and close the scanner from the shelf ---------- */
function stopCamera(){
  stopVideo();
  if (stream){ stream.getTracks().forEach(t => t.stop()); stream = null; }
}
window.MMScanner = {
  open(){
    startSensors();
    $('#scanner').hidden = false; scannerOn = true; sessionCount = 0;
    shelfEl.querySelectorAll('img').forEach(i => i.remove()); shelf.length = 0; countEl.textContent = 'Done';
    resize(); last = now();
    if (!loopOn){ loopOn = true; requestAnimationFrame(frame); }
    goCamera();
    setTimeout(() => window.MMCutout?.warm?.(), 600);
  },
  close(){
    scannerOn = false; $('#menu').hidden = true;
    stopCamera(); mode = 'none'; S = null;
    $('#scanner').hidden = true;
    return sessionCount;
  },
  get isOpen(){ return scannerOn; }
};
