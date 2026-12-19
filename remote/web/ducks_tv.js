// Pixel Ducks, TV side: a retro dusk lake drawn at 320x180 and blown up with hard pixels.
// Ducks fly in from every side (the reeds, the left and right edges, the top), zig-zag about and fly away if nobody gets them. Each flying duck wears a
// glowing ring in its own colour (green, cyan or blue, colours the lake scene never uses): a phone's camera reads
// which ring is under its crosshair when it fires. All art and sounds are drawn and synthesised in code here;
// text uses Press Start 2P (SIL Open Font License, web/fonts/).
(function () {
  'use strict';
  const LW = 320, LH = 180, WATER = 146, DS = 2;   // DS: ducks drawn at double pixel size
  const SLOT = ['#19ff4b', '#00e1ff', '#2b5bff'];          // ring colours, must match the phone's (tag_play.js)
  const RIM = ['#b8ffc8', '#c4f7ff', '#b9c9ff'];
  const FONT = '"Press Start 2P", "Courier New", monospace';
  const LEVEL = ['EASY', 'NORMAL', 'HARD'];
  let canvas, g, lo, L, raf = 0, view = null, gotAt = 0, qr = null, qrUrl = '';
  let ducks = new Map(), pops = [], splashes = [], feathers = [], texts = [], lastStage = '', lastBeep = -1, tally = [], deco = [];
  let scale = 1, ox = 0, oy = 0, fontAsked = false;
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

  // ------------------------------------------------------------------ text: laid out in scene pixels, drawn sharp on the big canvas
  function tw(str, size) { g.font = `${size * scale}px ${FONT}`; return g.measureText(str).width / scale; }
  function ptext(str, x, y, col, align, size, shadow) {
    str = String(str); size = size || 6;
    const w = tw(str, size), px = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
    texts.push({ str, x: px, y, col, size, shadow: shadow === false ? null : (shadow || '#140a20') });
    return w;
  }
  function flushText() {
    g.textBaseline = 'top'; g.textAlign = 'left';
    for (const t of texts) {
      g.font = `${t.size * scale}px ${FONT}`;
      const X = ox + t.x * scale, Y = oy + t.y * scale, d = Math.max(2, Math.round(t.size * scale * 0.09));
      if (t.shadow) { g.fillStyle = t.shadow; g.fillText(t.str, X + d, Y + d); }
      g.fillStyle = t.col; g.fillText(t.str, X, Y);
    }
    texts = [];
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
    if (d.live && d.mode === 'fly' && d.slot >= 0) ring(x, y, d.slot, t);
    L.save(); L.translate(x, y);
    if (d.vx < 0 && d.mode !== 'fall') L.scale(-1, 1);
    if (flipY) L.scale(1, -1);
    L.drawImage(s, -8 * DS, -6 * DS, 16 * DS, 12 * DS);
    L.restore();
    if (d.gold && d.mode === 'fly' && Math.floor(t * 8) % 2) { L.fillStyle = '#fff6c0'; L.fillRect(x + ((t * 37) % 26) - 13, y - 14, 1, 1); L.fillRect(x - 12, y + ((t * 23) % 18) - 8, 1, 1); }
  }

  // the target ring: a glowing disc in the duck's colour, solid enough for a phone camera to read
  function ring(x, y, slot, t) {
    const R = 19;
    L.globalAlpha = 0.82; L.fillStyle = SLOT[slot];
    for (let j = -R; j <= R; j++) { const w = Math.floor(Math.sqrt(R * R - j * j)); L.fillRect(x - w, y + j, w * 2 + 1, 1); }
    L.globalAlpha = 1; L.fillStyle = RIM[slot];
    for (let a = 0; a < 64; a++) { const an = a / 64 * Math.PI * 2 + t * 0.8; L.fillRect(Math.round(x + Math.cos(an) * R), Math.round(y + Math.sin(an) * R), 1, 1); }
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
      x: 0, y: 0, vx: 0, vy: 0, speed: d.speed, turn: 0, mode: 'fly', modeAt: 0, live: true, entering: true,
    };
    // come in from anywhere: the reeds, either side, or down from the top
    const e = r(), sp = d.speed;
    if (e < 0.3) { k.x = 40 + r() * 240; k.y = 160; }
    else if (e < 0.55) { k.x = -20; k.y = 30 + r() * 100; }
    else if (e < 0.8) { k.x = LW + 20; k.y = 30 + r() * 100; }
    else { k.x = 40 + r() * 240; k.y = -16; }
    // head toward a random point in the middle of the sky
    const tx = 70 + r() * 180, ty = 45 + r() * 70, dx = tx - k.x, dy = ty - k.y, l = Math.hypot(dx, dy) || 1;
    k.vx = dx / l * sp; k.vy = dy / l * sp; k.turn = 0.8 + r() * 0.8;
    k.out = r() < 0.5 ? 'up' : r() < 0.5 ? 'left' : 'right';   // which way it leaves if nobody hits it
    return k;
  }
  function newHeading(k) {   // a new zig-zag in any direction, leaning back toward the middle when near an edge
    const r = k.r;
    let ang = r() * Math.PI * 2;
    const cx = LW / 2 - k.x, cy = 85 - k.y;
    if (Math.hypot(cx, cy) > 70 && r() < 0.6) ang = Math.atan2(cy, cx) + (r() - 0.5) * 1.2;
    k.vx = Math.cos(ang) * k.speed; k.vy = Math.sin(ang) * k.speed * 0.8;
    k.turn = 0.6 + r() * 1.0;
  }
  function step(k, dt, t) {
    if (k.mode === 'fly') {
      k.x += k.vx * dt; k.y += k.vy * dt;
      if (k.entering) {   // fly straight in until well inside the screen
        if (k.x > 30 && k.x < LW - 30 && k.y > 34 && k.y < 132) k.entering = false;
        return true;
      }
      k.turn -= dt; if (k.turn <= 0) newHeading(k);
      if (k.x < 22) { k.x = 22; k.vx = Math.abs(k.vx); }
      if (k.x > LW - 22) { k.x = LW - 22; k.vx = -Math.abs(k.vx); }
      if (k.y < 30) { k.y = 30; k.vy = Math.abs(k.vy); }
      if (k.y > 138) { k.y = 138; k.vy = -Math.abs(k.vy); }
    } else if (k.mode === 'escape') {
      const f = k.speed * 1.9 * dt;
      if (k.out === 'left') { k.x -= f; k.vx = -1; k.y -= f * 0.3; }
      else if (k.out === 'right') { k.x += f; k.vx = 1; k.y -= f * 0.3; }
      else { k.x += k.vx * dt * 0.4; k.y -= f; }
      if (k.y < -30 || k.x < -30 || k.x > LW + 30) return false;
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
    L.fillStyle = 'rgba(16,8,28,.6)'; L.fillRect(0, 0, LW, 15);
    ptext(`ROUND ${dv.round}/${dv.rounds}`, 5, 4, '#ffd27a', 'left', 6);
    ptext(LEVEL[dv.level], LW - 5, 4, '#9fe8ff', 'right', 6);
    // scores in the middle of the top bar
    const ro = dv.roster.slice().sort((a, b) => b.score - a.score).slice(0, 4);
    const parts = ro.map(r => ({ s: `${r.name.slice(0, 6).toUpperCase()} ${r.score}`, c: r.color }));
    let x = LW / 2 - parts.reduce((w, p) => w + tw(p.s, 6) + 12, 0) / 2;
    for (const p of parts) { L.fillStyle = p.c; L.fillRect(Math.round(x), 5, 4, 4); x += 6; x += ptext(p.s, x, 4, '#ffffff', 'left', 6) + 6; }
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
  function panel(x, y, w, h) { L.fillStyle = 'rgba(16,8,28,.78)'; L.fillRect(x, y, w, h); L.fillStyle = '#ffd27a'; L.fillRect(x, y, w, 1); L.fillRect(x, y + h - 1, w, 1); }
  function lobby(t) {
    const v = view, dv = v.ducks;
    panel(8, 10, 190, 150);
    ptext('PIXEL', 103, 18, '#ffd27a', 'center', 18, '#3a1430');
    ptext('DUCKS', 103, 40, '#ffffff', 'center', 18, '#3a1430');
    ptext(`${LEVEL[dv.level]} - ${dv.rounds} ROUNDS - ${dv.per_round} DUCKS`, 103, 64, '#9fe8ff', 'center', 5);
    ['1 SCAN THE CODE TO JOIN', '2 POINT PHONE AT THE TV', '3 TAP TO SHOOT A DUCK', '  MOST DUCKS WINS!'].forEach((s, i) => ptext(s, 16, 78 + i * 10, '#ffffff', 'left', 6));
    ptext('PHONE SAYS "NOT PRIVATE"?', 16, 120, '#ffb35c', 'left', 5);
    ptext('TAP ADVANCED, THEN PROCEED', 16, 128, '#ffb35c', 'left', 5);
    // who's in
    const ro = dv.roster;
    ptext(ro.length ? `PLAYERS (${ro.length})` : 'WAITING FOR PLAYERS', 16, 139, '#ffd27a', 'left', 5);
    let x = 16;
    for (const r of ro.slice(0, 6)) { const nm = r.name.slice(0, 7).toUpperCase(), w = tw(nm, 5) + 10; if (x + w > 194) break; L.fillStyle = r.color; L.fillRect(x, 149, 4, 4); ptext(nm, x + 6, 148, '#ffffff', 'left', 5); x += w + 4; }
    // QR card on the right (the code itself is drawn sharp on the big canvas)
    L.fillStyle = '#140a20'; L.fillRect(206, 10, 106, 122); L.fillStyle = '#ffffff'; L.fillRect(210, 14, 98, 98);
    ptext((v.join_url || '').replace(/^https?:\/\//, ''), 259, 119, '#ffffff', 'center', 4);
  }
  function countdown(t) {
    const dv = view.ducks, left = Math.max(0, dv.left - (t - gotAt)), n = Math.ceil(left);
    if (n !== lastBeep && n > 0 && n <= 3) { lastBeep = n; SFX.count(false); }
    ptext(`ROUND ${dv.round}`, LW / 2, 40, '#ffd27a', 'center', 14, '#3a1430');
    ptext(n > 0 && n <= 3 ? String(n) : n > 3 ? 'GET READY' : 'GO!', LW / 2, 66, '#ffffff', 'center', n > 3 ? 12 : 28, '#3a1430');
    ptext('AIM AT THE COLOURED RINGS', LW / 2, 108, '#9fe8ff', 'center', 6);
  }
  function roundBreak(t) {
    const dv = view.ducks, left = Math.max(0, dv.left - (t - gotAt));
    panel(50, 36, 220, 92);
    ptext(`ROUND ${dv.round} CLEAR!`, LW / 2, 44, '#ffd27a', 'center', 10, '#3a1430');
    ptext(`${dv.round_hits} OF ${dv.per_round} DUCKS DOWN`, LW / 2, 66, '#ffffff', 'center', 6);
    const best = Object.entries(dv.round_tally || {}).sort((a, b) => b[1] - a[1])[0];
    if (best) { const r = dv.roster.find(x => x.id === best[0]); if (r) ptext(`BEST SHOT: ${r.name.slice(0, 8).toUpperCase()} +${best[1]}`, LW / 2, 82, r.color, 'center', 6); }
    ptext(`ROUND ${dv.round + 1} IN ${Math.ceil(left)}`, LW / 2, 106, '#9fe8ff', 'center', 6);
  }
  function over(t) {
    const dv = view.ducks, ranked = dv.roster.slice().sort((a, b) => b.score - a.score);
    panel(36, 14, 248, 152);
    const top = ranked[0];
    ptext(top ? `${top.name.slice(0, 9).toUpperCase()} WINS!` : 'GAME OVER', LW / 2, 24, '#ffd27a', 'center', 12, '#3a1430');
    ptext('NAME', 58, 50, '#9fe8ff', 'left', 6); ptext('DUCKS', 192, 50, '#9fe8ff', 'right', 6); ptext('PTS', 228, 50, '#9fe8ff', 'right', 6); ptext('AIM', 266, 50, '#9fe8ff', 'right', 6);
    ranked.slice(0, 8).forEach((r, i) => {
      const y = 64 + i * 12;
      if (i === 0 && Math.floor(t * 3) % 2) { L.fillStyle = '#ffd23a'; L.fillRect(46, y + 1, 5, 5); }
      L.fillStyle = r.color; L.fillRect(56, y + 1, 4, 4);
      ptext(r.name.slice(0, 9).toUpperCase(), 64, y, '#ffffff', 'left', 6);
      ptext(String(r.hits || 0), 192, y, '#ffffff', 'right', 6);
      ptext(String(r.score), 228, y, '#ffd27a', 'right', 6);
      ptext(r.acc == null ? '-' : r.acc + '%', 266, y, '#ffffff', 'right', 6);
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
    // keep rings from overlapping, so a shot at one duck can't read another duck's colour
    const fl = [...ducks.values()].filter(k => k.live && k.mode === 'fly');
    for (let i = 0; i < fl.length; i++) for (let j = i + 1; j < fl.length; j++) {
      const a = fl[i], b = fl[j], dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1;
      if (d < 44) {
        const push = (44 - d) / 2, ux = dx / d, uy = dy / d;
        a.x -= ux * push; a.y -= uy * push; b.x += ux * push; b.y += uy * push;
        const da = a.vx * ux + a.vy * uy, db = b.vx * ux + b.vy * uy;   // bounce off each other if heading together
        if (da > 0) { a.vx -= 2 * ux * da; a.vy -= 2 * uy * da; }
        if (db < 0) { b.vx -= 2 * ux * db; b.vy -= 2 * uy * db; }
      }
    }
    // decorative ducks in the lobby and on the podium
    if (stage === 'lobby' || stage === 'over') {
      if (deco.length < 2 && Math.random() < 0.01) { const k = spawnLocal({ id: 'd' + t, slot: Math.floor(Math.random() * 3), seed: Math.floor(Math.random() * 1e9), speed: 40, gold: false }); deco.push(k); }
      deco = deco.filter(k => { if (t - (k.born || (k.born = t)) > 7 && k.mode === 'fly') k.mode = 'escape'; return step(k, dt, t); });
    } else deco = [];

    texts = [];
    {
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
      for (const p of pops) { const a = t - p.t; if (a < 1.1 || Math.floor(t * 12) % 2) ptext(p.s, p.x, p.y - a * 14, p.c, 'center', 6); }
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
    if (stage === 'lobby' && qr && qr.complete && qr.naturalWidth) { g.imageSmoothingEnabled = true; g.drawImage(qr, ox + 213 * scale, oy + 17 * scale, 92 * scale, 92 * scale); }
    flushText();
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
      if (!fontAsked) { fontAsked = true; try { new FontFace('Press Start 2P', 'url(/fonts/press-start-2p.woff2)').load().then(f => document.fonts.add(f), () => {}); } catch (e) {} }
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
      if (ev.type === 'duck_shot') SFX.shot();
      else if (ev.type === 'duck_hit') {
        const k = ducks.get(ev.duck);
        tally.push(ev.color);
        if (k) {
          k.live = false; k.mode = 'hit'; k.modeAt = t;
          pops.push({ s: `${ev.name.slice(0, 8).toUpperCase()} +${ev.pts}`, x: k.x, y: Math.max(20, k.y - 30), c: ev.color, t });
          for (let i = 0; i < 8; i++) feathers.push({ x: k.x, y: k.y, vx: (Math.random() - 0.5) * 40, vy: -10 - Math.random() * 20, t, p: Math.random() * 6, c: i % 2 ? '#ffffff' : (k.gold ? '#ffd23a' : PLUMES[k.plume].b) });
        }
        SFX.hit(); if (ev.gold) SFX.gold();
      } else if (ev.type === 'duck_fx') {
        if (ev.kind === 'spawn') SFX.quack();
        else if (ev.kind === 'escape') {
          tally.push('away');
          const k = ducks.get(ev.duck);
          if (k && k.mode === 'fly') { k.live = false; k.mode = 'escape'; pops.push({ s: 'FLEW AWAY', x: k.x, y: Math.max(20, k.y - 28), c: '#ffb3b3', t }); }
          SFX.escape();
        } else if (ev.kind === 'round') { tally = []; SFX.count(true); SFX.round(); }
      }
    },
    stop() { cancelAnimationFrame(raf); raf = 0; view = null; removeEventListener('resize', size); ducks.clear(); },
  };
})();
