// Neon Tag, phone side: the camera is your blaster. It finds the people in view (TagBody, tag_body.js),
// tells who is who from the outfit each player scanned in the lobby, and when someone is under the
// crosshair the sights lock on; a trigger pull tells the server who was hit. Everything on screen is
// drawn here: the name of whoever is under the crosshair, the pistol, muzzle flash, hit dents, damage, shields,
// respawn. Works in Chrome on Android and Safari on iPhone.
(function () {
  'use strict';
  const MAX_AMMO = 20, RELOAD = 1.8, FIRE_GAP = 0.2, CROP = 0.62, N = 400, DET_EVERY = 0.066, LOCK_HOLD = 0.25, SCAN_N = 10;
  let root = null, video, cv, g, W = 0, H = 0, dpr = 1, stream = null, camState = 'off', camMsg = '';
  let det = null, cropCv, cropCtx, lastDet = 0, lastAr = 0, markers = [], tracks = [], lock = null, lockSeen = 0, lockSound = 0;
  let facing = 'environment', scanning = false, scanSigs = [], scanAt = 0, bodyMsg = '';
  let view = null, api = null, me = null, myId = null, gotAt = 0, raf = 0, panelKey = '', wakeLock = null;
  let ammo = MAX_AMMO, reloadAt = 0, lastFire = 0, recoil = 0, shake = 0, dmg = 0, beams = [], sparks = [], pops = [], feed = [], hitMark = 0, hitKo = false, dents = [], holes = [], streaks = [];
  let lastBeep = -1;
  let DUCK = false, builtDuck = null, lastTf = '';   // Pixel Ducks reuses this whole screen: same gun, no people, reads the ring colour round each duck instead
  const now = () => performance.now() / 1000;
  const $ = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const buzz = ms => { try { navigator.vibrate && navigator.vibrate(ms); } catch (e) {} };

  // ------------------------------------------------------------------ setup
  const CSS = `
  #tagroot { position:fixed; inset:0; z-index:50; background:#000; overflow:hidden; touch-action:none; user-select:none; -webkit-user-select:none; -webkit-touch-callout:none; font-family:system-ui, -apple-system, sans-serif; color:#e6f7ff; }
  #tagroot video { position:absolute; inset:0; width:100%; height:100%; object-fit:cover; transition:filter .4s; will-change:transform; }
  #tagroot video.down { filter:grayscale(1) brightness(.45) contrast(1.1); }
  #tagroot canvas.hud { position:absolute; inset:0; width:100%; height:100%; pointer-events:none; background:transparent; border-radius:0; aspect-ratio:auto; display:block; }
  #tagroot .sw { display:inline-block; width:26px; height:26px; border-radius:50%; margin:0 3px; border:2px solid rgba(255,255,255,.6); vertical-align:middle; }
  #tagroot .panel { position:absolute; left:50%; top:50%; transform:translate(-50%,-50%); width:min(92vw,440px); max-height:88vh; overflow:auto; box-sizing:border-box;
    background:rgba(8,14,24,.86); -webkit-backdrop-filter:blur(14px); backdrop-filter:blur(14px); border:1px solid rgba(0,229,255,.35); border-radius:20px; padding:20px; text-align:center;
    box-shadow:0 0 40px rgba(0,229,255,.18), inset 0 0 30px rgba(0,229,255,.06); }
  #tagroot .panel h1 { margin:0 0 6px; font-size:26px; letter-spacing:2px; color:#fff; text-shadow:0 0 14px #00e5ff; }
  #tagroot .panel p { color:#9fb8c8; font-size:15px; line-height:1.45; margin:8px 0; }
  #tagroot .panel ol { text-align:left; color:#cfe6f2; font-size:15px; line-height:1.5; padding-left:22px; }
  #tagroot .btn { display:block; width:100%; margin-top:10px; font:inherit; font-size:17px; font-weight:800; padding:14px; border-radius:14px; border:0; color:#001018;
    background:linear-gradient(180deg,#5ff3ff,#00b8d4); box-shadow:0 0 18px rgba(0,229,255,.45); text-decoration:none; box-sizing:border-box; }
  #tagroot .btn.ghost { background:rgba(255,255,255,.08); color:#d9f6ff; box-shadow:none; border:1px solid rgba(255,255,255,.15); }
  #tagroot .mk { width:150px; height:150px; margin:8px auto; background:#fff; padding:8px; border-radius:10px; border:6px solid var(--c); }
  #tagroot .mk svg { width:100%; height:100%; display:block; }
  #tagroot .row { display:flex; justify-content:space-between; padding:6px 2px; border-bottom:1px solid rgba(255,255,255,.07); font-size:15px; }
  #tagroot .row b { font-variant-numeric:tabular-nums; }
  #tagroot .tb { position:absolute; top:max(10px, env(safe-area-inset-top)); right:12px; display:flex; gap:8px; z-index:3; }
  #tagroot .tb button { font:inherit; font-size:13px; font-weight:700; padding:8px 12px; border-radius:20px; border:1px solid rgba(255,255,255,.25); background:rgba(0,0,0,.4); color:#fff; }
  #tagroot .reload { position:absolute; left:14px; bottom:max(16px, env(safe-area-inset-bottom)); z-index:3; font:inherit; font-weight:900; font-size:14px; letter-spacing:1px;
    padding:12px 16px; border-radius:14px; border:1px solid rgba(0,229,255,.5); background:rgba(0,20,30,.55); color:#9ff6ff; }
`;

  function build() {
    if (root) return;
    if (!document.getElementById('tagcss')) { const st = $('style'); st.id = 'tagcss'; st.textContent = CSS; document.head.append(st); }
    root = $('div'); root.id = 'tagroot';
    video = $('video'); video.setAttribute('playsinline', ''); video.setAttribute('webkit-playsinline', ''); video.muted = true; video.autoplay = true;
    cv = $('canvas', 'hud'); g = cv.getContext('2d');
    const tb = $('div', 'tb');
    const leaveBtn = $('button', null, 'Leave'); leaveBtn.onclick = e => { e.stopPropagation(); if (confirm('Leave the game?')) api.leave(); };
    const stopBtn = $('button', null, 'Done practising'); stopBtn.onclick = e => { e.stopPropagation(); stopCam(); renderPanel(true); };
    tb.append(stopBtn, leaveBtn); root.stopBtn = stopBtn;
    const rl = $('button', 'reload', 'RELOAD'); rl.onpointerdown = e => { e.stopPropagation(); startReload(); };
    root.append(video, cv, tb, rl);
    root.panel = null; root.reloadBtn = rl;
    root.addEventListener('pointerdown', onTrigger);
    document.body.append(root);
    cropCv = document.createElement('canvas'); cropCv.width = cropCv.height = N;
    cropCtx = cropCv.getContext('2d', { willReadFrequently: true });
    addEventListener('resize', size); size();
    builtDuck = DUCK;
    if (!DUCK) TagBody.load(m => { bodyMsg = m; renderPanel(true); }).then(() => { bodyMsg = ''; renderPanel(true); }, e => { bodyMsg = e.message; renderPanel(true); });
    raf = requestAnimationFrame(frame);
  }
  const ANDROID = /Android/i.test(navigator.userAgent);
  function size() { dpr = Math.min(ANDROID ? 1.5 : 2, devicePixelRatio || 1); W = innerWidth; H = innerHeight; cv.width = W * dpr; cv.height = H * dpr; }
  function teardown() {
    if (!root) return;
    cancelAnimationFrame(raf); stopCam(); root.remove(); root = null; panelKey = '';
    removeEventListener('resize', size);
    if (wakeLock) { try { wakeLock.release(); } catch (e) {} wakeLock = null; }
  }

  // ------------------------------------------------------------------ camera
  async function startCam(want) {
    want = want || 'environment';
    if ((camState === 'on' || camState === 'starting') && facing === want) return;
    if (camState === 'on') stopCam();
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { camState = 'insecure'; renderPanel(true); return; }
    camState = 'starting'; facing = want; renderPanel(true);
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: want }, width: { ideal: DUCK ? 960 : 1280 }, height: { ideal: DUCK ? 540 : 720 }, frameRate: { ideal: 30 } } });
      video.srcObject = stream; await video.play();
      camState = 'on'; camMsg = ''; tracks = []; lock = null;
      try { if (navigator.wakeLock && !wakeLock) wakeLock = await navigator.wakeLock.request('screen'); } catch (e) {}
      if (!det) det = new AR.Detector({ dictionaryName: 'ARUCO_MIP_36h12', maxHammingDistance: 4 });
    } catch (e) {
      camState = 'error';
      camMsg = e && e.name === 'NotAllowedError' ? 'Camera permission was refused. Allow the camera for this page in your browser settings, then reload.'
        : 'The camera could not start (' + (e && (e.name || e.message)) + ').';
    }
    renderPanel(true);
  }
  function stopCam() { if (stream) stream.getTracks().forEach(t => t.stop()); stream = null; camState = 'off'; tracks = []; lock = null; if (video) video.srcObject = null; }

  // ------------------------------------------------------------------ outfit scan (lobby, selfie camera)
  function startScan() { scanning = true; scanSigs = []; scanAt = 0; startCam('user'); }
  function stepScan(t) {
    if (!scanning || camState !== 'on' || facing !== 'user' || t - scanAt < 0.15) return;
    const big = tracks.slice().sort((a, b) => (b.box[2] - b.box[0]) - (a.box[2] - a.box[0]))[0];
    if (!big) return;
    scanAt = t;
    const sig = TagBody.signature(video, big.f);
    if (sig) scanSigs.push(sig);
    if (scanSigs.length >= SCAN_N) {
      const look = TagBody.average(scanSigs);
      scanning = false; stopCam();
      api.post('tag/look', { look }).then(j => { if (j && j.ok) { TagFX.sfx.respawn(); buzz(40); } });
      if (me) me.look = look;
      renderPanel(true);
    }
  }
  function swatches(look) {   // the strongest colours in an outfit scan, for the lobby
    if (!look) return '';
    const col = i => i < 24 ? `hsl(${(i % 12) * 30 + 15},80%,${i < 12 ? 30 : 58}%)` : ['#111', '#888', '#f4f4f4'][i - 24];
    return look.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0]).filter(x => x[0] > 0.08).slice(0, 3)
      .map(([, i]) => `<span class="sw" style="background:${col(i)}"></span>`).join('');
  }

  // ------------------------------------------------------------------ detection
  function vmap() {   // video pixels -> screen pixels for object-fit: cover (mirrored for the selfie camera)
    const vw = video.videoWidth, vh = video.videoHeight, s = Math.max(W / vw, H / vh), ox = (W - vw * s) / 2, oy = (H - vh * s) / 2;
    const mir = facing === 'user';
    return { s, ox, oy, vw, vh, pt: (x, y) => [mir ? W - (x * s + ox) : x * s + ox, y * s + oy] };
  }
  function others() { const t = view && view.tag; return t ? t.roster.filter(r => r.id !== myId) : []; }
  function isAlly(r) { return r && r.team && me && me.team && r.team === me.team; }
  // who is this? the closest outfit scan, or the only opponent there is
  function identify(sig) {
    const cand = others();
    const scored = cand.filter(r => r.look).map(r => ({ r, s: TagBody.similarity(sig, r.look) })).sort((a, b) => b.s - a.s);
    const best = scored[0], second = scored[1];
    if (best && best.s >= 0.42 && (!second || best.s - second.s >= 0.06)) return { who: best.r, sure: true };
    const foes = cand.filter(r => !isAlly(r) && !r.out);
    if (foes.length === 1) return { who: foes[0], sure: false };
    if (best && best.s >= 0.3 && (!second || best.s - second.s >= 0.12)) return { who: best.r, sure: false };
    return null;
  }
  function detect() {
    if (camState !== 'on' || !video.videoWidth) return;
    const t = now(), m = vmap(), cx = W / 2, cy = H / 2;
    lastDet = t;
    // people
    const found = TagBody.detect(video), next = [];
    for (const f of found) {
      const sp = f.pts.map(p => [...m.pt(p.x, p.y), p.v]);
      const a = m.pt(f.box[0], f.box[1]), b = m.pt(f.box[2], f.box[3]);
      const box = [Math.max(6, Math.min(a[0], b[0])), Math.max(6, a[1]), Math.min(W - 6, Math.max(a[0], b[0])), Math.min(H - 6, b[1])], x = (box[0] + box[2]) / 2, y = (box[1] + box[3]) / 2;
      let best = null, bd = (box[2] - box[0]) * 0.8;
      for (const k of tracks) { if (k.used) continue; const d = Math.hypot(k.x - x, k.y - y); if (d < bd) { bd = d; best = k; } }
      const tr = best || { who: null, sure: false, sigAt: 0 };
      tr.used = true; Object.assign(tr, { f, sp, box, x, y, seen: t });
      next.push(tr);
    }
    for (const k of next) k.used = false;
    tracks = next;
    if (!scanning) for (const k of tracks) if (t - k.sigAt > 0.5) {
      k.sigAt = t; const sig = TagBody.signature(video, k.f);
      if (sig) { k.sig = sig; const id = identify(sig); k.who = id ? id.who : null; k.sure = !!(id && id.sure); }
    }
    // the bonus target on the TV is still a printed-style code, read only while it's up
    const tg = view && view.tag;
    markers = [];
    if (tg && tg.drone && det && facing === 'environment' && t - lastAr > 0.12) {
      lastAr = t;
      const side = Math.min(m.vw, m.vh) * CROP, sx = (m.vw - side) / 2, sy = (m.vh - side) / 2, k = side / N;
      cropCtx.drawImage(video, sx, sy, side, side, 0, 0, N, N);
      let fd; try { fd = det.detect(cropCtx.getImageData(0, 0, N, N)); } catch (e) { fd = []; }
      for (const f of fd) {
        if (f.id !== tg.drone_tag) continue;
        const pts = f.corners.map(c => m.pt(sx + c.x * k, sy + c.y * k));
        const mx = pts.reduce((a, p) => a + p[0], 0) / 4, my = pts.reduce((a, p) => a + p[1], 0) / 4;
        const sz = (Math.hypot(pts[0][0] - pts[2][0], pts[0][1] - pts[2][1]) + Math.hypot(pts[1][0] - pts[3][0], pts[1][1] - pts[3][1])) / 2 / Math.SQRT2;
        markers.push({ id: f.id, pts, x: mx, y: my, size: sz, d: Math.hypot(mx - cx, my - cy), drone: tg.drone });
      }
    }
    // lock on: the bonus target if the crosshair is on it, else the body under the crosshair
    let cand = markers.find(mk => mk.d < Math.max(30, mk.size * 0.95) || inside([cx, cy], grow(mk.pts, mk.x, mk.y, 1.5)));
    if (cand) cand = { kind: 'drone', mk: cand, x: cand.x, y: cand.y, key: 'drone' };
    else {
      const hit = tracks.filter(k => !isAlly(k.who) && cx > k.box[0] && cx < k.box[2] && cy > k.box[1] && cy < k.box[3])
        .sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy))[0];
      if (hit) cand = { kind: 'person', tr: hit, x: hit.x, y: hit.y, key: hit };
    }
    if (cand) {
      if (!lock || lock.key !== cand.key) { if (t - lockSound > 0.25) { TagFX.sfx.lock(); lockSound = t; } }
      lock = cand; lockSeen = t;
    } else if (lock && t - lockSeen > LOCK_HOLD) lock = null;
  }
  function grow(pts, x, y, f) { return pts.map(p => [x + (p[0] - x) * f, y + (p[1] - y) * f]); }
  function inside(p, poly) {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > p[1]) !== (yj > p[1]) && p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi) c = !c;
    }
    return c;
  }

  // ------------------------------------------------------------------ firing
  // the game plays sideways: lock to landscape where the browser allows it (Android, in full screen);
  // elsewhere (iPhone) ask the player to turn the phone
  let lockTried = 0, lockTries = 0;
  function wantLandscape() {
    if (document.fullscreenElement) lockTries = 0;
    if (now() - lockTried < 3 || (W > H && document.fullscreenElement) || lockTries >= 4) return;   // give up quietly where it never works
    lockTried = now(); lockTries++;
    try {
      const el = document.documentElement, go = () => { try { screen.orientation && screen.orientation.lock && screen.orientation.lock('landscape').catch(() => {}); } catch (e) {} };
      if (!document.fullscreenElement && el.requestFullscreen) el.requestFullscreen({ navigationUI: 'hide' }).then(go, go); else go();
    } catch (e) {}
  }
  function sideways() { return W >= H; }
  function practising() { const t = view && view.tag; return t && view.phase !== 'over' && (!t.stage || t.stage === 'lobby') && camState === 'on' && facing === 'environment' && !scanning; }
  function playing() { const t = view && view.tag; return t && t.stage === 'play' && me && !me.down && !me.out; }
  function onTrigger(e) {
    if (e.target.closest && e.target.closest('.panel, .tb, .reload')) return;
    TagFX.unlock();
    if (camState !== 'on' || facing !== 'environment') return;
    const practice = practising();
    if (!playing() && !practice) return;
    if (!sideways()) { wantLandscape(); return; }
    const t = now();
    if (t - lastFire < FIRE_GAP) return;
    if (reloadAt) { TagFX.sfx.empty(); return; }
    if (ammo <= 0) { TagFX.sfx.empty(); if (!practice) startReload(); return; }
    if (DUCK) { duckFire(t, practice); return; }
    if (t - lastDet > 0.12) detect();
    const target = lock && t - lockSeen < LOCK_HOLD + 0.05 ? lock : null;
    // who exactly: a fresh look at the body under the crosshair
    let body = {};
    if (target && target.kind === 'drone') body = { marker: view.tag.drone_tag };
    else if (target) {
      const sig = TagBody.signature(video, target.tr.f) || target.tr.sig, id = sig ? identify(sig) : null;
      if (id) body = { pid: id.who.id }; else pop(others().length ? 'WHO\'S THAT? Ask them to scan their outfit' : 'Nobody else has joined yet', '#ffd54d', 0.8);
    }
    const hx = W / 2 + (Math.random() - 0.5) * 10, hy = H / 2 + (Math.random() - 0.5) * 10;   // a little spread
    ammo--; lastFire = t; recoil = 1; shake = Math.max(shake, 0.25);
    const col = me.color || '#00e5ff';
    beams.push({ t, to: [W / 2, H / 2], col, hit: !!(body.pid || body.marker) });
    if (!target) for (let i = 0; i < 4; i++) { const a = Math.random() * 6.3, v = 60 + Math.random() * 120;
      sparks.push({ x: hx, y: hy, vx: Math.cos(a) * v, vy: Math.sin(a) * v, t, life: 0.15 + Math.random() * 0.15, col: '#d8c7a0' }); }
    TagFX.sfx.gun(); buzz(18); wantLandscape();
    if (practice) {   // lobby: no server, just show what you'd have hit
      if (body.pid) { const w = others().find(r => r.id === body.pid); hitMark = t; hitKo = false; TagFX.sfx.hit(); addHole(hx, hy, false); pop(`Would hit ${w ? w.name : '?'}`, '#fff', 0.9); }
      if (ammo === 0) setTimeout(() => { ammo = MAX_AMMO; TagFX.sfx.reload(); }, 600);
      return;
    }
    api.post('tag/shot', body).then(j => {
      if (!j) return;
      if (j.hit) {
        hitMark = now(); hitKo = !!j.ko; TagFX.sfx.hit(); buzz(j.ko ? [30, 40, 60] : 35);
        if (!j.drone) addHole(hx, hy, j.ko);
        if (j.drone) pop(j.drone === 'shield' ? '+SHIELD' : j.drone === 'overcharge' ? 'OVERCHARGE!' : '+80 BONUS', '#ffe14d', 1.4);
        else if (j.ko) { TagFX.sfx.ko(); pop(j.out ? `${j.name} IS OUT!` : `TAGGED ${j.name}!`, '#ff3b6b', 1.6); pop('+60', '#fff', 1); }
        else pop('+10', '#fff', 0.8);
      } else if (j.why === 'teammate') pop('Teammate!', '#7CFC9A', 0.9);
      else if (j.why === 'protected') pop(`${j.name} just respawned`, '#9fdcff', 0.9);
      else if (j.why === 'already down') pop(`${j.name} is down`, '#aaa', 0.8);
    });
    if (ammo === 0) setTimeout(startReload, 250);
  }
  // ------------------------------------------------------------------ Pixel Ducks: read the duck's ring colour
  // Every flying duck on the TV sits in a glowing ring of its own colour (green, cyan or blue, which the lake scene
  // never uses). On a shot, look at a small patch of the camera under the crosshair for a few frames and report
  // which ring colour fills it; the remote gives that duck to this player.
  const SLOT_HUE = [130, 188, 228];
  let probe = null, probeCtx = null;
  function patch() {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return null;
    if (!probe) { probe = document.createElement('canvas'); probe.width = probe.height = 16; probeCtx = probe.getContext('2d', { willReadFrequently: true }); }
    const side = Math.max(8, Math.min(vw, vh) * 0.07);
    probeCtx.drawImage(video, vw / 2 - side / 2, vh / 2 - side / 2, side, side, 0, 0, 16, 16);
    const d = probeCtx.getImageData(0, 0, 16, 16).data, counts = [0, 0, 0];
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g2 = d[i + 1], b = d[i + 2], mx = Math.max(r, g2, b), mn = Math.min(r, g2, b);
      if (mx < 100 || (mx - mn) / mx < 0.42) continue;
      let h = mx === r ? ((g2 - b) / (mx - mn)) % 6 : mx === g2 ? (b - r) / (mx - mn) + 2 : (r - g2) / (mx - mn) + 4;
      h = (h * 60 + 360) % 360;
      for (let k = 0; k < 3; k++) { const dh = Math.min(Math.abs(h - SLOT_HUE[k]), 360 - Math.abs(h - SLOT_HUE[k])); if (dh < 22) { counts[k]++; break; } }
    }
    const best = counts.indexOf(Math.max(...counts));
    return { slot: counts[best] >= 256 * 0.2 ? best : -1, share: counts[best] / 256 };
  }
  function duckFire(t, practice) {
    const hx = W / 2 + (Math.random() - 0.5) * 8, hy = H / 2 + (Math.random() - 0.5) * 8;
    ammo--; lastFire = t; recoil = 1; shake = Math.max(shake, 0.25);
    beams.push({ t, to: [W / 2, H / 2], col: '#fff', hit: false });
    TagFX.sfx.gun(); buzz(18);
    if (ammo === 0) setTimeout(practice ? () => { ammo = MAX_AMMO; TagFX.sfx.reload(); } : startReload, 300);
    // Read the frame on screen right now: what the player is looking at when they tap. Only when it's unclear,
    // look at one or two more camera frames (at most about a tenth of a second).
    const votes = [0, 0, 0];
    let frames = 0, lastTime = video.currentTime, done = false;
    const send = slot => {
      if (done) return; done = true;
      if (practice) { pop(slot >= 0 ? 'ON TARGET' : 'NO DUCK THERE', slot >= 0 ? '#7CFC9A' : '#cfe6f2', 0.9); return; }
      if (slot >= 0) { hitMark = now(); TagFX.sfx.hit(); addHole(hx, hy, false); buzz(35); }   // feel it at once; the remote confirms
      api.post('ducks/shot', { slot }).then(j => {
        if (!j || !j.ok) return;
        if (j.hit) pop(j.gold ? 'GOLDEN DUCK! +2' : 'DUCK! +1', j.gold ? '#ffe14d' : '#ffffff', j.gold ? 1.5 : 1.2);
        else pop(slot >= 0 ? 'TOO LATE' : 'MISS', '#cfe6f2', 0.9);
      });
    };
    const first = patch();
    if (first && first.slot >= 0 && first.share >= 0.28) { send(first.slot); wantLandscape(); return; }
    if (first && first.slot >= 0) votes[first.slot]++;
    const look = () => {
      if (done || !root) return;
      const ct = video.currentTime;
      if (ct !== lastTime) {
        lastTime = ct; frames++;
        const p = patch();
        if (p && p.slot >= 0) { votes[p.slot] += p.share >= 0.28 ? 2 : 1; if (votes[p.slot] >= 2) return send(p.slot); }
      }
      if (frames >= 2 || now() - t > 0.12) { const m = Math.max(...votes); return send(m > 0 ? votes.indexOf(m) : -1); }
      if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(look); else requestAnimationFrame(look);
    };
    look();
    wantLandscape();
  }
  function startReload() { if (reloadAt || ammo === MAX_AMMO || !playing()) return; reloadAt = now() + RELOAD; TagFX.sfx.reload(); }
  function pop(text, col, big) { pops.push({ text, col, t: now(), big: big || 1 }); }

  // ------------------------------------------------------------------ events from the server
  function onEvent(ev) {
    if (!root) return;
    if (ev.type === 'duck_hit') { if (ev.by !== myId) { feed.push({ t: now(), text: `${ev.name} 🦆 +${ev.pts}` }); feed = feed.slice(-4); } return; }
    if (ev.type === 'duck_fx') { if (ev.kind === 'round') { TagFX.sfx.beep(true); pop(`ROUND ${ev.round}`, '#ffd27a', 1.8); ammo = MAX_AMMO; reloadAt = 0; } return; }
    if (ev.type === 'tag_hit') {
      feed.push({ t: now(), text: `${ev.by_name} ⚡ ${ev.to_name}`, ko: ev.ko }); feed = feed.slice(-4);
      if (ev.to === myId) {
        dmg = 1; shake = Math.max(shake, ev.ko ? 1 : 0.6); buzz(ev.ko ? [80, 60, 200] : 70);
        dents.push(makeDent(W * (0.2 + Math.random() * 0.6), H * (0.2 + Math.random() * 0.5), Math.min(W, H) * (ev.ko ? 0.42 : 0.3), 1.6, true));   // you got hit: the screen cracks
        if (ev.ko) { TagFX.sfx.damage(); TagFX.sfx.down(); } else { TagFX.sfx.damage(); pop(`HIT BY ${ev.by_name}`, '#ff3b6b', 0.9); }
      }
    } else if (ev.type === 'tag_fx') {
      if (ev.kind === 'go') { TagFX.sfx.beep(true); pop('GO!', '#00e5ff', 2); ammo = MAX_AMMO; }
      else if (ev.kind === 'respawn' && ev.to === myId) { TagFX.sfx.respawn(); ammo = MAX_AMMO; reloadAt = 0; pop('BACK IN!', '#00e5ff', 1.3); }
      else if (ev.kind === 'drone') { TagFX.sfx.bonus(); pop('BONUS TARGET ON THE TV!', '#ffe14d', 1); }
    }
  }

  // ------------------------------------------------------------------ panels (lobby, results, help)
  function renderPanel(force) {
    if (!root || !view || !view.tag) return;
    const t = view.tag, stage = view.phase === 'over' ? 'over' : t.stage || 'lobby';
    const key = [stage, camState, camMsg, facing, scanning, bodyMsg, TagBody.state, me && me.team, me && me.look ? 1 : 0, stage === 'over' ? view.players.map(p => p.score).join() : ''].join('|');
    if (!force && key === panelKey) return;
    panelKey = key;
    if (root.panel) { root.panel.remove(); root.panel = null; }
    let html = null;
    const secureLink = view.join_url && view.join_url.startsWith('https:') ? view.join_url : null;
    if (camState === 'insecure') {
      html = `<h1>SECURE PAGE NEEDED</h1><p>Phones only allow the camera on a secure page.</p>` +
        (secureLink ? `<a class="btn" href="${esc(secureLink)}">Open the secure game page</a>
          <p>Your browser will warn that the page is "not private". That's expected: it's the game on your own Wi-Fi.</p>
          <ol><li><b>Android (Chrome):</b> tap <b>Advanced</b>, then <b>Proceed</b>.</li><li><b>iPhone (Safari):</b> tap <b>Show Details</b>, then <b>visit this website</b>, then <b>Visit Website</b>.</li></ol>`
          : `<p>The host phone can't make a secure page yet. On the host phone, in Termux: <b>pkg install openssl-tool</b>, then restart the remote.</p>`);
    } else if (camState === 'error') {
      html = `<h1>CAMERA OFF</h1><p>${esc(camMsg)}</p><p>iPhone: Settings → Safari → Camera → Allow. Android: tap the icon left of the address → Permissions → Camera.</p><button class="btn" data-a="cam">Try again</button>`;
    } else if (DUCK) {
      html = duckPanel(stage);
    } else if (TagBody.state === 'failed') {
      html = `<h1>DETECTOR MISSING</h1><p>${esc(bodyMsg)}</p><button class="btn" data-a="reload">Try again</button>`;
    } else if (stage === 'over') {
      const ranked = t.roster.slice().sort((a, b) => b.score - a.score), mine = ranked.findIndex(r => r.id === myId) + 1, r = me || {};
      html = `<h1>${mine === 1 ? '🏆 YOU WIN!' : 'GAME OVER'}</h1><p>You finished <b>#${mine}</b> of ${ranked.length}</p>
        <div class="row"><span>Score</span><b>${r.score || 0}</b></div><div class="row"><span>Tags</span><b>${r.kills || 0}</b></div>
        <div class="row"><span>Times tagged</span><b>${r.deaths || 0}</b></div><div class="row"><span>Accuracy</span><b>${r.acc == null ? '–' : r.acc + '%'}</b></div>
        <p style="margin-top:14px">${ranked.map((x, i) => `${i + 1}. <span style="color:${x.color}">●</span> ${esc(x.name)} – ${x.score}`).join('<br>')}</p><p>Waiting for the host to play again…</p>`;
    } else if (scanning) {
      html = null;   // the scan draws its own guide over the selfie camera
    } else if ((stage === 'lobby' && !(camState === 'on' && facing === 'environment')) || camState !== 'on') {
      const teamTxt = t.style === 1 ? '<p>Teams are picked when the host starts. Don\'t shoot your own team!</p>' : t.style === 2 ? `<p>Survival: ${t.lives} lives each, last one standing wins.</p>` : `<p>Free-for-all for ${t.minutes} minutes. Most points wins.</p>`;
      const loading = TagBody.state !== 'ready' ? `<p>⏳ ${esc(bodyMsg || 'Loading the person detector…')}</p>` : '';
      const scanned = me && me.look;
      html = `<h1>NEON TAG</h1>
        <p><b>1. Scan your outfit</b> so other phones know it's you. ${scanned ? 'Saved ✓ ' + swatches(me.look) : 'Hold the phone at arm\'s length with your top in view.'}</p>
        ${camState === 'starting' ? '<p>Starting camera…</p>' : `<button class="btn ${scanned ? 'ghost' : ''}" data-a="scan" ${TagBody.state !== 'ready' ? 'disabled' : ''}>${scanned ? 'Scan again' : 'Scan my outfit'}</button>`}
        <p><b>2. Aim at a person</b> and tap anywhere to fire. ${MAX_AMMO} shots, then reload.</p>
        ${camState === 'starting' ? '' : `<button class="btn ${scanned ? '' : 'ghost'}" data-a="cam" ${TagBody.state !== 'ready' ? 'disabled' : ''}>${stage === 'lobby' ? 'Practise with the camera' : 'Turn on camera to play'}</button>`}
        ${loading}${teamTxt}<p>Tip: everyone in different coloured tops works best.</p>`;
    }
    if (!html) return;
    const p = $('div', 'panel', html);
    p.addEventListener('pointerdown', e => e.stopPropagation());
    p.querySelectorAll('[data-a]').forEach(b => b.onclick = () => {
      TagFX.unlock();
      if (b.dataset.a === 'cam') { wantLandscape(); startCam('environment'); }
      else if (b.dataset.a === 'scan') startScan();
      else if (b.dataset.a === 'reload') location.reload();
    });
    root.append(p); root.panel = p;
  }

  function duckPanel(stage) {
    const t = view.tag, lvl = ['Easy', 'Normal', 'Hard'][t.level] || '';
    if (stage === 'over') {
      const ranked = t.roster.slice().sort((a, b) => b.score - a.score), mine = ranked.findIndex(r => r.id === myId) + 1, r = me || {};
      return `<h1>${mine === 1 ? '🏆 YOU WIN!' : 'GAME OVER'}</h1><p>You finished <b>#${mine}</b> of ${ranked.length}</p>
        <div class="row"><span>Ducks</span><b>${r.hits || 0}</b></div><div class="row"><span>Points</span><b>${r.score || 0}</b></div>
        <div class="row"><span>Shots</span><b>${r.shots || 0}</b></div><div class="row"><span>Accuracy</span><b>${r.acc == null ? '–' : r.acc + '%'}</b></div>
        <p style="margin-top:14px">${ranked.map((x, i) => `${i + 1}. <span style="color:${x.color}">●</span> ${esc(x.name)} – ${x.score}`).join('<br>')}</p><p>Waiting for the host to play again…</p>`;
    }
    if (stage === 'lobby' && camState === 'on' && facing === 'environment') return null;
    if (camState === 'on') return null;
    return `<h1>PIXEL DUCKS</h1>
      <p>${lvl} · ${t.rounds} rounds · ${t.per_round} ducks each</p>
      <ol><li>Sit where you can see the whole TV.</li><li>Point your phone at a duck and <b>tap anywhere</b> to shoot. ${MAX_AMMO} shots, then reload.</li>
      <li>Each duck flies inside a coloured ring: that's how your phone sees which duck it hit.</li><li>Most ducks wins. A golden duck is worth 2.</li></ol>
      ${camState === 'starting' ? '<p>Starting camera…</p>' : `<button class="btn" data-a="cam">${stage === 'lobby' ? 'Turn on the camera' : 'Turn on camera to play'}</button>`}
      <p>Tip: turn the TV brightness up. In the lobby, practise on the ducks flying past.</p>`;
  }

  // ------------------------------------------------------------------ drawing
  function frame() {
    raf = requestAnimationFrame(frame);
    const t = now();
    if (!DUCK && camState === 'on' && t - lastDet > DET_EVERY) detect();
    if (!DUCK) stepScan(t);
    if (reloadAt && t >= reloadAt) { reloadAt = 0; ammo = MAX_AMMO; }
    const tg = view && view.tag;
    if (tg && tg.stage === 'countdown') {
      const left = Math.ceil(tg.left - (t - gotAt));
      if (left !== lastBeep && left > 0 && left <= 3) { lastBeep = left; TagFX.sfx.beep(false); }
    }
    draw(t);
    recoil *= 0.82; shake *= 0.9; dmg *= 0.94;
    video.classList.toggle('down', !!(me && (me.down || me.out)) && tg && tg.stage === 'play');
    const sx = (Math.random() - 0.5) * shake * 14, sy = (Math.random() - 0.5) * shake * 14 + recoil * 6;
    const moving = shake > 0.01 || recoil > 0.01;
    const tf = (moving ? `translate(${sx.toFixed(1)}px,${sy.toFixed(1)}px) scale(${(1 + recoil * 0.012).toFixed(4)})` : 'none') + (facing === 'user' ? ' scaleX(-1)' : '');
    if (tf !== lastTf) { video.style.transform = tf; lastTf = tf; }
    root.reloadBtn.style.display = playing() ? '' : 'none';
    root.stopBtn.style.display = practising() ? '' : 'none';
  }

  function draw(t) {
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    if (camState !== 'on' || !view || !view.tag) return;
    const tg = view.tag, cx = W / 2, cy = H / 2, play = tg.stage === 'play';
    const sx = (Math.random() - 0.5) * shake * 10, sy = (Math.random() - 0.5) * shake * 10;
    g.save(); g.translate(sx, sy);
    if (scanning) { drawScan(t); g.restore(); return; }
    // no outlines on people: only the crosshair turns red, with the name and health of whoever it's on
    const fresh = t - lastDet < 0.4;
    if (fresh && lock && t - lockSeen < LOCK_HOLD) {
      if (lock.kind === 'person') {
        const k = lock.tr, w = k.who, ally = isAlly(w);
        const label = w ? (ally ? 'ALLY · ' : '') + w.name + (k.sure ? '' : '?') : '?';
        text(label, cx, cy - 52, 15, '#fff', 'center', 800, ally ? '#2e9e50' : '#ff2d55');
        if (w && w.hp != null) bar(cx - 34, cy - 38, 68, 6, w.hp / 100, w.down ? '#555' : w.hp > 50 ? '#3dff9a' : w.hp > 25 ? '#ffd54d' : '#ff3b6b', w.shield);
        if (w && (w.down || w.out)) text(w.out ? 'OUT' : 'DOWN', cx, cy + 46, 16, '#ddd', 'center', 900);
      } else text(`BONUS: ${lock.mk.drone.kind.toUpperCase()}`, cx, cy - 52, 15, '#fff', 'center', 800, '#c79a00');
    }
    // muzzle flash and sparks where the shot lands
    beams = beams.filter(b => t - b.t < 0.09);
    g.globalCompositeOperation = 'lighter';
    for (const b of beams) flash(t, 1 - (t - b.t) / 0.09);
    sparks = sparks.filter(s => t - s.t < s.life);
    for (const s of sparks) {
      const a = (t - s.t), k = 1 - a / s.life, x = s.x + s.vx * a, y = s.y + s.vy * a + 300 * a * a;
      g.fillStyle = s.col; g.globalAlpha = k; g.beginPath(); g.arc(x, y, 1.6, 0, 7); g.fill();
    }
    g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    holes = holes.filter(h => t - h.t < h.life);
    for (const h of holes) drawHole(h, (t - h.t) / h.life);
    streaks = streaks.filter(s => t - s.t < 0.16);
    g.globalCompositeOperation = 'lighter';
    for (const s of streaks) drawStreak(s, (t - s.t) / 0.16);
    g.globalCompositeOperation = 'source-over';
    dents = dents.filter(d => t - d.t < d.life);
    for (const d of dents) drawDent(d, (t - d.t) / d.life);
    crosshair(cx, cy, t);
    gun(t);
    g.restore();
    // screen edges: damage, low health, shield, overcharge
    if (me) {
      const low = play && me.hp != null && me.hp <= 25 && !me.down ? 0.35 + 0.25 * Math.sin(t * 6) : 0;
      vignette('255,20,60', Math.max(dmg * 0.85, low));
      if (me.shield > 0) vignette('0,229,255', 0.28 + 0.08 * Math.sin(t * 3));
      if (me.boost > 0) vignette('255,150,0', 0.3 + 0.1 * Math.sin(t * 8));
    }
    hud(t);
    if (!sideways() && !scanning && (playing() || practising() || (view.tag.stage === 'countdown'))) {
      g.fillStyle = 'rgba(5,10,18,.82)'; g.fillRect(0, 0, W, H);
      const r = Math.min(W, H) * 0.12, cx0 = W / 2, cy0 = H * 0.42, ang = -Math.PI / 2 * Math.min(1, (t % 2) / 1.2);
      g.save(); g.translate(cx0, cy0); g.rotate(ang); g.strokeStyle = '#00e5ff'; g.lineWidth = 4; roundRect(-r * 0.55, -r, r * 1.1, r * 2, 10); g.stroke(); g.restore();
      text('TURN YOUR PHONE SIDEWAYS', W / 2, H * 0.62, 20, '#fff', 'center', 900);
      text((DUCK ? 'Pixel Ducks' : 'Neon Tag') + ' plays in landscape. Tap to try full screen.', W / 2, H * 0.62 + 30, 14, '#9fdcff', 'center', 700);
      text('iPhone: turn off Portrait Orientation Lock in Control Centre.', W / 2, H * 0.62 + 54, 12, '#7fa8bd', 'center', 600);
    }
  }

  function drawScan(t) {
    const n = scanSigs.length, has = tracks.length > 0, r = Math.min(W, H) * 0.42;
    g.strokeStyle = has ? '#3dff9a' : 'rgba(255,255,255,.6)'; g.lineWidth = 3; g.setLineDash([10, 8]); g.lineDashOffset = -t * 30;
    roundRect(W / 2 - r * 0.8, H * 0.22, r * 1.6, H * 0.62, 30); g.stroke(); g.setLineDash([]);
    for (const k of tracks) {
      g.strokeStyle = '#3dff9a'; g.lineWidth = 2; g.shadowColor = '#3dff9a'; g.shadowBlur = 8;
      const q = k.f.torso.map(p => vmap().pt(p.x, p.y)); g.beginPath(); q.forEach((p, i) => i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])); g.closePath(); g.stroke(); g.shadowBlur = 0;
    }
    text('SCANNING YOUR OUTFIT', W / 2, H * 0.12, 20, '#fff', 'center', 900);
    text(has ? 'Hold still…' : 'Hold the phone at arm\'s length · show your top', W / 2, H * 0.12 + 28, 14, '#cfe6f2', 'center', 700);
    bar(W / 2 - 80, H * 0.9, 160, 10, n / SCAN_N, '#3dff9a', 0);
  }
  function brackets(pts, x, y, f, col, lw) {
    const q = grow(pts, x, y, f);
    g.strokeStyle = col; g.lineWidth = lw; g.lineCap = 'round'; g.shadowColor = col; g.shadowBlur = 10;
    for (let i = 0; i < 4; i++) {
      const p = q[i], a = q[(i + 1) % 4], b = q[(i + 3) % 4];
      g.beginPath(); g.moveTo(p[0] + (a[0] - p[0]) * 0.28, p[1] + (a[1] - p[1]) * 0.28); g.lineTo(p[0], p[1]); g.lineTo(p[0] + (b[0] - p[0]) * 0.28, p[1] + (b[1] - p[1]) * 0.28); g.stroke();
    }
    g.shadowBlur = 0;
  }
  function crosshair(x, y, t) {
    const locked = !!lock && t - lockSeen < LOCK_HOLD, col = locked ? '#ff2d55' : 'rgba(255,255,255,.9)';
    const r = locked ? 20 : 26 + Math.sin(t * 2) * 1.5, rot = t * (locked ? 2.5 : 0.4);
    g.save(); g.translate(x, y); g.strokeStyle = col; g.lineWidth = 2; g.shadowColor = locked ? '#ff2d55' : '#00e5ff'; g.shadowBlur = 8;
    g.rotate(rot);
    for (let i = 0; i < 4; i++) { g.beginPath(); g.arc(0, 0, r, i * Math.PI / 2 + 0.25, i * Math.PI / 2 + Math.PI / 2 - 0.25); g.stroke(); }
    g.rotate(-rot);
    for (let i = 0; i < 4; i++) { g.rotate(Math.PI / 2); g.beginPath(); g.moveTo(r + 4, 0); g.lineTo(r + 12, 0); g.stroke(); }
    g.fillStyle = col; g.beginPath(); g.arc(0, 0, 2.2, 0, 7); g.fill();
    // hit marker
    const hm = t - hitMark;
    if (hm < 0.35) {
      const k = 1 - hm / 0.35, s = 10 + (1 - k) * 8;
      g.strokeStyle = hitKo ? '#ff2d55' : '#fff'; g.lineWidth = hitKo ? 4 : 3; g.globalAlpha = k;
      for (const [dx, dy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) { g.beginPath(); g.moveTo(dx * s, dy * s); g.lineTo(dx * (s + 10), dy * (s + 10)); g.stroke(); }
      g.globalAlpha = 1;
    }
    g.restore();
  }
  // ---- the pistol: a small 3D model (centimetres, camera space: x right, y down, z forward), drawn with
  // perspective so it points at the crosshair, held in a gloved hand; the slide kicks back on each shot
  let gunF = 1;
  function P(x, y, z) {
    const k = recoil, land = W > H, gx = land ? 6.2 : 3.4, gy = (land ? 4.6 : 9.0) - k * 0.9, gz = 15 + k * 0.8;   // landscape: lower right, hands in view
    const yy = y + gy - (z * 0.07) * k;   // muzzle climbs on recoil
    const Z = z + gz;
    return [W / 2 + gunF * (x + gx) / Z, H / 2 + gunF * yy / Z];
  }
  function face(pts, fill, stroke) {
    g.beginPath(); pts.forEach((p, i) => i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])); g.closePath();
    g.fillStyle = fill; g.fill(); if (stroke) { g.strokeStyle = stroke; g.lineWidth = 1; g.stroke(); }
  }
  // a box's three faces that the camera sees (left, top, back)
  function box(x0, x1, y0, y1, z0, z1, cTop, cSide, cBack, slideBack) {
    const b = slideBack || 0;
    face([P(x0, y0, z0 - b), P(x0, y0, z1 - b), P(x0, y1, z1 - b), P(x0, y1, z0 - b)], cSide, 'rgba(255,255,255,.05)');
    face([P(x0, y0, z0 - b), P(x1, y0, z0 - b), P(x1, y0, z1 - b), P(x0, y0, z1 - b)], cTop, 'rgba(255,255,255,.08)');
    face([P(x0, y0, z0 - b), P(x1, y0, z0 - b), P(x1, y1, z0 - b), P(x0, y1, z0 - b)], cBack, 'rgba(0,0,0,.4)');
  }
  function lin(a, b, c0, c1) { const gr = g.createLinearGradient(a[0], a[1], b[0], b[1]); gr.addColorStop(0, c0); gr.addColorStop(1, c1); return gr; }
  let gloveTex = null;
  function glovePattern() {   // a fine leathery grain for the glove
    if (gloveTex) return gloveTex;
    const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d');
    x.fillStyle = '#3b413b'; x.fillRect(0, 0, 64, 64);
    for (let i = 0; i < 1100; i++) { const v = 38 + Math.random() * 46; x.fillStyle = `rgba(${v},${v + 3},${v},${0.35 + Math.random() * 0.4})`; x.fillRect(Math.random() * 64, Math.random() * 64, 1.4, 1.4); }
    return (gloveTex = g.createPattern(c, 'repeat'));
  }
  function blob(pts, fill, shade) {   // a smooth closed shape through points, optionally shaded light top-left to dark
    g.beginPath();
    const n = pts.length, mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    let m = mid(pts[n - 1], pts[0]); g.moveTo(m[0], m[1]);
    for (let i = 0; i < n; i++) { const q = mid(pts[i], pts[(i + 1) % n]); g.quadraticCurveTo(pts[i][0], pts[i][1], q[0], q[1]); }
    g.closePath(); g.fillStyle = fill; g.fill();
    if (shade) {
      const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
      const gr = g.createLinearGradient(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys));
      gr.addColorStop(0, 'rgba(255,255,255,.16)'); gr.addColorStop(0.45, 'rgba(0,0,0,0)'); gr.addColorStop(1, 'rgba(0,0,0,.55)');
      g.fillStyle = gr; g.fill();
    }
  }
  function capsule(a, b, r, fill, shade) {
    g.lineCap = 'round'; g.strokeStyle = fill; g.lineWidth = r * 2; g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke();
    if (shade) { g.strokeStyle = shade; g.lineWidth = r * 0.7; g.beginPath(); g.moveTo(a[0] - r * 0.25, a[1] - r * 0.45); g.lineTo(b[0] - r * 0.25, b[1] - r * 0.45); g.stroke(); }
  }
  function gun(t) {
    gunF = Math.min(W, H) * (W > H ? 0.95 : 1.05);
    const sb = recoil * 1.6;   // slide travel on recoil
    const sc = gunF / 22;      // px per cm near the grip, for glove sizes
    g.save(); g.shadowColor = 'rgba(0,0,0,.55)'; g.shadowBlur = 24; g.shadowOffsetY = 6;
    // grip (back strap and left panel), mostly under the hand
    face([P(-1.3, 1.2, 0.4), P(-1.3, 1.2, 4), P(-1.5, 11, 1.5), P(-1.5, 11, -2.4)], '#1a1c1f');
    face([P(-1.3, 1.2, 0.4), P(1.3, 1.2, 0.4), P(1.5, 11, -2.4), P(-1.5, 11, -2.4)], '#141618');
    g.shadowBlur = 0; g.shadowOffsetY = 0;
    // frame under the slide, and the trigger guard
    box(-1.15, 1.15, 1.3, 2.5, 3, 17.6, '#202326', lin(P(-1.15, 1.3, 3), P(-1.15, 2.5, 3), '#2a2d31', '#16181b'), '#191b1e');
    g.strokeStyle = '#1b1d20'; g.lineWidth = Math.max(3, sc * 0.55); g.lineJoin = 'round';
    g.beginPath(); const tg0 = P(-1.0, 2.5, 4.2), tg1 = P(-1.0, 4.6, 4.6), tg2 = P(-1.0, 4.8, 8.8), tg3 = P(-1.0, 2.5, 9.6);
    g.moveTo(tg0[0], tg0[1]); g.bezierCurveTo(tg1[0], tg1[1], tg2[0], tg2[1], tg3[0], tg3[1]); g.stroke();
    // the slide: matte black, lighter on top, with rear serrations
    box(-1.3, 1.3, -1.6, 1.3, 0, 18.6, lin(P(0, -1.6, 0), P(0, -1.6, 18.6), '#4a4e54', '#2b2e33'),
      lin(P(-1.3, -1.6, 0), P(-1.3, 1.3, 0), '#34383d', '#17191c'), lin(P(-1.3, -1.6, 0), P(1.3, 1.3, 0), '#2e3236', '#1c1f22'), sb);
    g.strokeStyle = 'rgba(0,0,0,.55)'; g.lineWidth = 1.2;
    for (let i = 0; i < 7; i++) { const z = 0.9 + i * 0.42 - sb; const a = P(-1.31, -1.3, z), b = P(-1.31, 1.0, z); g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); }
    g.strokeStyle = 'rgba(255,255,255,.18)'; g.lineWidth = 1; { const a = P(-1.3, -1.6, 0.2 - sb), b = P(-1.3, -1.6, 18.4 - sb); g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); }
    // ejection port on top
    face([P(0.1, -1.61, 6 - sb), P(1.1, -1.61, 6 - sb), P(1.1, -1.61, 9.5 - sb), P(0.1, -1.61, 9.5 - sb)], '#0e0f11');
    // sights: a notched rear sight and a front post with white dots
    box(-1.05, 1.05, -2.35, -1.6, 0.4, 1.5, '#3a3e43', '#26292d', '#2a2d31', sb);
    face([P(-0.3, -2.36, 0.4 - sb), P(0.3, -2.36, 0.4 - sb), P(0.3, -1.85, 0.4 - sb), P(-0.3, -1.85, 0.4 - sb)], '#0b0c0d');
    const d1 = P(-0.62, -2.05, 0.39 - sb), d2 = P(0.62, -2.05, 0.39 - sb), dr = Math.max(1.2, sc * 0.09);
    g.fillStyle = '#e9f0e6'; g.beginPath(); g.arc(d1[0], d1[1], dr, 0, 7); g.arc(d2[0], d2[1], dr, 0, 7); g.fill();
    box(-0.25, 0.25, -2.2, -1.6, 17.4, 18.1, '#3a3e43', '#26292d', '#2a2d31', sb);
    const d3 = P(0, -1.95, 17.39 - sb); g.fillStyle = '#e9f0e6'; g.beginPath(); g.arc(d3[0], d3[1], dr * 0.7, 0, 7); g.fill();
    // support hand: palm under the grip, fingers wrapped round the front below the trigger guard
    const tex = glovePattern();
    g.save(); g.shadowColor = 'rgba(0,0,0,.55)'; g.shadowBlur = 18;
    blob([P(-1.4, 4.4, 3.6), P(-4.6, 4.8, 2.8), P(-6.6, 11, 1.2), P(-4, 17, 0), P(-0.8, 13, 1.8)], tex, true);
    g.restore();
    for (let i = 0; i < 3; i++) {
      const y = 5.0 + i * 1.55, a = P(-1.5, y, 3.7 - i * 0.25), b = P(-4.2, y + 0.5, 2.8 - i * 0.2);
      capsule(a, b, sc * 0.55, '#262a26'); capsule(a, b, sc * 0.49, tex, 'rgba(255,255,255,.1)');
      const kn = P(-1.6, y, 3.75 - i * 0.25); g.fillStyle = 'rgba(255,255,255,.08)'; g.beginPath(); g.arc(kn[0], kn[1], sc * 0.35, 0, 7); g.fill();
    }
    // shooting hand: the back of the glove over the grip, down to the wrist, thumb along the frame
    g.save(); g.shadowColor = 'rgba(0,0,0,.6)'; g.shadowBlur = 22;
    blob([P(-1.2, 2.0, 2.6), P(-0.4, 0.9, 0.6), P(1.6, 0.7, -0.8), P(3.6, 2.6, -2.4), P(6.2, 9, -3.6), P(6.4, 17, -3), P(1, 17, -1), P(-0.6, 9, 0.6)], tex, true);
    g.restore();
    // seams and knuckle ridge
    g.strokeStyle = 'rgba(0,0,0,.45)'; g.lineWidth = 1.5;
    { const a = P(0.2, 1.4, 0), b = P(2.6, 3.2, -1.6), c = P(3.6, 6.5, -2.6); g.beginPath(); g.moveTo(a[0], a[1]); g.quadraticCurveTo(b[0], b[1], c[0], c[1]); g.stroke(); }
    { const a = P(1.2, 9.5, -1.6), b = P(4.5, 10.5, -2.8), c = P(6.3, 10, -3.4); g.strokeStyle = 'rgba(255,255,255,.12)'; g.lineWidth = 2.5; g.beginPath(); g.moveTo(a[0], a[1]); g.quadraticCurveTo(b[0], b[1], c[0], c[1]); g.stroke(); }
    blob([P(-0.3, 1.0, 0.6), P(1.4, 0.8, -0.6), P(2.8, 2.2, -1.6), P(1.0, 2.6, -0.4)], 'rgba(255,255,255,.08)');
    capsule(P(-1.5, 1.9, 1.4), P(-1.55, 1.95, 6.6), sc * 0.62, '#2f342f');
    capsule(P(-1.5, 1.9, 1.4), P(-1.55, 1.95, 6.6), sc * 0.56, tex, 'rgba(255,255,255,.12)');   // thumb
    g.restore();
    // ammo count bars on the side of the slide
  }
  function muzzle() { return P(0, -0.2, 18.8 - recoil * 1.6); }
  function flash(t, k) {
    const [x, y] = muzzle(), r = Math.min(W, H) * 0.09 * (0.6 + k * 0.6);
    radial(x, y, r * 1.8, '#ffb347', 0.55 * k); radial(x, y, r * 0.8, '#fff6d0', 0.95 * k);
    g.fillStyle = '#ffe9a8'; g.globalAlpha = 0.85 * k;
    for (let i = 0; i < 6; i++) { const a = i / 6 * Math.PI * 2 + t * 40, l = r * (1.2 + (i % 2) * 0.9);
      g.beginPath(); g.moveTo(x + Math.cos(a) * l, y + Math.sin(a) * l); g.lineTo(x + Math.cos(a + 0.18) * r * 0.25, y + Math.sin(a + 0.18) * r * 0.25); g.lineTo(x + Math.cos(a - 0.18) * r * 0.25, y + Math.sin(a - 0.18) * r * 0.25); g.fill(); }
    g.globalAlpha = 1;
  }
  // ---- bullet holes where your hits land: a tan chipped ring round a dark hole, a soot smudge beside it and
  // a burst of golden streaks; they stay a few seconds, so a run of hits leaves a little trail
  function addHole(x, y, big) {
    const t = now(), sz = (big ? 1.3 : 1) * Math.min(W, H) * 0.026;
    holes.push({ x, y, t, life: 3.2, sz, rot: Math.random() * 6.3, chips: Array.from({ length: 9 }, () => 0.8 + Math.random() * 0.45),
      sx: sz * (1.4 + Math.random() * 0.8), sy: sz * (0.2 + Math.random() * 0.6) });
    if (holes.length > 10) holes.shift();
    for (let i = 0; i < 9; i++) { const a = Math.random() * 6.3; streaks.push({ x, y, a, len: Math.min(W, H) * (0.12 + Math.random() * 0.22), t }); }
  }
  function drawHole(h, k) {
    const a = k < 0.75 ? 1 : (1 - k) / 0.25, r = h.sz;
    g.save(); g.globalAlpha = a; g.translate(h.x, h.y);
    // soot smudge, off to one side
    const sm = g.createRadialGradient(h.sx, h.sy, 0, h.sx, h.sy, r * 1.6); sm.addColorStop(0, 'rgba(45,32,25,.55)'); sm.addColorStop(1, 'rgba(45,32,25,0)');
    g.fillStyle = sm; g.beginPath(); g.ellipse(h.sx, h.sy, r * 1.6, r * 1.2, 0, 0, 7); g.fill();
    // chipped tan ring
    g.rotate(h.rot); g.beginPath();
    h.chips.forEach((c, i) => { const an = i / h.chips.length * Math.PI * 2, rr = r * c; i ? g.lineTo(Math.cos(an) * rr, Math.sin(an) * rr) : g.moveTo(Math.cos(an) * rr, Math.sin(an) * rr); });
    g.closePath();
    const ring = g.createRadialGradient(0, 0, r * 0.3, 0, 0, r * 1.2); ring.addColorStop(0, '#8a5a3c'); ring.addColorStop(0.55, '#e7b98f'); ring.addColorStop(1, 'rgba(231,185,143,.2)');
    g.fillStyle = ring; g.fill();
    // the dark hole, with a little highlight on its rim
    const hole = g.createRadialGradient(-r * 0.08, -r * 0.08, 0, 0, 0, r * 0.5); hole.addColorStop(0, '#1a0d07'); hole.addColorStop(0.7, '#3d2214'); hole.addColorStop(1, 'rgba(61,34,20,0)');
    g.fillStyle = hole; g.beginPath(); g.arc(0, 0, r * 0.5, 0, 7); g.fill();
    g.strokeStyle = 'rgba(255,235,210,.55)'; g.lineWidth = 1; g.beginPath(); g.arc(0, 0, r * 0.52, 3.6, 5.4); g.stroke();
    g.restore();
  }
  function drawStreak(s, k) {
    const a = 1 - k, l0 = s.len * (0.1 + k * 0.5), l1 = s.len * (0.35 + k * 0.65), dx = Math.cos(s.a), dy = Math.sin(s.a), w = 2.4 * a + 0.4;
    g.fillStyle = `rgba(255,214,140,${0.9 * a})`; g.beginPath();
    g.moveTo(s.x + dx * l0 - dy * w, s.y + dy * l0 + dx * w); g.lineTo(s.x + dx * l1, s.y + dy * l1); g.lineTo(s.x + dx * l0 + dy * w, s.y + dy * l0 - dx * w); g.fill();
  }
  // ---- cracked glass when you're the one hit
  function makeDent(x, y, size, life, big) {
    const rays = [], n = big ? 11 + Math.floor(Math.random() * 5) : 7 + Math.floor(Math.random() * 3);
    for (let i = 0; i < n; i++) {
      const a = i / n * Math.PI * 2 + (Math.random() - 0.5) * 0.5, len = size * (0.55 + Math.random() * 0.5), pts = [[0, 0]];
      let r = 0, aa = a;
      while (r < len) { r += size * (0.08 + Math.random() * 0.12); aa += (Math.random() - 0.5) * 0.35; pts.push([Math.cos(aa) * Math.min(r, len), Math.sin(aa) * Math.min(r, len)]); }
      rays.push(pts);
    }
    const rings = [0.28, big ? 0.55 : 0.5].map(f => rays.map(p => p[Math.max(1, Math.floor(p.length * f))]));
    return { x, y, size, t: now(), life, big, rays, rings };
  }
  function drawDent(d, k) {
    const a = k < 0.65 ? 1 : (1 - k) / 0.35;
    g.save(); g.translate(d.x, d.y); g.globalAlpha = a; g.lineJoin = 'round'; g.lineCap = 'round';
    const line = (pts, w, c, ox, oy) => { g.strokeStyle = c; g.lineWidth = w; g.beginPath(); pts.forEach((p, i) => i ? g.lineTo(p[0] + ox, p[1] + oy) : g.moveTo(p[0] + ox, p[1] + oy)); g.stroke(); };
    const w = d.big ? 1.7 : 1;
    for (const r of d.rays) { line(r, 2.4 * w, 'rgba(0,0,0,.5)', 1, 1.2); line(r, 1.2 * w, 'rgba(255,255,255,.95)', 0, 0); }
    for (const ring of d.rings) { const pts = ring.concat([ring[0]]); line(pts, 2 * w, 'rgba(0,0,0,.4)', 1, 1.2); line(pts, w, 'rgba(255,255,255,.75)', 0, 0); }
    // the impact itself: a dark pit with a bright chipped rim
    const hr = d.size * (d.big ? 0.09 : 0.14);
    const gr = g.createRadialGradient(0, 0, 0, 0, 0, hr * 2.2); gr.addColorStop(0, 'rgba(10,10,10,.95)'); gr.addColorStop(0.45, 'rgba(30,30,30,.7)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr; g.beginPath(); g.arc(0, 0, hr * 2.2, 0, 7); g.fill();
    g.strokeStyle = 'rgba(255,255,255,.75)'; g.lineWidth = 1.4; g.beginPath(); g.arc(0, 0, hr * 1.05, 0.3, 5.6); g.stroke();
    if (d.big) { const sh = g.createRadialGradient(0, 0, d.size * 0.2, 0, 0, d.size); sh.addColorStop(0, 'rgba(255,255,255,.08)'); sh.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = sh; g.beginPath(); g.arc(0, 0, d.size, 0, 7); g.fill(); }
    g.restore();
  }
  function radial(x, y, r, col, a) {
    const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, col); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.globalAlpha = a; g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); g.globalAlpha = 1;
  }
  function vignette(rgb, a) {
    if (a < 0.02) return;
    const gr = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.max(W, H) * 0.75);
    gr.addColorStop(0, `rgba(${rgb},0)`); gr.addColorStop(1, `rgba(${rgb},${Math.min(0.9, a)})`);
    g.fillStyle = gr; g.fillRect(0, 0, W, H);
  }
  function text(str, x, y, size, col, align, weight, bgCol) {
    g.font = `${weight || 700} ${size}px system-ui, -apple-system, sans-serif`; g.textAlign = align || 'left'; g.textBaseline = 'middle';
    if (bgCol) { const w = g.measureText(str).width + 14; g.fillStyle = bgCol; g.globalAlpha = 0.85; roundRect(align === 'center' ? x - w / 2 : x - 7, y - size * 0.7, w, size * 1.4, 6); g.fill(); g.globalAlpha = 1; }
    g.lineJoin = 'round'; g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,.55)'; g.strokeText(str, x, y); g.fillStyle = col; g.fillText(str, x, y);
  }
  function roundRect(x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
  function bar(x, y, w, h, f, col, shield) {
    g.fillStyle = 'rgba(0,0,0,.55)'; roundRect(x, y, w, h, h / 2); g.fill();
    g.fillStyle = col; roundRect(x, y, Math.max(h, w * Math.max(0, Math.min(1, f))), h, h / 2); g.fill();
    if (shield > 0) { g.fillStyle = '#00e5ff'; roundRect(x, y - h - 2, w * Math.min(1, shield / 50), h * 0.6, h * 0.3); g.fill(); }
  }
  function hud(t) {
    const tg = view.tag, top = 14 + (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sat')) || 0);
    const pad = 14, T = Math.max(top, 44);
    // health: four segments, one per hit
    if (me && me.hp != null) {
      text(me.name.toUpperCase(), pad, T, 13, me.color, 'left', 900);
      for (let i = 0; i < 4; i++) {
        const on = me.hp > i * 25, x = pad + i * 34;
        g.fillStyle = on ? (me.hp > 50 ? '#3dff9a' : me.hp > 25 ? '#ffd54d' : '#ff3b6b') : 'rgba(255,255,255,.15)';
        g.shadowColor = g.fillStyle; g.shadowBlur = on ? 10 : 0; roundRect(x, T + 12, 30, 10, 3); g.fill(); g.shadowBlur = 0;
      }
      if (me.shield > 0) { g.fillStyle = '#00e5ff'; roundRect(pad, T + 26, 132 * me.shield / 50, 5, 2.5); g.fill(); }
      if (tg.style === 2 && me.lives != null) text('♥'.repeat(Math.max(0, me.lives)), pad, T + 44, 15, '#ff3b6b', 'left', 900);
      if (me.boost > 0) text(`OVERCHARGE ${Math.ceil(me.boost)}s`, pad, T + 44 + (tg.style === 2 ? 20 : 0), 14, '#ffa000', 'left', 900);
    }
    // timer and score
    const left = Math.max(0, tg.left - (t - gotAt));
    if (DUCK && tg.round) text(`ROUND ${tg.round}/${tg.rounds}`, W / 2, T, 18, '#ffd27a', 'center', 900);
    if (DUCK && tg.stage === 'break') { text('ROUND CLEAR!', W / 2, H * 0.32, 40, '#ffd27a', 'center', 900); text(`Next round in ${Math.ceil(left)}`, W / 2, H * 0.32 + 44, 18, '#fff', 'center', 800); }
    if (!DUCK && tg.stage === 'play') text(`${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, '0')}`, W / 2, T, 22, left < 15 ? '#ff3b6b' : '#fff', 'center', 900);
    if (me) text(DUCK ? `🦆 ${me.hits || 0}   ${me.score} PTS` : `${me.score} PTS`, W - pad, T + 38, 15, '#fff', 'right', 900);
    if (tg.style === 1 && tg.team_score && me && me.team) {
      const mine = tg.team_score[me.team], theirs = tg.team_score[me.team === 'A' ? 'B' : 'A'];
      text(`TEAM ${me.team === 'A' ? 'BLUE' : 'RED'}  ${mine} – ${theirs}`, W / 2, T + 26, 14, me.team === 'A' ? '#4fc3ff' : '#ff5a6e', 'center', 900);
    }
    // kill feed
    feed = feed.filter(f => t - f.t < 4);
    feed.forEach((f, i) => { g.globalAlpha = Math.min(1, (4 - (t - f.t)) * 2); text(f.text, W - pad, T + 64 + i * 20, 13, f.ko ? '#ff6b8b' : '#cfe6f2', 'right', 700); });
    g.globalAlpha = 1;
    // ammo / reload
    if (playing()) {
      const bx = W - pad, by = H - 30;
      if (reloadAt) {
        const k = 1 - (reloadAt - t) / RELOAD;
        g.strokeStyle = 'rgba(255,255,255,.2)'; g.lineWidth = 5; g.beginPath(); g.arc(W / 2, H / 2, 40, 0, 7); g.stroke();
        g.strokeStyle = '#00e5ff'; g.beginPath(); g.arc(W / 2, H / 2, 40, -Math.PI / 2, -Math.PI / 2 + k * Math.PI * 2); g.stroke();
        text('RELOADING', W / 2, H / 2 + 60, 14, '#9ff6ff', 'center', 900);
      } else text(`${ammo} / ${MAX_AMMO}`, bx, by - 50, 20, ammo <= 2 ? '#ff3b6b' : '#fff', 'right', 900);
    }
    // centre messages
    if (tg.stage === 'countdown') {
      const n = Math.ceil(left);
      text(n > 0 ? String(n) : 'GO!', W / 2, H * 0.32, 90, '#fff', 'center', 900);
      text(DUCK ? 'AIM AT THE TV' : 'GET READY', W / 2, H * 0.32 + 64, 18, '#9fdcff', 'center', 900);
    }
    if (tg.stage === 'play' && me && (me.down || me.out)) {
      g.fillStyle = 'rgba(40,0,10,.35)'; g.fillRect(0, 0, W, H);
      text(me.out ? 'YOU\'RE OUT' : 'TAGGED!', W / 2, H * 0.36, 46, '#ff3b6b', 'center', 900);
      if (me.by) text('by ' + me.by, W / 2, H * 0.36 + 44, 20, '#fff', 'center', 800);
      if (!me.out) {
        const remain = Math.max(0, me.down - (t - gotAt)), k = 1 - remain / view.tag.respawn;
        g.strokeStyle = 'rgba(255,255,255,.2)'; g.lineWidth = 6; g.beginPath(); g.arc(W / 2, H * 0.6, 42, 0, 7); g.stroke();
        g.strokeStyle = '#00e5ff'; g.beginPath(); g.arc(W / 2, H * 0.6, 42, -Math.PI / 2, -Math.PI / 2 + k * Math.PI * 2); g.stroke();
        text(String(Math.ceil(remain)), W / 2, H * 0.6, 26, '#fff', 'center', 900);
        text('BACK IN', W / 2, H * 0.6 + 62, 13, '#9fdcff', 'center', 900);
      } else text('Watch the TV for the winner', W / 2, H * 0.36 + 76, 15, '#cfe6f2', 'center', 700);
    }
    if (tg.stage === 'play' && me && me.safe && !me.down) text('SPAWN SHIELD · fire to drop it', W / 2, H - 70, 13, '#9fdcff', 'center', 800);
    if (tg.drone && tg.stage === 'play') text('★ BONUS TARGET ON THE TV ★', W / 2, H * 0.18, 15, '#ffe14d', 'center', 900);
    // floating words
    pops = pops.filter(p => t - p.t < 1.1);
    pops.forEach((p, i) => { const a = t - p.t; g.globalAlpha = Math.min(1, (1.1 - a) * 3);
      text(p.text, W / 2, H / 2 - 70 - a * 50 - i * 30, 22 * p.big, p.col, 'center', 900); });
    g.globalAlpha = 1;
  }

  // ------------------------------------------------------------------ entry points from play.html
  window.TagPlay = {
    update(v, a) {
      const duck = v.mode === 'ducks';
      if (duck) v = Object.assign({}, v, { tag: v.ducks });
      if (root && builtDuck !== duck) teardown();
      DUCK = duck;
      api = a; view = v; gotAt = now(); myId = v.you && v.you.id;
      me = v.tag.roster.find(r => r.id === myId) || null;
      if (me) me.score = (v.players.find(p => p.id === myId) || {}).score || me.score;
      build();
      if (!window.isSecureContext || !navigator.mediaDevices) camState = 'insecure';
      else if (['countdown', 'play', 'break'].includes(v.tag.stage)) { if (scanning) scanning = false; if (camState === 'off' || facing !== 'environment') startCam('environment'); }
      if (v.phase === 'lobby') { ammo = MAX_AMMO; reloadAt = 0; }
      renderPanel(false);
    },
    event: onEvent,
    leave: teardown,
    get active() { return !!root; },
  };
})();
