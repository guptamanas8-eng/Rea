// Neon Tag, phone side: the camera is your blaster. Players wear square tags; when a tag sits under
// the crosshair the sights lock on, and a trigger pull sends that tag's number to the server, which
// decides the hit. Everything on screen is drawn here: AR brackets that follow each tag, the beam,
// the blaster, hit markers, damage, shields, respawn. Works in Chrome on Android and Safari on iPhone.
(function () {
  'use strict';
  const MAX_AMMO = 10, RELOAD = 1.5, FIRE_GAP = 0.2, CROP = 0.62, N = 400, DET_EVERY = 0.065, LOCK_HOLD = 0.2;
  let root = null, video, cv, g, W = 0, H = 0, dpr = 1, stream = null, camState = 'off', camMsg = '';
  let det = null, cropCv, cropCtx, lastDet = 0, markers = [], lock = null, lockSeen = 0, lockSound = 0;
  let view = null, api = null, me = null, myId = null, gotAt = 0, raf = 0, panelKey = '', wakeLock = null;
  let ammo = MAX_AMMO, reloadAt = 0, lastFire = 0, recoil = 0, shake = 0, dmg = 0, beams = [], sparks = [], pops = [], feed = [], hitMark = 0, hitKo = false;
  let lastBeep = -1, tagOverlay = null;
  const now = () => performance.now() / 1000;
  const $ = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const buzz = ms => { try { navigator.vibrate && navigator.vibrate(ms); } catch (e) {} };

  // ------------------------------------------------------------------ setup
  const CSS = `
  #tagroot { position:fixed; inset:0; z-index:50; background:#000; overflow:hidden; touch-action:none; user-select:none; -webkit-user-select:none; -webkit-touch-callout:none; font-family:system-ui, -apple-system, sans-serif; color:#e6f7ff; }
  #tagroot video { position:absolute; inset:0; width:100%; height:100%; object-fit:cover; transition:filter .4s, transform .08s; }
  #tagroot video.down { filter:grayscale(1) brightness(.45) contrast(1.1); }
  #tagroot canvas.hud { position:absolute; inset:0; width:100%; height:100%; pointer-events:none; }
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
  #tagshow { position:fixed; inset:0; z-index:60; background:#fff; display:flex; flex-direction:column; align-items:center; justify-content:center; color:#111; font-family:system-ui, sans-serif; }
  #tagshow .mk2 { width:min(86vw,86vh); aspect-ratio:1; } #tagshow .mk2 svg { width:100%; height:100%; display:block; }
  #tagshow div.n { font-size:28px; font-weight:900; margin:10px; }`;

  function build() {
    if (root) return;
    if (!document.getElementById('tagcss')) { const st = $('style'); st.id = 'tagcss'; st.textContent = CSS; document.head.append(st); }
    root = $('div'); root.id = 'tagroot';
    video = $('video'); video.setAttribute('playsinline', ''); video.setAttribute('webkit-playsinline', ''); video.muted = true; video.autoplay = true;
    cv = $('canvas', 'hud'); g = cv.getContext('2d');
    const tb = $('div', 'tb');
    const showBtn = $('button', null, 'My tag'); showBtn.onclick = e => { e.stopPropagation(); showTag(); };
    const leaveBtn = $('button', null, 'Leave'); leaveBtn.onclick = e => { e.stopPropagation(); if (confirm('Leave the game?')) api.leave(); };
    tb.append(showBtn, leaveBtn);
    const rl = $('button', 'reload', 'RELOAD'); rl.onpointerdown = e => { e.stopPropagation(); startReload(); };
    root.append(video, cv, tb, rl);
    root.panel = null; root.reloadBtn = rl;
    root.addEventListener('pointerdown', onTrigger);
    document.body.append(root);
    cropCv = document.createElement('canvas'); cropCv.width = cropCv.height = N;
    cropCtx = cropCv.getContext('2d', { willReadFrequently: true });
    addEventListener('resize', size); size();
    raf = requestAnimationFrame(frame);
  }
  function size() { dpr = Math.min(2, devicePixelRatio || 1); W = innerWidth; H = innerHeight; cv.width = W * dpr; cv.height = H * dpr; }
  function teardown() {
    if (!root) return;
    cancelAnimationFrame(raf); stopCam(); root.remove(); root = null; panelKey = '';
    removeEventListener('resize', size);
    if (wakeLock) { try { wakeLock.release(); } catch (e) {} wakeLock = null; }
  }

  // ------------------------------------------------------------------ camera
  async function startCam() {
    if (camState === 'on' || camState === 'starting') return;
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { camState = 'insecure'; renderPanel(true); return; }
    camState = 'starting'; renderPanel(true);
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } });
      video.srcObject = stream; await video.play();
      camState = 'on'; camMsg = '';
      try { if (navigator.wakeLock) wakeLock = await navigator.wakeLock.request('screen'); } catch (e) {}
      if (!det) det = new AR.Detector({ dictionaryName: 'ARUCO_MIP_36h12', maxHammingDistance: 4 });
    } catch (e) {
      camState = 'error';
      camMsg = e && e.name === 'NotAllowedError' ? 'Camera permission was refused. Allow the camera for this page in your browser settings, then reload.'
        : 'The camera could not start (' + (e && (e.name || e.message)) + ').';
    }
    renderPanel(true);
  }
  function stopCam() { if (stream) stream.getTracks().forEach(t => t.stop()); stream = null; camState = 'off'; if (video) video.srcObject = null; }

  // ------------------------------------------------------------------ detection
  function vmap() {   // video pixels -> screen pixels for object-fit: cover
    const vw = video.videoWidth, vh = video.videoHeight, s = Math.max(W / vw, H / vh);
    return { s, ox: (W - vw * s) / 2, oy: (H - vh * s) / 2, vw, vh };
  }
  function validIds() {
    const t = view && view.tag, ids = new Map();
    if (!t) return ids;
    for (const r of t.roster) if (r.id !== myId && r.tag) ids.set(r.tag, r);
    if (t.drone) ids.set(t.drone_tag, { drone: t.drone });
    return ids;
  }
  function detect() {
    if (camState !== 'on' || !video.videoWidth || !det) return;
    const m = vmap(), side = Math.min(m.vw, m.vh) * CROP, sx = (m.vw - side) / 2, sy = (m.vh - side) / 2, k = side / N;
    cropCtx.drawImage(video, sx, sy, side, side, 0, 0, N, N);
    let found;
    try { found = det.detect(cropCtx.getImageData(0, 0, N, N)); } catch (e) { found = []; }
    const ids = validIds(), cx = W / 2, cy = H / 2;
    markers = [];
    for (const f of found) {
      const who = ids.get(f.id); if (!who) continue;
      const pts = f.corners.map(c => [(sx + c.x * k) * m.s + m.ox, (sy + c.y * k) * m.s + m.oy]);
      const mx = pts.reduce((a, p) => a + p[0], 0) / 4, my = pts.reduce((a, p) => a + p[1], 0) / 4;
      const sz = (Math.hypot(pts[0][0] - pts[2][0], pts[0][1] - pts[2][1]) + Math.hypot(pts[1][0] - pts[3][0], pts[1][1] - pts[3][1])) / 2 / Math.SQRT2;
      markers.push({ id: f.id, who, pts, x: mx, y: my, size: sz, d: Math.hypot(mx - cx, my - cy) });
    }
    lastDet = now();
    // lock on: the crosshair is on the tag, or close enough (a little aim help)
    const ally = mk => mk.who.team && me && me.team && mk.who.team === me.team;
    const cand = markers.filter(mk => !ally(mk) && (mk.d < Math.max(30, mk.size * 0.95) || inside([cx, cy], grow(mk.pts, mk.x, mk.y, 1.5))))
      .sort((a, b) => a.d - b.d)[0];
    if (cand) { if (!lock || lock.id !== cand.id) { if (now() - lockSound > 0.25) { TagFX.sfx.lock(); lockSound = now(); } } lock = cand; lockSeen = lastDet; }
    else if (lock && lastDet - lockSeen > LOCK_HOLD) lock = null;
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
  function playing() { const t = view && view.tag; return t && t.stage === 'play' && me && !me.down && !me.out; }
  function onTrigger(e) {
    if (e.target.closest && e.target.closest('.panel, .tb, .reload')) return;
    TagFX.unlock();
    if (camState !== 'on') return;
    if (!playing()) return;
    const t = now();
    if (t - lastFire < FIRE_GAP) return;
    if (reloadAt) { TagFX.sfx.empty(); return; }
    if (ammo <= 0) { TagFX.sfx.empty(); startReload(); return; }
    if (t - lastDet > 0.12) detect();
    const target = lock && t - lockSeen < LOCK_HOLD + 0.05 ? lock : null;
    ammo--; lastFire = t; recoil = 1; shake = Math.max(shake, 0.25);
    const col = me.color || '#00e5ff';
    beams.push({ t, to: target ? [target.x, target.y] : [W / 2, H / 2], col, hit: !!target });
    for (let i = 0; i < (target ? 16 : 6); i++) { const a = Math.random() * 6.3, v = 120 + Math.random() * 380;
      sparks.push({ x: target ? target.x : W / 2, y: target ? target.y : H / 2, vx: Math.cos(a) * v, vy: Math.sin(a) * v, t, life: 0.25 + Math.random() * 0.3, col }); }
    TagFX.sfx.laser(1); buzz(18);
    const marker = target ? target.id : null;
    api.post('tag/shot', { marker }).then(j => {
      if (!j) return;
      if (j.hit) {
        hitMark = now(); hitKo = !!j.ko; TagFX.sfx.hit(); buzz(j.ko ? [30, 40, 60] : 35);
        if (j.drone) pop(j.drone === 'shield' ? '+SHIELD' : j.drone === 'overcharge' ? 'OVERCHARGE!' : '+80 BONUS', '#ffe14d', 1.4);
        else if (j.ko) { TagFX.sfx.ko(); pop(j.out ? `${j.name} IS OUT!` : `TAGGED ${j.name}!`, '#ff3b6b', 1.6); pop('+60', '#fff', 1); }
        else pop('+10', '#fff', 0.8);
      } else if (j.why === 'teammate') pop('Teammate!', '#7CFC9A', 0.9);
      else if (j.why === 'protected') pop(`${j.name} just respawned`, '#9fdcff', 0.9);
    });
    if (ammo === 0) setTimeout(startReload, 250);
  }
  function startReload() { if (reloadAt || ammo === MAX_AMMO || !playing()) return; reloadAt = now() + RELOAD; TagFX.sfx.reload(); }
  function pop(text, col, big) { pops.push({ text, col, t: now(), big: big || 1 }); }

  // ------------------------------------------------------------------ events from the server
  function onEvent(ev) {
    if (!root) return;
    if (ev.type === 'tag_hit') {
      feed.push({ t: now(), text: `${ev.by_name} ⚡ ${ev.to_name}`, ko: ev.ko }); feed = feed.slice(-4);
      if (ev.to === myId) {
        dmg = 1; shake = Math.max(shake, ev.ko ? 1 : 0.6); buzz(ev.ko ? [80, 60, 200] : 70);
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
    const t = view.tag, stage = view.phase === 'over' ? 'over' : t.stage || 'lobby';
    const key = [stage, camState, camMsg, me && me.team, t.you_tag, stage === 'over' ? view.players.map(p => p.score).join() : ''].join('|');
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
    } else if (stage === 'over') {
      const ranked = t.roster.slice().sort((a, b) => b.score - a.score), mine = ranked.findIndex(r => r.id === myId) + 1, r = me || {};
      html = `<h1>${mine === 1 ? '🏆 YOU WIN!' : 'GAME OVER'}</h1><p>You finished <b>#${mine}</b> of ${ranked.length}</p>
        <div class="row"><span>Score</span><b>${r.score || 0}</b></div><div class="row"><span>Tags</span><b>${r.kills || 0}</b></div>
        <div class="row"><span>Times tagged</span><b>${r.deaths || 0}</b></div><div class="row"><span>Accuracy</span><b>${r.acc == null ? '–' : r.acc + '%'}</b></div>
        <p style="margin-top:14px">${ranked.map((x, i) => `${i + 1}. <span style="color:${x.color}">●</span> ${esc(x.name)} – ${x.score}`).join('<br>')}</p><p>Waiting for the host to play again…</p>`;
    } else if (stage === 'lobby' || camState !== 'on') {
      const teamTxt = t.style === 1 ? '<p>Teams are picked when the host starts. Don\'t shoot your own team!</p>' : t.style === 2 ? `<p>Survival: ${t.lives} lives each, last one standing wins.</p>` : `<p>Free-for-all for ${t.minutes} minutes. Most points wins.</p>`;
      html = `<h1>NEON TAG</h1><p>Your tag is <b>number ${t.you_tag}</b>. Wear it flat on your chest so others can shoot it.</p>
        <div class="mk" style="--c:${me ? me.color : '#00e5ff'}">${TagFX.markerSVG(t.you_tag)}</div>
        <a class="btn ghost" href="/tags?tag=${t.you_tag}" target="_blank">Print my tag</a><button class="btn ghost" data-a="show">Show my tag full screen (for a spare phone)</button>
        ${teamTxt}${camState === 'starting' ? '<p>Starting camera…</p>' : `<button class="btn" data-a="cam">${stage === 'lobby' ? 'Turn on camera and practise' : 'Turn on camera to play'}</button>`}
        <p>Point the crosshair at someone's tag and tap anywhere to fire. ${MAX_AMMO} shots, then reload.</p>`;
    }
    if (!html) return;
    const p = $('div', 'panel', html);
    p.addEventListener('pointerdown', e => e.stopPropagation());
    p.querySelectorAll('[data-a]').forEach(b => b.onclick = () => { TagFX.unlock(); if (b.dataset.a === 'cam') startCam(); else if (b.dataset.a === 'show') showTag(); });
    root.append(p); root.panel = p;
  }
  function showTag() {
    if (tagOverlay) return;
    const t = view.tag;
    tagOverlay = $('div'); tagOverlay.id = 'tagshow';
    tagOverlay.innerHTML = `<div class="n"></div><div class="mk2">${TagFX.markerSVG(t.you_tag)}</div><div>Tag ${t.you_tag} · turn brightness up · tap to close</div>`;
    tagOverlay.querySelector('.n').textContent = me ? me.name : '';
    tagOverlay.style.borderTop = `16px solid ${me ? me.color : '#000'}`;
    tagOverlay.onclick = () => { tagOverlay.remove(); tagOverlay = null; };
    document.body.append(tagOverlay);
  }

  // ------------------------------------------------------------------ drawing
  function frame() {
    raf = requestAnimationFrame(frame);
    const t = now();
    if (camState === 'on' && t - lastDet > DET_EVERY) detect();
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
    video.style.transform = `translate(${sx}px,${sy}px) scale(${1 + recoil * 0.012})`;
    root.reloadBtn.style.display = playing() ? '' : 'none';
  }

  function draw(t) {
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    if (camState !== 'on' || !view || !view.tag) return;
    const tg = view.tag, cx = W / 2, cy = H / 2, play = tg.stage === 'play';
    const sx = (Math.random() - 0.5) * shake * 10, sy = (Math.random() - 0.5) * shake * 10;
    g.save(); g.translate(sx, sy);
    // AR brackets on every tag in view
    for (const mk of markers) {
      if (t - lastDet > 0.3) break;
      const isLock = lock && lock.id === mk.id, w = mk.who, col = w.drone ? '#ffe14d' : w.color || '#fff';
      const ally = w.team && me && me.team && w.team === me.team;
      brackets(mk.pts, mk.x, mk.y, isLock ? 1.25 + Math.sin(t * 20) * 0.04 : 1.45, ally ? '#7CFC9A' : isLock ? '#ff2d55' : col, isLock ? 3.5 : 2);
      const label = w.drone ? `BONUS: ${w.drone.kind.toUpperCase()}` : (ally ? 'ALLY · ' : '') + w.name;
      const ly = Math.min(...mk.pts.map(p => p[1])) - mk.size * 0.35 - 10;
      text(label, mk.x, ly, 15, isLock ? '#fff' : col, 'center', 800, isLock ? '#ff2d55' : null);
      if (!w.drone && w.hp != null) bar(mk.x - 34, ly + 8, 68, 6, w.hp / 100, w.down ? '#555' : w.hp > 50 ? '#3dff9a' : w.hp > 25 ? '#ffd54d' : '#ff3b6b', w.shield);
      if (w.down) text('DOWN', mk.x, mk.y, 18, '#aaa', 'center', 900);
    }
    // beams, sparks
    const tip = blasterTip();
    g.globalCompositeOperation = 'lighter';
    beams = beams.filter(b => t - b.t < 0.16);
    for (const b of beams) {
      const k = 1 - (t - b.t) / 0.16;
      beam(tip[0], tip[1], b.to[0], b.to[1], b.col, k);
      if (k > 0.5) radial(tip[0], tip[1], 70 * k, b.col, 0.9 * k);
      radial(b.to[0], b.to[1], (b.hit ? 60 : 30) * k, b.hit ? '#ffffff' : b.col, 0.8 * k);
    }
    sparks = sparks.filter(s => t - s.t < s.life);
    for (const s of sparks) {
      const a = (t - s.t), k = 1 - a / s.life, x = s.x + s.vx * a, y = s.y + s.vy * a + 300 * a * a;
      g.strokeStyle = s.col; g.globalAlpha = k; g.lineWidth = 2.5; g.beginPath(); g.moveTo(x, y); g.lineTo(x - s.vx * 0.03, y - s.vy * 0.03); g.stroke();
    }
    g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    crosshair(cx, cy, t);
    blaster(t);
    g.restore();
    // screen edges: damage, low health, shield, overcharge
    if (me) {
      const low = play && me.hp != null && me.hp <= 25 && !me.down ? 0.35 + 0.25 * Math.sin(t * 6) : 0;
      vignette('255,20,60', Math.max(dmg * 0.85, low));
      if (me.shield > 0) vignette('0,229,255', 0.28 + 0.08 * Math.sin(t * 3));
      if (me.boost > 0) vignette('255,150,0', 0.3 + 0.1 * Math.sin(t * 8));
    }
    hud(t);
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
  // the blaster in the bottom-right corner, kicking back on each shot
  function blasterGeom() { const s = Math.min(W, H) / 400; return { s, x: W * 0.64 + recoil * 8 * s, y: H - 20 * s + recoil * 22 * s }; }
  function blasterTip() { const b = blasterGeom(); return [b.x - 18 * b.s, b.y - 118 * b.s]; }
  function blaster(t) {
    const { s, x, y } = blasterGeom(), col = (me && me.color) || '#00e5ff';
    g.save(); g.translate(x, y); g.scale(s, s); g.rotate(-0.22 - recoil * 0.08);
    const metal = g.createLinearGradient(-40, 0, 60, 0); metal.addColorStop(0, '#1b2129'); metal.addColorStop(0.45, '#4a5563'); metal.addColorStop(1, '#151a20');
    g.shadowColor = 'rgba(0,0,0,.6)'; g.shadowBlur = 18;
    // grip and body
    g.fillStyle = metal; g.beginPath(); g.moveTo(-10, 40); g.lineTo(46, 40); g.lineTo(52, -30); g.lineTo(34, -96); g.lineTo(-2, -110); g.lineTo(-30, -96); g.lineTo(-34, -20); g.closePath(); g.fill();
    g.shadowBlur = 0;
    // barrel
    const bg = g.createLinearGradient(-30, 0, 10, 0); bg.addColorStop(0, '#2a323c'); bg.addColorStop(0.5, '#8794a3'); bg.addColorStop(1, '#232a33');
    g.fillStyle = bg; g.beginPath(); g.moveTo(-26, -96); g.lineTo(-6, -96); g.lineTo(-10, -128); g.lineTo(-24, -128); g.closePath(); g.fill();
    // energy strips in the player's colour
    const pulse = 0.55 + 0.45 * Math.sin(t * 4) + recoil;
    g.globalCompositeOperation = 'lighter'; g.shadowColor = col; g.shadowBlur = 16 * pulse;
    g.fillStyle = col; g.globalAlpha = Math.min(1, 0.5 + pulse * 0.4);
    g.fillRect(14, -80, 6, 70); g.fillRect(-20, -86, 4, 50);
    // ammo cells on the side
    for (let i = 0; i < MAX_AMMO; i++) { g.globalAlpha = i < ammo ? 0.95 : 0.12; g.fillRect(26, -2 - i * 7, 12, 4.5); }
    g.globalAlpha = 1; g.shadowBlur = 0; g.globalCompositeOperation = 'source-over';
    g.restore();
  }
  function beam(x1, y1, x2, y2, col, k) {
    const ang = Math.atan2(y2 - y1, x2 - x1), nx = -Math.sin(ang), ny = Math.cos(ang);
    for (const [w0, w1, c, a] of [[22, 8, col, 0.25], [10, 4, col, 0.6], [4, 1.5, '#ffffff', 1]]) {
      g.fillStyle = c; g.globalAlpha = a * k; g.beginPath();
      g.moveTo(x1 + nx * w0 / 2, y1 + ny * w0 / 2); g.lineTo(x2 + nx * w1 / 2, y2 + ny * w1 / 2); g.lineTo(x2 - nx * w1 / 2, y2 - ny * w1 / 2); g.lineTo(x1 - nx * w0 / 2, y1 - ny * w0 / 2); g.fill();
    }
    g.globalAlpha = 1;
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
    if (tg.stage === 'play') text(`${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, '0')}`, W / 2, T, 22, left < 15 ? '#ff3b6b' : '#fff', 'center', 900);
    if (me) text(`${me.score} PTS`, W - pad, T + 38, 15, '#fff', 'right', 900);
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
      text('GET READY', W / 2, H * 0.32 + 64, 18, '#9fdcff', 'center', 900);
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
      api = a; view = v; gotAt = now(); myId = v.you && v.you.id;
      me = v.tag.roster.find(r => r.id === myId) || null;
      if (me) me.score = (v.players.find(p => p.id === myId) || {}).score || me.score;
      build();
      if (!window.isSecureContext || !navigator.mediaDevices) camState = 'insecure';
      else if (camState === 'off' && (v.tag.stage === 'countdown' || v.tag.stage === 'play')) startCam();
      if (v.phase === 'lobby') { ammo = MAX_AMMO; reloadAt = 0; }
      renderPanel(false);
    },
    event: onEvent,
    leave: teardown,
    get active() { return !!root; },
  };
})();
