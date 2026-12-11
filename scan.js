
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
function hint(t){ if (t !== hintText){ hintText = t; hintEl.textContent = t; } }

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
  return { x: G.cx + G.tx + r*s, y: G.base + G.ty - y*G.H + r*TILT*c, d: c };
}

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
    stream = await navigator.mediaDevices.getUserMedia({ audio:false,
      video:{ facingMode:{ideal:'environment'}, width:{ideal:1920}, height:{ideal:1080} } });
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
  return { shape, W, H, cx: vw/2, base: RET().y + H*0.5, tx:0, ty:0 };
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

/* ---------- the scan ---------- */
const RET = () => ({ x: vw/2, y: vh*0.47 });
let style = localStorage.getItem('mm-style') || 'dots';
let S = null;              // scan state
const shelf = [];
function newGeom(found){
  const shape = SHAPES.classic;
  let W = found ? clamp(found.W, vw*0.12, vw*0.36) : vw*0.23;
  let H = W*shape.ratio; if (H > vh*0.74){ H = vh*0.74; W = H/shape.ratio; }
  const cx = found ? clamp(found.cx, vw*0.3, vw*0.7) : vw/2;
  return { shape, W, H, cx, base: RET().y + H*0.48, tx:0, ty:0 };
}
function makeTargets(shape){
  const top = shape.guideTop - 0.08;
  return [ {y:top, th:0}, {y:0.5, th:1.05}, {y:0.1, th:0}, {y:0.5, th:-1.05} ].map(t=>({...t, hit:0, dwell:0, burst:0}));
}
function resetScan(){
  S = { phase:'search', t0: now(), G:null, lock:0, targets:[], next:0, fill:0, fillShown:0, rotPh:0,
        steadyFor:0, movedSince:0, doneAt:0, sweep:0, glareHint:0, blurHint:0, track:{x:0,y:0}, shown:{x:0,y:0},
        bubbles: Array.from({length: reduced?12:34}, ()=>({ x:rand(-1,1), y:Math.random(), s:rand(.4,1), w:rand(0,6.28) })),
        pour: [], comet: [] };
  gPrev = null;
  if (mode==='demo'){ demoIdx = demoIdx % DEMO.length; cam.x = -vw*1.05; cam.y = vh*0.03; camGoal = {x:0,y:0}; }
}
const now = () => performance.now()/1000;

