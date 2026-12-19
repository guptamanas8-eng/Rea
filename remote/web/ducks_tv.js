// Pixel Ducks, TV side: a retro dusk lake drawn at 320x180 and blown up with hard pixels.
// Ducks take off from the reeds, zig-zag about and fly away if nobody gets them. When any phone fires, the
// screen flashes black for a moment with a bright coloured box over each duck (one colour per duck); the
// phone's camera reads which colour was under its crosshair. All art and sounds here are drawn and synthesised
// in code for this game.
(function () {
  'use strict';
  const LW = 320, LH = 180, FLASH = 0.26, WATER = 146;
  const SLOT = ['#ff0000', '#ffff00', '#00ff00', '#0060ff'];         // target colours, must match the phone's
  const LEVEL = ['EASY', 'NORMAL', 'HARD'];
  let canvas, g, lo, L, raf = 0, view = null, gotAt = 0, qr = null, qrUrl = '';
  let ducks = new Map(), pops = [], splashes = [], feathers = [], flashUntil = 0, lastStage = '', lastBeep = -1, tally = [], deco = [];
  let scale = 1, ox = 0, oy = 0;
  const now = () => performance.now() / 1000;

  // ------------------------------------------------------------------ tiny seeded random
  function rng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }

  // ------------------------------------------------------------------ chip sounds
  let ac = null, out = null;
  function actx() {
    if (!ac) { try { ac = new (window.AudioContext || window.webkitAudioContext)(); out = ac.createGain(); out.gain.value = 0.35; out.connect(ac.destination); } catch (e) { return null; } }
    if (ac.state === 'suspended') ac.resume();
    return ac;
  }
  function beep(type, f0, f1, dur, vol, when) {
    const a = actx(); if (!a) return;
    const t = a.currentTime + (when || 0), o = a.createOscillator(), v = a.createGain();
    o.type = type; o.frequency.setValueAtTime(f0, t); if (f1) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    v.gain.setValueAtTime(vol, t); v.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(v); v.connect(out); o.start(t); o.stop(t + dur + 0.02);
  }
  function noise(dur, vol, freq, type, when) {
    const a = actx(); if (!a) return;
    const t = a.currentTime + (when || 0), n = Math.floor(a.sampleRate * dur), b = a.createBuffer(1, n, a.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
    const s = a.createBufferSource(), f = a.createBiquadFilter(), v = a.createGain();
    s.buffer = b; f.type = type || 'lowpass'; f.frequency.value = freq; v.gain.value = vol;
    s.connect(f); f.connect(v); v.connect(out); s.start(t);
  }
  const SFX = {
    quack() { beep('square', 620, 380, 0.09, 0.18); beep('square', 560, 340, 0.11, 0.16, 0.13); },
    shot() { noise(0.12, 0.6, 2400, 'highpass'); beep('square', 180, 60, 0.08, 0.25); },
    hit() { beep('square', 1200, 900, 0.05, 0.2); beep('square', 900, 160, 0.7, 0.16, 0.08); },
    splash() { noise(0.35, 0.5, 900); },
    gold() { [988, 1319, 1568, 1976].forEach((f, i) => beep('square', f, 0, 0.09, 0.14, i * 0.06)); },
    escape() { [523, 659, 784].forEach((f, i) => beep('triangle', f, f * 1.06, 0.1, 0.18, i * 0.09)); },
    count(go) { beep('square', go ? 1046 : 523, 0, go ? 0.35 : 0.12, 0.2); },
    round() { [523, 659, 784, 1046].forEach((f, i) => beep('square', f, 0, 0.12, 0.16, i * 0.1)); },
    clear() { [784, 659, 784, 1046, 1318].forEach((f, i) => beep('square', f, 0, 0.13, 0.16, i * 0.11)); },
    win() { [523, 523, 523, 698, 880, 784, 1046].forEach((f, i) => beep('square', f, 0, i === 6 ? 0.6 : 0.14, 0.17, i * 0.15)); },
  };

  // ------------------------------------------------------------------ pixel text: drawn small, then hard-edged
  const textCache = new Map();
  function glyphs(str, col, size) {
    const key = str + '|' + col + '|' + size;
    let c = textCache.get(key);
    if (c) return c;
    const m = document.createElement('canvas').getContext('2d');
    const font = `bold ${size}px "Courier New", monospace`;
    m.font = font;
    const w = Math.ceil(m.measureText(str).width) + 2, h = Math.ceil(size * 1.25) + 2;
    c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d'); x.font = font; x.textBaseline = 'top'; x.fillStyle = col; x.fillText(str, 1, 1);
    const id = x.getImageData(0, 0, w, h), d = id.data;
    for (let i = 3; i < d.length; i += 4) d[i] = d[i] > 110 ? 255 : 0;
    x.putImageData(id, 0, 0);
    if (textCache.size > 400) textCache.clear();
    textCache.set(key, c);
    return c;
  }
  function ptext(str, x, y, col, align, size, shadow) {
    str = String(str); size = size || 8;
    const c = glyphs(str, col, size), w = c.width;
    const px = Math.round(align === 'center' ? x - w / 2 : align === 'right' ? x - w : x), py = Math.round(y);
    if (shadow !== false) L.drawImage(glyphs(str, shadow || '#140a20', size), px + 1, py + 1);
    L.drawImage(c, px, py);
    return w;
  }

  // ------------------------------------------------------------------ duck sprites (16 x 12, facing right)
  const FRAMES = [
    ['................', '.....kk.........', '....kwwk........', '....kwwwk..kkk..', '.....kwwwkkhhhk.', '..kkkkwwwkhhehk.',
     '.kbbbbbwwbbhhkyy', 'kbbbbbbbbbbbkyy.', '.klllllbbbbbk...', '..kkllllllkk....', '....kkkkkk......', '................'],
    ['................', '................', '...........kkk..', '..........khhhk.', '..kkkkkkkkhhehk.', '.kbwwwwwwbbhhkyy',
     'kbbbwwwwwbbbkyy.', '.klllllbbbbbk...', '..kkllllllkk....', '....kkkkkk......', '................', '................'],
    ['................', '................', '...........kkk..', '..........khhhk.', '..kkkkkkk.khhehk', '.kbbbbbbbkkhhkyy',
     'kbbbbbbwwwbbkyy.', '.klllllkwwwbk...', '..kkllllkwwk....', '....kkkkkwk.....', '.........k......', '................'],
    // hit: wings flung up, eye wide
    ['..kk......kk....', '.kwwk....kwwk...', '.kwwwk..kwwwk...', '..kwwwkkwwwk.kk.', '...kwwwwwwkkhhk.', '..kkbwwwwbkhhhhk',
     '.kbbbbbbbbkhkkhk', 'kbbbbbbbbbbkyyyk', '.klllllbbbbkkkk.', '..kkllllllkk....', '....kkkkkk......', '................'],
  ];
  const PLUMES = [
    { k: '#140c18', h: '#1f8a6e', b: '#8f8a80', w: '#5d5a55', l: '#c9c2b0', y: '#f2b33d', e: '#ffffff' },   // teal-head
    { k: '#140c18', h: '#7a3b1e', b: '#a0623a', w: '#6b3c22', l: '#e0b98a', y: '#f2b33d', e: '#ffffff' },   // rust
    { k: '#140c18', h: '#5b2a86', b: '#6e6a8a', w: '#433f63', l: '#b9b4d6', y: '#ff9f43', e: '#ffffff' },   // plum
  ];
  const GOLD = { k: '#3a1d00', h: '#ffd23a', b: '#ffb000', w: '#e08a00', l: '#fff1a8', y: '#ff6b00', e: '#ffffff' };
  const spriteCache = new Map();
  function sprite(frame, pal, palKey) {
    const key = frame + '|' + palKey;
    let c = spriteCache.get(key);
    if (c) return c;
    c = document.createElement('canvas'); c.width = 16; c.height = 12;
    const x = c.getContext('2d');
    FRAMES[frame].forEach((row, j) => { for (let i = 0; i < 16; i++) { const ch = row[i]; if (ch && ch !== '.') { x.fillStyle = pal[ch]; x.fillRect(i, j, 1, 1); } } });
    spriteCache.set(key, c);
    return c;
  }
  function drawDuck(d, t) {
    const pal = d.gold ? GOLD : PLUMES[d.plume], pk = d.gold ? 'g' : String(d.plume);
    let frame, flipY = false;
    if (d.mode === 'hit') frame = 3;
    else if (d.mode === 'fall') { frame = 3; flipY = Math.floor(t * 10) % 2 === 0; }
    else frame = [0, 1, 2, 1][Math.floor((t + d.phase) * (d.mode === 'escape' ? 16 : 10)) % 4];
    const s = sprite(frame, pal, pk), x = Math.round(d.x), y = Math.round(d.y);
    L.save(); L.translate(x, y);
    if (d.vx < 0 && d.mode !== 'fall') L.scale(-1, 1);
    if (flipY) L.scale(1, -1);
    L.drawImage(s, -8, -6);
    L.restore();
    if (d.gold && d.mode === 'fly' && Math.floor(t * 8) % 2) { L.fillStyle = '#fff6c0'; L.fillRect(x + ((t * 37) % 14) - 7, y - 8, 1, 1); L.fillRect(x - 6, y + ((t * 23) % 10) - 4, 1, 1); }
  }

  // ------------------------------------------------------------------ the scene (drawn once into a buffer)
  let bg = null, reedsFg = null;
  function buildScene() {
    bg = document.createElement('canvas'); bg.width = LW; bg.height = LH;
    const x = bg.getContext('2d'), r = rng(7);
    const bands = ['#1c1236', '#2b1b4a', '#47235c', '#6a2c70', '#9a3a72', '#c44d6a', '#e2685c', '#f08a4b', '#f7ad5a'];
    const bandH = 112 / bands.length;
    for (let i = 0; i < bands.length; i++) {
      const y0 = Math.round(i * bandH), y1 = Math.round((i + 1) * bandH);
      x.fillStyle = bands[i]; x.fillRect(0, y0, LW, y1 - y0);
      if (i + 1 < bands.length) {   // checkerboard dither into the next band
        x.fillStyle = bands[i + 1];
        for (let yy = y1 - 3; yy < y1; yy++) for (let xx = (yy + (yy === y1 - 3 ? 1 : 0)) % 2; xx < LW; xx += yy === y1 - 1 ? 1 + (xx % 3 === 0 ? 1 : 0) : 2) x.fillRect(xx, yy, 1, 1);
      }
    }
    // stars in the top bands
    x.fillStyle = '#e8dcff';
    for (let i = 0; i < 40; i++) x.fillRect(Math.floor(r() * LW), Math.floor(r() * 34), 1, 1);
    // setting sun with stripes cut through it
    const sx = 228, sy = 104, sr = 22;
    for (let yy = -sr; yy <= 0; yy++) {
      const w = Math.floor(Math.sqrt(sr * sr - yy * yy));
      if (yy > -12 && (yy + 40) % 4 === 0) continue;
      x.fillStyle = yy < -14 ? '#ffe9a0' : yy < -7 ? '#ffd27a' : '#ffb35c';
      x.fillRect(sx - w, sy + yy, w * 2, 1);
    }
    // two rows of hills, then a pine line
    function ridge(y, amp, col, seed, step) {
      const rr = rng(seed); x.fillStyle = col; let h = y;
      for (let xx = 0; xx < LW; xx += step) { h += (rr() - 0.5) * amp; h = Math.max(y - 14, Math.min(y + 6, h)); x.fillRect(xx, Math.round(h), step, LH); }
    }
    ridge(96, 5, '#5a2f63', 3, 2);
    ridge(104, 4, '#3d2352', 11, 2);
    x.fillStyle = '#26173a';
    const pr = rng(21);
    for (let xx = -4; xx < LW + 4; xx += 3 + Math.floor(pr() * 4)) {
      const h = 6 + Math.floor(pr() * 9), base = 114;
      for (let k = 0; k < h; k++) { const w = Math.max(0, Math.floor((k / h) * 3.2)); x.fillRect(xx - w, base - h + k, w * 2 + 1, 1); }
    }
    x.fillRect(0, 113, LW, 4);
    // the lake, with a sun path on it
    const water = ['#3a2d63', '#33285a', '#2b2350', '#241d45', '#1e183b'];
    for (let yy = 117; yy < LH; yy++) { x.fillStyle = water[Math.min(water.length - 1, Math.floor((yy - 117) / 7))]; x.fillRect(0, yy, LW, 1); }
    for (let yy = 118; yy < 150; yy += 2) {
      const w = Math.max(2, 26 - (yy - 118) * 0.5 + (r() - 0.5) * 6);
      x.fillStyle = yy < 130 ? '#ffb35c' : '#e2685c'; x.fillRect(Math.round(sx - w / 2 + (r() - 0.5) * 6), yy, Math.round(w), 1);
    }
    // a little wooden pier on the left
    x.fillStyle = '#3b2416'; x.fillRect(14, 134, 58, 3); x.fillStyle = '#5c3a22'; x.fillRect(14, 133, 58, 1);
    x.fillStyle = '#2a170d'; for (let p = 16; p < 72; p += 12) x.fillRect(p, 137, 2, 12);
    // foreground: grassy bank and reeds with cattails (drawn over the ducks as they rise)
    reedsFg = document.createElement('canvas'); reedsFg.width = LW; reedsFg.height = LH;
    const f = reedsFg.getContext('2d'), fr = rng(42);
    f.fillStyle = '#1b2a1c'; f.fillRect(0, 160, LW, 20);
    for (let xx = 0; xx < LW; xx++) { const h = Math.floor(fr() * 3); f.fillRect(xx, 158 - h, 1, 3 + h); }
    for (let i = 0; i < 90; i++) {
      const xx = Math.floor(fr() * LW), h = 14 + Math.floor(fr() * 26), lean = (fr() - 0.5) * 0.5;
      f.fillStyle = fr() < 0.5 ? '#2f4a24' : '#3e5e2c';
      for (let k = 0; k < h; k++) f.fillRect(Math.round(xx + lean * k), 160 - k, 1, 1);
      if (fr() < 0.35) { f.fillStyle = '#6b3f1f'; f.fillRect(Math.round(xx + lean * h) - 1, 160 - h - 4, 3, 6); f.fillStyle = '#8a5530'; f.fillRect(Math.round(xx + lean * h), 160 - h - 4, 1, 2); }
    }
    f.fillStyle = '#121d13'; f.fillRect(0, 168, LW, 12);
  }
  function scene(t) {
    L.drawImage(bg, 0, 0);
    // twinkle a few stars and shimmer the lake
    const r = rng(Math.floor(t * 3) + 1);
    L.fillStyle = '#ffffff'; for (let i = 0; i < 5; i++) L.fillRect(Math.floor(r() * LW), Math.floor(r() * 30), 1, 1);
    L.fillStyle = '#f7ad5a';
    for (let i = 0; i < 14; i++) { const y = 120 + ((i * 13) % 40), x = (i * 53 + Math.floor(t * (6 + i % 3) * 4)) % (LW + 20) - 10; L.globalAlpha = 0.5; L.fillRect(x, y, 3 + (i % 3), 1); }
    L.globalAlpha = 1;
  }

  // ------------------------------------------------------------------ ducks on screen
  function spawnLocal(d) {
    const r = rng(d.seed);
    const k = {
      id: d.id, slot: d.slot, gold: d.gold, plume: Math.floor(r() * 3), phase: r(), r,
      x: 40 + r() * 240, y: 150, vx: 0, vy: 0, speed: d.speed, turn: 0, mode: 'fly', modeAt: 0, live: true,
    };
    newHeading(k, true);
    return k;
  }
  function newHeading(k, first) {
    const r = k.r;
    if (first) {   // climb out of the reeds toward the middle of the screen
      const ang = (0.28 + r() * 0.16) * Math.PI, dir = k.x < LW / 2 ? 1 : -1;
      k.vx = Math.cos(ang) * k.speed * dir; k.vy = -Math.sin(ang) * k.speed;
    } else {       // a new zig-zag: mostly sideways and up, sometimes dipping back down
      const ang = (0.1 + r() * 0.8) * Math.PI;
      k.vx = Math.cos(ang) * k.speed; k.vy = -Math.sin(ang) * k.speed * (k.y < 70 && r() < 0.55 ? -1 : 1);
    }
    k.turn = 0.6 + r() * 1.0;
  }
  function step(k, dt, t) {
    if (k.mode === 'fly') {
      k.turn -= dt; if (k.turn <= 0) newHeading(k, false);
      k.x += k.vx * dt; k.y += k.vy * dt;
      if (k.x < 10) { k.x = 10; k.vx = Math.abs(k.vx); }
      if (k.x > LW - 10) { k.x = LW - 10; k.vx = -Math.abs(k.vx); }
      if (k.y < 22) { k.y = 22; k.vy = Math.abs(k.vy); }
      if (k.y > 128 && k.vy > 0) { k.vy = -Math.abs(k.vy); }
    } else if (k.mode === 'escape') {
      k.x += k.vx * dt * 0.4; k.y -= k.speed * 1.8 * dt;
      if (k.y < -20) return false;
    } else if (k.mode === 'hit') {
      if (t - k.modeAt > 0.4) { k.mode = 'fall'; k.modeAt = t; k.vy = 20; }
    } else if (k.mode === 'fall') {
      k.vy += 260 * dt; k.y += k.vy * dt;
      if (k.y >= WATER) { splash(k.x); SFX.splash(); return false; }
    }
    return true;
  }
  function splash(x) {
    for (let i = 0; i < 10; i++) splashes.push({ x, y: WATER, vx: (Math.random() - 0.5) * 50, vy: -40 - Math.random() * 50, t: now() });
  }
  function syncDucks(v) {
    const live = new Set();
    for (const d of (v.ducks && v.ducks.ducks) || []) {
      live.add(d.id);
      if (!ducks.has(d.id)) {
        const k = spawnLocal(d);
        for (let a = 0; a < Math.min(d.age, 3); a += 1 / 30) step(k, 1 / 30, now());   // catch up if we joined late
        ducks.set(d.id, k);
      }
    }
    for (const k of ducks.values()) if (k.live && !live.has(k.id) && k.mode === 'fly') { k.live = false; k.mode = 'escape'; }
  }

  // ------------------------------------------------------------------ screens
  function hud(t) {
    const dv = view.ducks;
    L.fillStyle = 'rgba(16,8,28,.55)'; L.fillRect(0, 0, LW, 13);
    ptext(`ROUND ${dv.round}/${dv.rounds}`, 4, 2, '#ffd27a', 'left', 8);
    ptext(LEVEL[dv.level], LW - 4, 2, '#9fe8ff', 'right', 8);
    // scores in the middle of the top bar
    const ro = dv.roster.slice().sort((a, b) => b.score - a.score).slice(0, 6);
    let parts = ro.map(r => ({ s: `${r.name.slice(0, 7).toUpperCase()} ${r.score}`, c: r.color }));
    let x = LW / 2 - parts.reduce((w, p) => w + glyphs(p.s, '#fff', 8).width + 8, 0) / 2;
    for (const p of parts) { L.fillStyle = p.c; L.fillRect(Math.round(x), 5, 3, 3); x += 5; x += ptext(p.s, x, 2, '#ffffff', 'left', 8) + 3; }
    // round tally along the bottom: one little duck per duck of the round
    const n = dv.per_round, w = 9, x0 = Math.round(LW / 2 - (n * w) / 2);
    L.fillStyle = 'rgba(10,6,16,.7)'; L.fillRect(x0 - 4, 169, n * w + 8, 10);
    for (let i = 0; i < n; i++) {
      const s = tally[i];
      L.fillStyle = !s ? '#4a4258' : s === 'away' ? '#a03040' : s;
      const xx = x0 + i * w;
      L.fillRect(xx + 1, 173, 5, 3); L.fillRect(xx + 4, 171, 3, 3); L.fillRect(xx + 7, 172, 1, 1);
      if (s === 'away') { L.fillStyle = '#ffd0d0'; L.fillRect(xx + 2, 172, 1, 1); L.fillRect(xx + 4, 174, 1, 1); }
    }
  }
  function lobby(t) {
    const v = view, dv = v.ducks;
    // title with a chunky shadow
    const ty = 18;
    ptext('PIXEL', 86, ty, '#ffd27a', 'center', 22, '#3a1430');
    ptext('DUCKS', 86, ty + 22, '#ffffff', 'center', 22, '#3a1430');
    ptext(`${LEVEL[dv.level]} · ${dv.rounds} ROUNDS · ${dv.per_round} DUCKS EACH`, 86, ty + 48, '#9fe8ff', 'center', 8);
    const lines = ['1 SCAN THE CODE TO JOIN', '2 POINT YOUR PHONE AT THE TV', '3 TAP TO SHOOT A DUCK', '  MOST DUCKS WINS!'];
    lines.forEach((s, i) => ptext(s, 14, 78 + i * 10, '#ffffff', 'left', 8));
    ptext('PHONE SAYS "NOT PRIVATE"?', 14, 122, '#ffb35c', 'left', 7);
    ptext('TAP ADVANCED > PROCEED', 14, 130, '#ffb35c', 'left', 7);
    // QR card on the right (the code itself is drawn sharp on the big canvas)
    L.fillStyle = '#140a20'; L.fillRect(206, 18, 104, 118); L.fillStyle = '#ffffff'; L.fillRect(210, 22, 96, 96);
    ptext((v.join_url || '').replace(/^https?:\/\//, ''), 258, 122, '#ffffff', 'center', 6);
    // who's in
    const ro = dv.roster;
    ptext(ro.length ? `PLAYERS (${ro.length})` : 'WAITING FOR PLAYERS…', 14, 141, '#ffd27a', 'left', 8);
    let x = 14;
    for (const r of ro.slice(0, 8)) { L.fillStyle = r.color; L.fillRect(x, 155, 4, 4); x += 6; x += ptext(r.name.slice(0, 8).toUpperCase(), x, 152, '#ffffff', 'left', 8) + 6; if (x > 300) break; }
  }
  function countdown(t) {
    const dv = view.ducks, left = Math.max(0, dv.left - (t - gotAt)), n = Math.ceil(left);
    if (n !== lastBeep && n > 0 && n <= 3) { lastBeep = n; SFX.count(false); }
    ptext(`ROUND ${dv.round}`, LW / 2, 44, '#ffd27a', 'center', 16, '#3a1430');
    ptext(n > 0 && n <= 3 ? String(n) : n > 3 ? 'GET READY' : 'GO!', LW / 2, 70, '#ffffff', 'center', n > 3 ? 14 : 30, '#3a1430');
    ptext('AIM AT THE TV', LW / 2, 110, '#9fe8ff', 'center', 8);
  }
  function roundBreak(t) {
    const dv = view.ducks, left = Math.max(0, dv.left - (t - gotAt));
    L.fillStyle = 'rgba(16,8,28,.72)'; L.fillRect(60, 36, 200, 92);
    ptext(`ROUND ${dv.round} CLEAR!`, LW / 2, 42, '#ffd27a', 'center', 14, '#3a1430');
    ptext(`${dv.round_hits} OF ${dv.per_round} DUCKS DOWN`, LW / 2, 64, '#ffffff', 'center', 8);
    const best = Object.entries(dv.round_tally || {}).sort((a, b) => b[1] - a[1])[0];
    if (best) { const r = dv.roster.find(x => x.id === best[0]); if (r) ptext(`BEST SHOT: ${r.name.toUpperCase()} +${best[1]}`, LW / 2, 78, r.color, 'center', 8); }
    ptext(`ROUND ${dv.round + 1} IN ${Math.ceil(left)}`, LW / 2, 104, '#9fe8ff', 'center', 8);
  }
  function over(t) {
    const dv = view.ducks, ranked = dv.roster.slice().sort((a, b) => b.score - a.score);
    L.fillStyle = 'rgba(16,8,28,.78)'; L.fillRect(40, 16, 240, 148);
    const top = ranked[0];
    ptext(top ? `${top.name.toUpperCase()} WINS!` : 'GAME OVER', LW / 2, 22, '#ffd27a', 'center', 16, '#3a1430');
    ptext('NAME', 58, 46, '#9fe8ff', 'left', 8); ptext('DUCKS', 178, 46, '#9fe8ff', 'right', 8); ptext('PTS', 222, 46, '#9fe8ff', 'right', 8); ptext('AIM', 262, 46, '#9fe8ff', 'right', 8);
    ranked.slice(0, 8).forEach((r, i) => {
      const y = 58 + i * 12;
      if (i === 0 && Math.floor(t * 3) % 2) { L.fillStyle = '#ffd23a'; L.fillRect(48, y + 1, 6, 6); }
      L.fillStyle = r.color; L.fillRect(58, y + 2, 4, 4);
      ptext(r.name.slice(0, 10).toUpperCase(), 66, y, '#ffffff', 'left', 8);
      ptext(String(r.hits || 0), 178, y, '#ffffff', 'right', 8);
      ptext(String(r.score), 222, y, '#ffd27a', 'right', 8);
      ptext(r.acc == null ? '-' : r.acc + '%', 262, y, '#ffffff', 'right', 8);
    });
  }

  function frame() {
    raf = requestAnimationFrame(frame);
    const t = now(), dt = Math.min(0.05, t - (frame.last || t)); frame.last = t;
    if (!view || !view.ducks) return;
    const dv = view.ducks, stage = view.phase === 'over' ? 'over' : view.phase === 'lobby' ? 'lobby' : dv.stage;
    if (stage !== lastStage) {
      if (stage === 'countdown' || (stage === 'play' && lastStage === 'break')) tally = [];
      if (stage === 'break') SFX.clear();
      if (stage === 'over' && lastStage) SFX.win();
      if (stage === 'lobby') { ducks.clear(); tally = []; }
      lastStage = stage; lastBeep = -1;
    }
    // move everything
    for (const [id, k] of ducks) if (!step(k, dt, t)) ducks.delete(id);
    // decorative ducks in the lobby and on the podium
    if (stage === 'lobby' || stage === 'over') {
      if (deco.length < 2 && Math.random() < 0.01) { const k = spawnLocal({ id: 'd' + t, slot: -1, seed: Math.floor(Math.random() * 1e9), speed: 40, gold: false }); deco.push(k); }
      deco = deco.filter(k => { if (t - (k.born || (k.born = t)) > 7 && k.mode === 'fly') k.mode = 'escape'; return step(k, dt, t); });
    } else deco = [];

    if (t < flashUntil && stage === 'play') {
      // light-gun flash: everything black, a solid colour box on each live duck
      L.fillStyle = '#000'; L.fillRect(0, 0, LW, LH);
      for (const k of ducks.values()) if (k.live && k.mode === 'fly' && k.slot >= 0) { L.fillStyle = SLOT[k.slot]; L.fillRect(Math.round(k.x - 17), Math.round(k.y - 14), 34, 28); }
    } else {
      scene(t);
      for (const k of deco) drawDuck(k, t);
      for (const k of ducks.values()) drawDuck(k, t);
      L.drawImage(reedsFg, 0, 0);
      // splashes, feathers, floating score words
      splashes = splashes.filter(s => t - s.t < 0.7);
      L.fillStyle = '#cfe8ff';
      for (const s of splashes) { const a = t - s.t; L.fillRect(Math.round(s.x + s.vx * a), Math.round(s.y + s.vy * a + 140 * a * a), 1, 1); }
      feathers = feathers.filter(f => t - f.t < 1.4);
      for (const f of feathers) { const a = t - f.t; L.fillStyle = f.c; L.fillRect(Math.round(f.x + f.vx * a + Math.sin(a * 6 + f.p) * 3), Math.round(f.y + f.vy * a + 20 * a * a), 2, 1); }
      pops = pops.filter(p => t - p.t < 1.3);
      for (const p of pops) { const a = t - p.t; if (a < 1.1 || Math.floor(t * 12) % 2) ptext(p.s, p.x, p.y - a * 14, p.c, 'center', 8); }
      if (stage === 'lobby') lobby(t);
      else if (stage === 'countdown') countdown(t);
      else if (stage === 'play' || stage === 'break') { hud(t); if (stage === 'break') roundBreak(t); }
      else if (stage === 'over') over(t);
      // scanlines for that old-TV feel
      L.fillStyle = 'rgba(0,0,0,.12)'; for (let y = 1; y < LH; y += 2) L.fillRect(0, y, LW, 1);
    }
    // blow it up with hard pixels
    g.imageSmoothingEnabled = false;
    g.fillStyle = '#000'; g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(lo, ox, oy, LW * scale, LH * scale);
    if (stage === 'lobby' && qr && qr.complete && qr.naturalWidth) { g.imageSmoothingEnabled = true; g.drawImage(qr, ox + 212 * scale, oy + 24 * scale, 92 * scale, 92 * scale); }
  }
  function size() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(innerWidth * dpr); canvas.height = Math.round(innerHeight * dpr);
    scale = Math.min(canvas.width / LW, canvas.height / LH);
    ox = Math.round((canvas.width - LW * scale) / 2); oy = Math.round((canvas.height - LH * scale) / 2);
  }

  window.DucksTV = {
    start(c) {
      canvas = c; g = canvas.getContext('2d');
      lo = document.createElement('canvas'); lo.width = LW; lo.height = LH; L = lo.getContext('2d');
      if (!bg) buildScene();
      size(); addEventListener('resize', size);
      ducks.clear(); pops = []; splashes = []; tally = []; lastStage = '';
      raf = requestAnimationFrame(frame);
    },
    view(v) {
      view = v; gotAt = now();
      if (v.join_url && v.join_url !== qrUrl) { qrUrl = v.join_url; qr = new Image(); qr.src = '/api/game/qr.svg?' + Date.now(); }
      if (v.ducks) syncDucks(v);
    },
    event(ev) {
      const t = now();
      if (ev.type === 'duck_flash') { flashUntil = t + FLASH; SFX.shot(); }
      else if (ev.type === 'duck_hit') {
        const k = ducks.get(ev.duck);
        tally.push(ev.color);
        if (k) {
          k.live = false; k.mode = 'hit'; k.modeAt = t;
          pops.push({ s: `${ev.name.slice(0, 8).toUpperCase()} +${ev.pts}`, x: k.x, y: k.y - 16, c: ev.color, t });
          for (let i = 0; i < 8; i++) feathers.push({ x: k.x, y: k.y, vx: (Math.random() - 0.5) * 40, vy: -10 - Math.random() * 20, t, p: Math.random() * 6, c: i % 2 ? '#ffffff' : (k.gold ? '#ffd23a' : PLUMES[k.plume].b) });
        }
        SFX.hit(); if (ev.gold) SFX.gold();
      } else if (ev.type === 'duck_fx') {
        if (ev.kind === 'spawn') SFX.quack();
        else if (ev.kind === 'escape') {
          tally.push('away');
          const k = ducks.get(ev.duck);
          if (k && k.mode === 'fly') { k.live = false; k.mode = 'escape'; pops.push({ s: 'FLEW AWAY', x: k.x, y: Math.max(20, k.y - 14), c: '#ffb3b3', t }); }
          SFX.escape();
        } else if (ev.kind === 'round') { tally = []; SFX.count(true); SFX.round(); }
      }
    },
    stop() { cancelAnimationFrame(raf); raf = 0; view = null; removeEventListener('resize', size); ducks.clear(); },
  };
})();