function lockOn(G){
  S.G = G; S.phase = 'lock'; S.t0 = now(); S.lock = 0;
  S.targets = makeTargets(G.shape); S.next = 0; S.fill = 0; S.fillShown = 0;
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

/* ---------- state machine ---------- */
function step(t, dt){
  const R = RET();
  if (mode==='demo') demoDrive(t, dt);
  else analyse(t);

  const steady = mode==='demo' ? (Math.hypot(cam.vx,cam.vy) < 40) : (vis.moving < 0.55 && vis.diff < 7);
  S.steadyFor = steady ? S.steadyFor + dt : 0;
  S.rotPh += dt * (reduced ? 0 : 0.35);

  if (S.phase === 'search'){
    hint(mode==='video' && !video ? 'Pick a video' : 'Point at a bottle');
    const ready = mode==='demo' ? (t - S.t0 > 1.4 && Math.abs(cam.x) < vw*0.04) : (S.steadyFor > 0.6 && t - S.t0 > 0.9);
    if (ready){
      if (mode==='demo'){ const G = demoGeom(); lockOn(G); }
      else lockOn(newGeom(S._g ? findBottle(S._g) : null));
    }
  }
  else if (S.phase === 'lock'){
    hint('Found it. Hold still');
    S.lock = clamp((t - S.t0)/1.15, 0, 1);
    if (S.lock >= 1){ S.phase = 'guide'; S.t0 = t; }
  }
  else if (S.phase === 'guide'){
    const G = S.G; G.tx = S.shown.x; G.ty = S.shown.y;
    const tg = S.targets[S.next];
    if (tg){
      const p = project(G, tg.y, tg.th, 1.18), d = Math.hypot(p.x-R.x, p.y-R.y);
      if (d < 38){ tg.dwell += dt; if (tg.dwell > 0.32){ tg.hit = 1; tg.burst = t; S.next++; clink(false); buzz(10);
            if (mode==='demo' && demoIdx===1 && S.next===1) demoGlare = 1.0001; } }
      else tg.dwell = Math.max(0, tg.dwell - dt*2);
    }
    S.fill = S.next / S.targets.length;
    // feedback
    const glare = mode==='demo' ? demoGlare>0.3 : vis.glare > 0.035;
    const blurry = mode!=='demo' && vis.sharpRef > 0 && vis.sharp < vis.sharpRef*0.35 && vis.moving > 1.2;
    S.glareHint = lerp(S.glareHint, glare?1:0, dt*6); S.blurHint = lerp(S.blurHint, blurry?1:0, dt*5);
    if (glare) hint('Tilt a little to dodge the glare');
    else if (blurry) hint('Slow down a touch');
    else if (G.W < vw*0.1) hint('Come a little closer');
    else hint(S.next === 0 ? 'Move the circle onto the glowing dot' : 'Next dot');
    // lost the bottle?
    if (mode!=='demo' && (Math.abs(S.track.x) > vw*0.9 || Math.abs(S.track.y) > vh*0.8)){ toast('Lost the bottle, starting again'); resetScan(); return; }
    if (S.next >= S.targets.length && S.fillShown > 0.985){ S.phase = 'done'; S.t0 = t; S.doneAt = t; }
  }
  else if (S.phase === 'done'){
    hint('Got it');
    S.sweep = clamp((t - S.t0)/0.55, 0, 1);
    if (S.sweep >= 1 && !S.captured){ S.captured = true; capture(); clink(true); buzz([12,40,18]); }
    if (t - S.t0 > 1.15){ S.phase = 'next'; S.t0 = t; S.movedSince = 0; S.steadyFor = 0; }
  }
  else if (S.phase === 'next'){
    hint(mode==='demo' ? 'Next bottle' : 'Next bottle, whenever you are ready');
    const moved = mode==='demo' ? cam.x > vw*0.92 : S.movedSince > vw*0.35;
    if ((moved && t - S.t0 > 0.3) || (mode!=='demo' && t - S.t0 > 3.5)){
      if (mode==='demo'){ demoIdx = (demoIdx+1) % DEMO.length; demoGlare = 0; }
      resetScan(); S.t0 = t;
    }
  }
  // smooth the guide toward the tracked position (springy, never jittery)
  const k = 1 - Math.exp(-dt*14);
  S.shown.x += (S.track.x - S.shown.x)*k; S.shown.y += (S.track.y - S.shown.y)*k;
  S.fillShown += (S.fill - S.fillShown) * (1 - Math.exp(-dt*3.2));
  if (demoGlare > 0) demoGlare = Math.max(0, demoGlare - dt*0.55);
}

// pretend hand movement for the demo
function demoDrive(t, dt){
  const R = RET();
  if (S.phase === 'guide' || S.phase === 'lock'){
    const G = demoGeom(), tg = S.targets[S.next];
    if (S.phase==='guide' && tg && t - S.t0 > 0.5){
      const p = project(G, tg.y, tg.th, 1.18);
      camGoal.x = p.x - R.x; camGoal.y = p.y - R.y;
    } else if (S.phase==='lock'){ camGoal.x = 0; camGoal.y = 0; }
    else if (!tg){ camGoal.x = 0; camGoal.y = 0; }
  } else if (S.phase === 'next' || S.phase === 'done'){
    camGoal.x = S.phase==='next' ? vw*1.1 : 0; camGoal.y = 0;
    if (S.phase==='next' && cam.x > vw*1.0){ /* handled by reset */ }
  } else { camGoal.x = 0; camGoal.y = 0; }
  // damped spring with a little hand wobble
  const kx = 12, damp = 6.6;
  const wob = reduced ? 0 : 1;
  const gx = camGoal.x + wob*Math.sin(t*1.7)*4 + wob*Math.sin(t*4.1)*1.5, gy = camGoal.y + wob*Math.cos(t*1.3)*3;
  cam.vx += ((gx - cam.x)*kx - cam.vx*damp)*dt; cam.vy += ((gy - cam.y)*kx - cam.vy*damp)*dt;
  cam.x += cam.vx*dt; cam.y += cam.vy*dt;
  if (S.G){ S.track.x = -cam.x; S.track.y = -cam.y; S.shown.x = -cam.x; S.shown.y = -cam.y; }
}

/* ---------- drawing the guide ---------- */
function coverageAt(y, th){
  // how "scanned" this bit of the bottle is: rises with the amber fill line
  const fy = 0.02 + S.fillShown*0.92;
  let c = y < fy ? 1 : clamp(1 - (y - fy)/0.06, 0, 1);
  for (const tg of S.targets) if (tg.hit){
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

function drawTargets(t, G){
  const R = RET();
  cx2.globalCompositeOperation = 'lighter';
  S.targets.forEach((tg, i) => {
    const p = project(G, tg.y, tg.th, 1.18);
    if (tg.hit){
      const bt = t - tg.burst;
      if (bt < 0.6){ // a little burst when a dot is collected
        const e = easeOut(bt/0.6);
        for (let j=0;j<10;j++){ const a = j/10*Math.PI*2; dot(SP_AMBER, p.x+Math.cos(a)*e*34, p.y+Math.sin(a)*e*34, 8, 1-e); }
        cx2.strokeStyle = `rgba(232,163,61,${1-e})`; cx2.lineWidth = 2; cx2.beginPath(); cx2.arc(p.x,p.y, 10+e*30, 0, 7); cx2.stroke();
      }
      dot(SP_AMBER, p.x, p.y, 12, 0.85);
      return;
    }
    const isNext = i === S.next, pulse = reduced ? 0.5 : 0.5+0.5*Math.sin(t*4 + i);
    dot(isNext?SP_AMBER:SP_CREAM, p.x, p.y, isNext ? 26 + pulse*10 : 14, isNext ? 0.95 : 0.45);
    if (isNext){
      cx2.strokeStyle = `rgba(232,163,61,${0.5+0.4*pulse})`; cx2.lineWidth = 2;
      cx2.beginPath(); cx2.arc(p.x, p.y, 16 + pulse*5, 0, 7); cx2.stroke();
      // comet trail from the circle to the next dot
      if (!reduced){
        const dx = p.x - R.x, dy = p.y - R.y, d = Math.hypot(dx,dy);
        if (d > 60){
          const nx = -dy/d, ny = dx/d, bend = Math.min(40, d*0.2);
          for (let c=0;c<3;c++){
            const ph = ((t*0.9 + c/3) % 1);
            for (let s=0;s<8;s++){
              const u = clamp(ph - s*0.025, 0, 1), arc = Math.sin(u*Math.PI)*bend;
              const x = R.x + dx*u + nx*arc, y = R.y + dy*u + ny*arc;
              dot(SP_AMBER, x, y, 6 - s*0.5, (1 - s/8)*0.7*Math.sin(u*Math.PI));
            }
          }
        }
      }
    }
  });
  cx2.globalCompositeOperation = 'source-over'; cx2.globalAlpha = fadeMul;
}
function drawReticle(t){
  const R = RET(), tg = S.targets[S.next], dw = tg ? clamp(tg.dwell/0.32, 0, 1) : 0;
  cx2.strokeStyle = 'rgba(0,0,0,.35)'; cx2.lineWidth = 5; cx2.beginPath(); cx2.arc(R.x, R.y, 22, 0, 7); cx2.stroke();
  cx2.strokeStyle = 'rgba(246,231,200,.95)'; cx2.lineWidth = 2; cx2.beginPath(); cx2.arc(R.x, R.y, 22, 0, 7); cx2.stroke();
  if (dw > 0){ cx2.strokeStyle = '#e8a33d'; cx2.lineWidth = 4; cx2.beginPath(); cx2.arc(R.x, R.y, 22, -Math.PI/2, -Math.PI/2 + dw*Math.PI*2); cx2.stroke(); }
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
  const G = S.G, k = dpr, pad = G.W*0.35;
  const x = (G.cx+G.tx-G.W*1.2-pad*0.2), y = (G.base+G.ty-G.H-pad*0.3), w = G.W*2.4+pad*0.4, h = G.H+pad*0.6;
  const out = document.createElement('canvas'), oh = 140, ow = Math.round(oh*w/h);
  out.width = ow; out.height = oh;
  const o = out.getContext('2d');
  // draw the plain picture of the bottle (no guide) into the crop
  const tmp = document.createElement('canvas'); tmp.width = Math.round(vw*k); tmp.height = Math.round(vh*k);
  const tc = tmp.getContext('2d'); tc.setTransform(k,0,0,k,0,0);
  if (mode==='demo') drawDemoScene(tc, now()); else { const [sw,sh] = srcDims(); if (sw) drawCover(tc, video, sw, sh, vw, vh, mode==='camera'?rot:0); }
  o.drawImage(tmp, x*k, y*k, w*k, h*k, 0, 0, ow, oh);
  const url = out.toDataURL('image/jpeg', 0.85);
  const img = new Image(); img.src = url; img.alt = 'Scanned bottle';
  const fly = new Image(); fly.src = url; fly.className = 'sc-fly';
  Object.assign(fly.style, { left:x+'px', top:y+'px', width:w+'px', height:h+'px' });
  document.body.appendChild(fly);
  img.style.opacity = 0; shelfEl.insertBefore(img, shelfEl.firstChild);
  shelf.push(url); sessionCount++;
  countEl.textContent = sessionCount + ' scanned · Done';
  if (mode !== 'demo') saveBottle(G, tmp, k, out);
  fly.style.transformOrigin = '0 0';
  requestAnimationFrame(()=>{
    const r = img.getBoundingClientRect(), sc = 70/h;
    const ex = (r.left || 14) - x, ey = (r.top || (vh-84)) - y;
    const anim = fly.animate([
      { transform:'translate(0px,0px) scale(1)', filter:'brightness(1.6)' },
      { transform:`translate(${ex*0.45}px,${ey*0.35 - 50}px) scale(${lerp(1,sc,0.55)}) rotate(-4deg)`, filter:'brightness(1.25)', offset:.55 },
      { transform:`translate(${ex}px,${ey}px) scale(${sc})`, filter:'brightness(1)' }
    ], { duration: reduced?250:750, easing:'cubic-bezier(.5,0,.2,1)', fill:'forwards' });
    anim.onfinish = () => { fly.remove(); img.style.transition='opacity .2s'; img.style.opacity = 1; };
  });
}

/* ---------- main loop ---------- */
let last = now();
function frame(){
  if (!scannerOn){ loopOn = false; return; }
  const t = now(), dt = Math.min(0.05, t - last); last = t;
  cx2.setTransform(dpr,0,0,dpr,0,0);
  // the picture
  if (mode === 'demo') drawDemoScene(cx2, t);
  else if (video){ const [sw,sh] = srcDims(); cx2.fillStyle='#120c07'; cx2.fillRect(0,0,vw,vh); if (sw) drawCover(cx2, video, sw, sh, vw, vh, mode==='camera'?rot:0); }
  else { cx2.fillStyle = '#120c07'; cx2.fillRect(0,0,vw,vh); }
  if (S && mode !== 'none'){
    step(t, dt);
    // soft vignette so the light reads on a bright picture
    const vg = cx2.createRadialGradient(vw/2, vh*0.47, Math.min(vw,vh)*0.25, vw/2, vh*0.47, Math.max(vw,vh)*0.75);
    vg.addColorStop(0,'rgba(0,0,0,0)'); vg.addColorStop(1,'rgba(0,0,0,.55)'); cx2.fillStyle = vg; cx2.fillRect(0,0,vw,vh);
    if (S.phase === 'search' || (S.phase==='next')) { if (S.phase==='search') drawSearch(t); }
    else if (S.G){
      const G = S.G; G.tx = S.shown.x; G.ty = S.shown.y;
      const k = S.phase === 'lock' ? S.lock : 1;
      const fade = S.phase === 'done' ? 1 - clamp((t - S.t0 - 0.5)/0.4, 0, 1) : 1;
      cx2.save(); fadeMul = fade; cx2.globalAlpha = fade;
      if (fade > 0.01){
        if (style === 'dots') drawDots(t, G, k);
        else if (style === 'rings') drawRings(t, G, k);
        else drawPour(t, G, k, dt);
        if (S.phase === 'guide') { drawTargets(t, G); drawReticle(t); }
        if (S.phase === 'done') drawSweep(G);
      }
      cx2.restore(); fadeMul = 1; cx2.globalAlpha = 1;
    }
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
};
// tap the screen to force a fresh lock on whatever is in front of the camera
cv.addEventListener('click', () => { if (!S || mode==='demo') return; if (S.phase==='search' || S.phase==='next'){ resetScan(); S.phase='search'; S.steadyFor = 1; S.t0 = now()-2; } });

// iOS stops the camera when the app goes to the background; pick it back up on return
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && scannerOn && mode === 'camera' && !(stream && stream.active)) startCamera().catch(()=>{});
});


/* ---------- saving a scan to the shelf ---------- */
// The shelf shows each bottle as a cut-out: the picture inside the guide's bottle outline,
// a little wider than the guide, on a clear background.
function saveBottle(G, tmp, k, photo){
  try {
    const g = { ...G, W: G.W*1.14 };
    const left = G.cx+G.tx-g.W*1.05, right = G.cx+G.tx+g.W*1.05;
    const top = G.base+G.ty-G.H*1.02, bottom = G.base+G.ty+G.W*0.06;
    const cw = right-left, ch = bottom-top;
    const outH = Math.min(900, Math.round(ch*k)), sc = outH/ch, outW = Math.round(cw*sc);
    const c = document.createElement('canvas'); c.width = outW; c.height = outH;
    const o = c.getContext('2d');
    o.setTransform(sc,0,0,sc,-left*sc,-top*sc);
    bottlePath(o, g, 0, 1.02); o.clip();
    o.drawImage(tmp, 0, 0, tmp.width, tmp.height, 0, 0, tmp.width/k, tmp.height/k);
    const rec = { id: 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2,6),
                  createdAt: Date.now(), ar: outW/outH, source: mode, shape: Object.keys(SHAPES).find(n=>SHAPES[n]===G.shape) || '' };
    // The wider, sharper picture around the bottle, kept so the cut-out can be redone later.
    const tw = tmp.width/k, th = tmp.height/k;
    const half = Math.max(G.W*1.6, G.H*0.3), bx = G.cx+G.tx, by = G.base+G.ty;
    const sl = Math.max(0, bx-half), sr = Math.min(tw, bx+half);
    const st = Math.max(0, by-G.H*1.12), sb = Math.min(th, by+G.H*0.1);
    const sh = Math.min(1280, Math.round((sb-st)*k)), ss = sh/(sb-st), sw = Math.round((sr-sl)*ss);
    const sc2 = document.createElement('canvas'); sc2.width = sw; sc2.height = sh;
    sc2.getContext('2d').drawImage(tmp, sl*k, st*k, (sr-sl)*k, (sb-st)*k, 0, 0, sw, sh);
    rec.kp = { x: (bx-sl)/(sr-sl), y: (by-G.H*0.42-st)/(sb-st) };
    c.toBlob(cut => photo.toBlob(ph => sc2.toBlob(src => {
      rec.cut = cut; rec.photo = ph; rec.src = src;
      window.MMStore?.add(rec).catch(()=>toast("I couldn't save that bottle on this phone."));
    }, 'image/jpeg', 0.9), 'image/jpeg', 0.88), 'image/png');
  } catch(e){ toast("I couldn't save that bottle on this phone."); }
}

/* ---------- open and close the scanner from the shelf ---------- */
function stopCamera(){
  stopVideo();
  if (stream){ stream.getTracks().forEach(t => t.stop()); stream = null; }
}
window.MMScanner = {
  open(){
    $('#scanner').hidden = false; scannerOn = true; sessionCount = 0;
    shelfEl.querySelectorAll('img').forEach(i => i.remove()); shelf.length = 0; countEl.textContent = 'Done';
    resize(); last = now();
    if (!loopOn){ loopOn = true; requestAnimationFrame(frame); }
    goCamera();
  },
  close(){
    scannerOn = false; $('#menu').hidden = true;
    stopCamera(); mode = 'none'; S = null;
    $('#scanner').hidden = true;
    return sessionCount;
  },
  get isOpen(){ return scannerOn; }
};
