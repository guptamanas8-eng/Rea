// Toot Boat: an original co-op physics game for the TV. Up to four puffball critters sit around the
// rim of a round inflatable raft and push it upriver by tooting: together to go straight, alone to turn.
// Toots within a moment of each other get a sync bonus; a full one-second charge fires a MEGA TOOT.
// Everything is drawn and synthesised in code. Phones send toots through the server.
(function () {
  'use strict';
  const W = 960, H = 540, STEP = 1 / 60;
  const RAFT_R = 52, MASS = 1, INERTIA = MASS * RAFT_R * RAFT_R * 0.5;
  const TOOT = 230, FLOW = 22, GAS_REGEN = 0.28, MEGA_GAS = 0.55, GATE_Y = -230;

  let canvas, ctx, rng, hooks, raf = 0, last = 0, acc = 0, hudT = 0, endTimer = null;
  let boat, seats, crew, course, items, puffs, texts, wakes, efx, state, countdown, time, stars, finishTime, camY, audio, r3d = null, wakeT = 0;
  // what the 3D view reads each frame
  const view3d = { get boat() { return boat; }, get seats() { return seats; }, get items() { return items; }, get puffs() { return puffs; },
    get course() { return course; }, get wakes() { return wakes; }, get fx() { return efx; }, get time() { return time; }, gateY: GATE_Y, raftR: RAFT_R };

  // ------------------------------------------------------------- helpers
  function mulberry(seed) { return function () { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  const rand = (a, b) => a + (b - a) * rng();
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

  // --------------------------------------------------------------- river
  // the course runs "up" the screen: y goes from 0 at the start to -course.length at the finish
  function buildCourse(length) {
    const waves = [0, 1, 2].map(i => ({ a: rand(60, 160) / (i + 1), f: rand(0.0008, 0.0016) * (i + 1), p: rand(0, 6.3) }));
    const wwaves = [0, 1].map(() => ({ a: rand(30, 70), f: rand(0.0006, 0.0014), p: rand(0, 6.3) }));
    course = {
      length,
      cx: (y) => W / 2 + waves.reduce((s, w) => s + w.a * Math.sin(y * w.f + w.p), 0) * clamp(-y / 600, 0, 1),
      width: (y) => clamp(540 + wwaves.reduce((s, w) => s + w.a * Math.sin(y * w.f + w.p), 0), 440, 660),   // roomy: the raft is about a fifth of it
    };
    items = [];
    let lastSweep = 0;
    for (let y = -700; y > -length + 300; y -= rand(140, 260)) {
      const c = course.cx(y), hw = course.width(y) / 2, r = rng();
      const x = c + rand(-hw + 50, hw - 50);
      if (r < 0.26) items.push({ kind: 'rock', x, y, r: rand(16, 34) });
      else if (r < 0.36) items.push({ kind: 'log', x, y, len: rand(80, 140), a: rand(-0.6, 0.6), spin: rand(-0.3, 0.3), drift: rand(-20, 20) });
      else if (r < 0.44) items.push({ kind: 'whirl', x, y, r: rand(60, 85), dir: rng() < 0.5 ? -1 : 1 });
      else if (r < 0.56) items.push({ kind: 'bumper', x, y, r: rand(20, 28), hit: 0 });
      else if (r < 0.66 && lastSweep - y > 700) {
        // a spiked bar on a post at one bank, swinging out across part of the river and back
        const side = rng() < 0.5 ? -1 : 1; lastSweep = y;
        items.push({ kind: 'sweeper', side, px: c + side * (hw - 6), y, len: hw * rand(0.75, 0.95), sp: rand(0.9, 1.4), ph: rand(0, 6.3), a: 0 });
      }
      else if (r < 0.82) items.push({ kind: 'bean', x, y, got: false });
      else items.push({ kind: 'star', x, y, got: false });
    }
  }
  function banks(y) { const c = course.cx(y), hw = course.width(y) / 2; return [c - hw, c + hw]; }

  // ---------------------------------------------------------------- boat
  const BOT_NAMES = ['Pip', 'Bubbles', 'Gus'], BOT_COLORS = ['#90a4ae', '#a1887f', '#9575cd'];
  function makeBoat(crewIn, bots) {
    // computer crewmates fill seats so a solo player still gets to toot "together"
    crew = crewIn.concat(Array.from({ length: Math.max(0, Math.min(bots || 0, 4 - crewIn.length)) },
      (_, i) => ({ id: 'bot' + i, name: BOT_NAMES[i] + ' 🤖', color: BOT_COLORS[i], bot: true })));
    // seats around the raft's rim, left to right, as angles from the bow (x across, y + = toward the stern)
    const layouts = { 2: [-100, 100], 3: [-100, 180, 100], 4: [-112, -38, 38, 112] };
    const n = crew.length === 1 ? 2 : crew.length, rim = RAFT_R - 11;
    seats = layouts[n].map((deg, i) => {
      const owner = crew.length === 1 ? crew[0] : crew[i], a = deg * Math.PI / 180;
      return { x: Math.round(Math.sin(a) * rim), y: Math.round(-Math.cos(a) * rim), ang: a, owner, gas: 1, puff: 0, pow: 0, color: owner.color, botT: 1 + i * 0.3,
        voice: crew.indexOf(owner) % 3,   // each player's own toot sound (toot.js), repeating after three
        last: -9, label: crew.length === 1 ? (i === 0 ? 'L' : 'R') : owner.name };
    });
    boat = { x: course.cx(-80), y: -80, a: 0, vx: 0, vy: 0, w: 0 };
  }
  function fwd() { return [Math.sin(boat.a), -Math.cos(boat.a)]; }
  function toWorld(px, py) { const c = Math.cos(boat.a), s = Math.sin(boat.a); return [boat.x + px * c - py * s, boat.y + px * s + py * c]; }

  function toot(seatIndex, power) {
    const s = seats[seatIndex];
    if (!s || state !== 'play') return;
    // an empty tank still gives a feeble puff, so the boat can never be stuck for good
    const empty = s.gas < 0.08;
    const mega = !empty && power >= 0.97 && s.gas >= MEGA_GAS;
    const p = empty ? 0.15 : clamp(power, 0.2, 1) * Math.min(1, s.gas / 0.25 + 0.15);
    if (empty && Math.random() < 0.4) say('Low on gas! Grab beans', s.x, s.color);
    s.gas = Math.max(0, s.gas - (empty ? 0 : mega ? MEGA_GAS : 0.08 + 0.18 * p));
    // sync bonus: another seat tooted a moment ago
    const synced = seats.some((o, k) => k !== seatIndex && time - o.last < 0.3);
    s.last = time;
    const [fx, fy] = fwd(), j = TOOT * p * (mega ? 2.3 : 1) * (synced ? 1.25 : 1);
    boat.vx += fx * j / MASS; boat.vy += fy * j / MASS;
    // torque from where the seat sits: r × F with F along the raft's forward axis (a mega toot is mostly a dash)
    const c = Math.cos(boat.a), sn = Math.sin(boat.a), rx = s.x * c - s.y * sn, ry = s.x * sn + s.y * c;
    boat.w += (rx * fy * j - ry * fx * j) / INERTIA * (mega ? 0.08 : 0.42);   // seats sit wide on the rim, so a gentler turn per toot
    s.puff = mega ? 0.8 : 0.15 + 0.5 * p; s.pow = mega ? 1 : p;   // the critter squashes harder on a harder toot
    // the cloud shoots out of the critter's back, away from the raft: a soft toot is a little yellow puff,
    // a hard one a big lime cloud with a jet of smaller puffs
    const ox = Math.sin(s.ang), oy = -Math.cos(s.ang), [wx, wy] = toWorld(ox * (RAFT_R + 16), oy * (RAFT_R + 16) + 6);
    const wox = ox * c - oy * sn, woy = ox * sn + oy * c, out = 0.5 + p;
    puffs.push({ x: wx, y: wy, vx: wox * 70 * out - fx * 40, vy: woy * 70 * out - fy * 40, r: 8 + p * 30, t: 0, life: 0.9 + p * 1.1, col: 0, pow: p });
    for (let i = 0; i < 2 + p * 10; i++) puffs.push({ x: wx + rand(-6, 6), y: wy + rand(-6, 6),
      vx: wox * rand(60, 160) * out - fx * rand(20, 70) + rand(-25, 25), vy: woy * rand(60, 160) * out - fy * rand(20, 70) + rand(-25, 25),
      r: rand(4, 9) + p * rand(6, 16), t: 0, life: rand(0.6, 1.0) + p * rand(0.4, 0.9), col: 0, pow: p });
    wakes.push({ x: boat.x, y: boat.y, t: 0, big: p });
    if (mega) {
      // MEGA TOOT: a ring of gas bursts out, the screen flashes and shakes, the raft rockets forward
      for (let i = 0; i < 26; i++) { const a = i / 26 * Math.PI * 2, v = rand(140, 230);
        puffs.push({ x: boat.x + Math.cos(a) * 64, y: boat.y + Math.sin(a) * 64, vx: Math.cos(a) * v - fx * 60, vy: Math.sin(a) * v - fy * 60, r: rand(16, 26), t: 0, life: rand(1.0, 1.6), col: 1, pow: 1 }); }
      efx.flash = 1; efx.shake = 0.7; efx.megas.push({ x: boat.x, y: boat.y, t: 0, color: s.color });
      texts.push({ text: 'MEGA TOOT!', x: boat.x, y: boat.y - 30, t: 0, color: '#d4ff3a', big: true });
    } else if (synced && Math.random() < 0.5) texts.push({ text: 'IN SYNC!', x: boat.x, y: boat.y - 20, t: 0, color: '#7df9ff' });
    else if (p > 0.75) texts.push({ text: pick(['PFFFT!', 'BRRAP!', 'TOOT!', 'PRRRT!']), x: wx, y: wy + 20, t: 0, color: s.color });
    else if (p < 0.4 && Math.random() < 0.5) texts.push({ text: pick(['pff', 'fft', 'pip']), x: wx, y: wy + 10, t: 0, color: s.color });
    if (mega) playMega(s.voice); else playToot(p, s.voice);
  }
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  function say(text, x, color) { texts.push({ text, x: boat.x + x, y: boat.y - 70, t: 0, color: color || '#fff' }); }

  // --------------------------------------------------------------- audio
  function playMega(voice) { if (window.Toot && window.Toot.mega) window.Toot.mega(voice); else playToot(1, voice); }
  function playToot(p, voice) {
    if (window.Toot) { window.Toot.play(p, voice); return; }   // the realistic synth (toot.js)
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === 'suspended') audio.resume();
      const t0 = audio.currentTime, dur = 0.18 + p * 0.55, base = 70 + voice * 18 + Math.random() * 25;
      const osc = audio.createOscillator(), og = audio.createGain(), lp = audio.createBiquadFilter();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(base * 1.4, t0);
      osc.frequency.exponentialRampToValueAtTime(base * 0.7, t0 + dur);
      const lfo = audio.createOscillator(), lg = audio.createGain();
      lfo.frequency.value = 18 + Math.random() * 14; lg.gain.value = base * 0.35; lfo.connect(lg); lg.connect(osc.frequency);
      lp.type = 'lowpass'; lp.frequency.value = 600 + p * 500; lp.Q.value = 6;
      og.gain.setValueAtTime(0.0001, t0); og.gain.exponentialRampToValueAtTime(0.5 * (0.5 + p / 2), t0 + 0.03);
      og.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(lp); lp.connect(og); og.connect(audio.destination);
      osc.start(t0); lfo.start(t0); osc.stop(t0 + dur + 0.05); lfo.stop(t0 + dur + 0.05);
    } catch (e) { /* no audio on this device */ }
  }

  // -------------------------------------------------------------- update
  // the round raft collides as a ring of points on its rim
  const RING = Array.from({ length: 12 }, (_, i) => [Math.cos(i / 12 * Math.PI * 2) * RAFT_R, Math.sin(i / 12 * Math.PI * 2) * RAFT_R]);
  function hullPoints() { return RING.map(p => [boat.x + p[0], boat.y + p[1]]); }
  function bounce(nx, ny, depth, rest, words) {
    boat.x += nx * depth; boat.y += ny * depth;
    const vn = boat.vx * nx + boat.vy * ny;
    if (vn < 0) {
      boat.vx -= (1 + rest) * vn * nx; boat.vy -= (1 + rest) * vn * ny; boat.w = boat.w * 0.92 + (nx * boat.vy - ny * boat.vx) * 0.002;   // a round raft can still turn against a wall
      if (vn < -60) { say(pick(words || ['BONK!', 'OOF!', 'THUD!']), 0); efx.shake = Math.max(efx.shake, Math.min(0.45, -vn / 500)); }
    }
    return vn;
  }
  function segHit(ax, ay, bx, by, rad, rest, words) {
    const ex = bx - ax, ey = by - ay, L2 = ex * ex + ey * ey;
    for (const [px, py] of hullPoints()) {
      const t = clamp(((px - ax) * ex + (py - ay) * ey) / L2, 0, 1), qx = ax + ex * t, qy = ay + ey * t, dx = px - qx, dy = py - qy, d = Math.hypot(dx, dy);
      if (d < rad && d > 0) { bounce(dx / d, dy / d, rad - d, rest, words); return true; }
    }
    // the bar can also sweep into the middle of the raft
    const t = clamp(((boat.x - ax) * ex + (boat.y - ay) * ey) / L2, 0, 1), dx = boat.x - (ax + ex * t), dy = boat.y - (ay + ey * t), d = Math.hypot(dx, dy);
    if (d < RAFT_R && d > 0) { bounce(dx / d, dy / d, RAFT_R + rad - d, rest, words); return true; }
    return false;
  }
  function update(dt) {
    if (state === 'countdown') { countdown -= dt; if (countdown <= 0) { state = 'play'; say('GO!', 0, '#ffeb3b'); } }
    if (state === 'play') time += dt;
    // water: strong sideways drag (a keel), lighter drag forward, slow spin damping, gentle downstream flow
    const [fx, fy] = fwd(), vf = boat.vx * fx + boat.vy * fy, vl = boat.vx * fy - boat.vy * fx;
    const nvf = vf * Math.exp(-0.55 * dt), nvl = vl * Math.exp(-3 * dt);
    boat.vx = fx * nvf + fy * nvl; boat.vy = fy * nvf - fx * nvl;
    boat.vy += FLOW * dt * 0.8;
    boat.w *= Math.exp(-1.8 * dt);
    for (const it of items) {
      if (it.kind === 'whirl') {
        const dx = it.x - boat.x, dy = it.y - boat.y, d = Math.hypot(dx, dy);
        if (d < it.r * 1.6) { const f = (1 - d / (it.r * 1.6)) * 160 * dt; boat.vx += dx / d * f - dy / d * f * it.dir; boat.vy += dy / d * f + dx / d * f * it.dir; boat.w += it.dir * 1.6 * dt; }
      } else if (it.kind === 'log') { it.a += it.spin * dt; it.x += it.drift * dt; const [l, r] = banks(it.y); if (it.x < l + 40 || it.x > r - 40) it.drift *= -1; }
      else if (it.kind === 'sweeper') it.a = (it.side < 0 ? 0 : Math.PI) - it.side * (0.55 + 0.75 * Math.sin(time * it.sp + it.ph));
      else if (it.kind === 'bumper') it.hit = Math.max(0, it.hit - dt);
    }
    boat.x += boat.vx * dt; boat.y += boat.vy * dt; boat.a += boat.w * dt;
    // banks
    for (const [px, py] of hullPoints()) {
      const [l, r] = banks(py);
      if (px < l) bounce(1, 0, l - px, 0.45, ['OUCH!', 'SPIKY!', 'YOWCH!']); else if (px > r) bounce(-1, 0, px - r, 0.45, ['OUCH!', 'SPIKY!', 'YOWCH!']);
    }
    if (boat.y > 40) bounce(0, -1, boat.y - 40, 0.2);
    // rocks, logs, bumpers and spiked bars
    for (const it of items) {
      if (Math.abs(it.y - boat.y) > 400) continue;
      if (it.kind === 'bumper') {
        const dx = boat.x - it.x, dy = boat.y - it.y, d = Math.hypot(dx, dy);
        if (d < it.r + RAFT_R && d > 0) {
          bounce(dx / d, dy / d, it.r + RAFT_R - d, 0.9, ['BOING!', 'BOINK!', 'SPROING!']);
          boat.vx += dx / d * 90; boat.vy += dy / d * 90; boat.w += (Math.random() - 0.5) * 3;
          if (it.hit < 0.1) { it.hit = 0.35; if (!texts.some(t => t.t < 0.3)) texts.push({ text: 'BOING!', x: it.x, y: it.y, t: 0, color: '#ff5d8f' }); }
        }
      } else if (it.kind === 'sweeper') {
        if (segHit(it.px, it.y, it.px + Math.cos(it.a) * it.len, it.y + Math.sin(it.a) * it.len, 14, 0.75, ['SPIKED!', 'OUCH!', 'WHACK!'])) { boat.vx *= 0.85; boat.vy *= 0.85; }
      } else if (it.kind === 'rock') {
        const dx = boat.x - it.x, dy = boat.y - it.y, d = Math.hypot(dx, dy);
        if (d < it.r + RAFT_R && d > 0) bounce(dx / d, dy / d, it.r + RAFT_R - d, 0.45);
      } else if (it.kind === 'log') {
        const ax = Math.cos(it.a) * it.len / 2, ay = Math.sin(it.a) * it.len / 2;
        segHit(it.x - ax, it.y - ay, it.x + ax, it.y + ay, 12, 0.4);
      } else if ((it.kind === 'bean' || it.kind === 'star') && !it.got && Math.hypot(it.x - boat.x, it.y - boat.y) < RAFT_R + 10) {
        it.got = true;
        if (it.kind === 'bean') { seats.forEach(s => s.gas = Math.min(1, s.gas + 0.6)); texts.push({ text: 'BEANS! +GAS', x: it.x, y: it.y, t: 0, color: '#ffb74d' }); }
        else { stars++; texts.push({ text: '★ +1', x: it.x, y: it.y, t: 0, color: '#ffeb3b' }); }
      }
    }
    for (const s of seats) { s.gas = Math.min(1, s.gas + GAS_REGEN * dt); s.puff = Math.max(0, s.puff - dt); }
    if (state === 'play') seats.forEach((s, i) => { if (s.owner.bot && (s.botT -= dt) <= 0) botThink(s, i); });
    for (const p of puffs) { p.t += dt; p.x += p.vx * dt; p.y += p.vy * dt + FLOW * dt; p.vx *= 0.95; p.vy *= 0.95; }
    puffs = puffs.filter(p => p.t < p.life);
    if (puffs.length > 140) puffs.splice(0, puffs.length - 140);
    for (const t of texts) t.t += dt;
    texts = texts.filter(t => t.t < 1.3);
    // rings on the water around a moving raft
    if ((wakeT -= dt) <= 0) { wakeT = 0.32; if (Math.hypot(boat.vx, boat.vy) > 25 || state === 'countdown') wakes.push({ x: boat.x, y: boat.y, t: 0, big: 0 }); }
    for (const w of wakes) w.t += dt;
    wakes = wakes.filter(w => w.t < 1.8);
    efx.flash = Math.max(0, efx.flash - dt * 2.2); efx.shake = Math.max(0, efx.shake - dt * 1.6);
    for (const m of efx.megas) m.t += dt;
    efx.megas = efx.megas.filter(m => m.t < 0.9);
    camY += (boat.y - H * 0.18 - camY) * Math.min(1, dt * 4);
    if (state === 'play' && boat.y < -course.length) {
      state = 'done'; finishTime = time;
      say('FINISH!', 0, '#ffeb3b');
      endTimer = setTimeout(() => hooks.result && hooks.result({ finished: true, time: +finishTime.toFixed(2), stars, total: items.filter(i => i.kind === 'star').length }), 4500);
    }
    if (state === 'play' && time > 600) {
      state = 'done';
      endTimer = setTimeout(() => hooks.result && hooks.result({ finished: false, time: null, stars, total: items.filter(i => i.kind === 'star').length }), 3000);
    }
    if ((hudT -= dt) <= 0) { hudT = 0.4; sendHud(); }
  }

  // a computer crewmate looks up the river and toots from its seat when that helps, with a little
  // randomness so it feels like a (decent) family member rather than an autopilot
  function botThink(s, i) {
    s.botT = rand(0.7, 1.3);
    const ty = boat.y - 260;
    let tx = course.cx(ty);
    // steer around the first thing in the way
    const block = items.find(it => (it.kind === 'rock' || it.kind === 'log' || it.kind === 'bumper') && it.y < boat.y - 40 && it.y > boat.y - 420 &&
      Math.abs(it.x - (course.cx(it.y) + (boat.x - course.cx(boat.y)))) < 110);
    if (block) tx = block.x + (block.x < course.cx(block.y) ? 1 : -1) * (RAFT_R + 70);
    const want = Math.atan2(tx - boat.x, boat.y - ty);
    let e = want - boat.a;
    while (e > Math.PI) e -= 2 * Math.PI; while (e < -Math.PI) e += 2 * Math.PI;
    e -= boat.w * 0.4;                                   // allow for the spin already happening
    const side = Math.sign(s.x);                         // -1 left seat (turns right), +1 right seat, 0 middle
    let go;
    if (e > 0.14) go = side < 0;
    else if (e < -0.14) go = side > 0;
    else go = s.gas > 0.3;
    if (rng() < 0.12) go = !go;                          // nobody's perfect
    if (go && Math.abs(e) < 0.1 && s.gas > 0.95 && rng() < 0.12) toot(i, 1);   // the odd mega toot on a straight
    else if (go) toot(i, rand(0.4, 0.85));
  }

  // ------------------------------------------------------------- drawing
  function draw() {
    if (r3d) {
      r3d.render(performance.now() / 1000);
      ctx.clearRect(0, 0, W, H);
      // name tags above each critter
      if (crew.length > 1) for (const st of seats) {
        const [wx, wy] = toWorld(st.x, st.y), p = r3d.project(wx, wy, 62);
        if (p) label(st.label.replace(' 🤖', ''), p[0], p[1], 14, '#fff', 'center');
      }
      for (const t of texts) {
        const p = r3d.project(t.x, t.y, 70 + t.t * 50);
        if (p) { ctx.globalAlpha = 1 - t.t / 1.3; label(t.text, p[0], p[1], t.big ? 44 + t.t * 20 : 24, t.color, 'center'); ctx.globalAlpha = 1; }
      }
      drawFlash();
      drawHud();
      return;
    }
    const shk = efx.shake * 14, top = camY - H * 0.62 + (Math.random() - 0.5) * shk, bottom = top + H;
    ctx.save(); ctx.translate((Math.random() - 0.5) * shk, 0);
    ctx.fillStyle = '#5aa845'; ctx.fillRect(0, 0, W, H);
    // grass speckles that scroll with the world
    ctx.fillStyle = '#4c9a3a';
    for (let y = Math.floor(top / 40) * 40; y < bottom; y += 40) for (let k = 0; k < 6; k++) {
      const x = ((Math.sin(y * 12.9898 + k * 78.233) * 43758.5453) % 1 + 1) % 1 * W; ctx.fillRect(x, y - top, 4, 4);
    }
    // river, sand edge then water, in horizontal strips
    for (const [pad, color] of [[22, '#e07a4f'], [0, '#1e9bff']]) {
      ctx.fillStyle = color; ctx.beginPath();
      const step = 8, left = [], right = [];
      for (let y = top - step; y <= bottom + step; y += step) { const [l, r] = banks(y); left.push([l - pad, y - top]); right.push([r + pad, y - top]); }
      ctx.moveTo(left[0][0], left[0][1]); left.forEach(p => ctx.lineTo(p[0], p[1])); right.reverse().forEach(p => ctx.lineTo(p[0], p[1])); ctx.closePath(); ctx.fill();
    }
    // pink rails with white spikes along both banks
    for (let y = Math.floor(top / 30) * 30; y < bottom + 30; y += 30) {
      const [l, r] = banks(y), [l2, r2] = banks(y + 30);
      ctx.strokeStyle = '#ff3fa4'; ctx.lineWidth = 8; ctx.beginPath(); ctx.moveTo(l - 4, y - top); ctx.lineTo(l2 - 4, y + 30 - top); ctx.moveTo(r + 4, y - top); ctx.lineTo(r2 + 4, y + 30 - top); ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.beginPath();
      ctx.moveTo(l, y - top - 6); ctx.lineTo(l + 11, y - top); ctx.lineTo(l, y - top + 6);
      ctx.moveTo(r, y - top - 6); ctx.lineTo(r - 11, y - top); ctx.lineTo(r, y - top + 6); ctx.fill();
    }
    // start gate
    const gy = GATE_Y - top;
    if (gy > -30 && gy < H + 30) { const [l, r] = banks(GATE_Y); ctx.fillStyle = '#8d5a2b'; ctx.fillRect(l - 18, gy - 6, r - l + 36, 12); ctx.fillStyle = '#ffd23f'; ctx.fillRect((l + r) / 2 - 60, gy - 16, 120, 32); label('START', (l + r) / 2, gy + 9, 22, '#c2185b', 'center'); }
    // rings spreading around the raft
    for (const w of wakes) { const k = w.t / 1.8; ctx.strokeStyle = `rgba(255,255,255,${0.55 * (1 - k)})`; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(w.x, w.y - top, RAFT_R + 6 + k * (70 + w.big * 60), 0, 7); ctx.stroke(); }
    // flowing ripples
    ctx.strokeStyle = 'rgba(255,255,255,.18)'; ctx.lineWidth = 2;
    const flowOff = (time * FLOW * 1.5) % 60;
    for (let y = Math.floor(top / 60) * 60 + flowOff; y < bottom; y += 60) {
      const [l, r] = banks(y);
      for (let k = 0; k < 4; k++) { const x = l + (r - l) * ((k + 0.5 + Math.sin(y * 0.01 + k) * 0.2) / 4); ctx.beginPath(); ctx.moveTo(x - 14, y - top); ctx.quadraticCurveTo(x, y - top - 5, x + 14, y - top); ctx.stroke(); }
    }
    // finish line
    const fy = -course.length - top;
    if (fy > -20 && fy < H + 20) { const [l, r] = banks(-course.length); for (let x = l, i = 0; x < r; x += 20, i++) for (let j = 0; j < 2; j++) { ctx.fillStyle = (i + j) % 2 ? '#fff' : '#222'; ctx.fillRect(x, fy + j * 10, 20, 10); } }
    for (const it of items) { const y = it.y - top; if (y < -200 || y > H + 200) continue; drawItem(it, it.kind === 'sweeper' ? it.px : it.x, y); }
    for (const m of efx.megas) { const k = m.t / 0.9; ctx.strokeStyle = `rgba(212,255,58,${1 - k})`; ctx.lineWidth = 14 * (1 - k) + 2; ctx.beginPath(); ctx.arc(m.x, m.y - top, 40 + k * 260, 0, 7); ctx.stroke(); }
    drawBoat(boat.x, boat.y - top);
    for (const p of puffs) {
      const a = 1 - p.t / p.life, rr = p.r * (1 + p.t * 0.9), y = p.y - top;
      const pw = p.pow == null ? 0.6 : p.pow;   // soft: yellow, hard: lime
      ctx.fillStyle = p.col ? `rgba(220,255,90,${0.75 * a})` : `rgba(${Math.round(255 - 110 * pw)},${Math.round(225 - 5 * pw)},${Math.round(70 - 30 * pw)},${0.8 * a})`; ctx.beginPath(); ctx.arc(p.x, y, rr, 0, 7); ctx.fill();
      ctx.fillStyle = `rgba(215,255,150,${0.6 * a})`; ctx.beginPath(); ctx.arc(p.x - rr * 0.3, y - rr * 0.3, rr * 0.45, 0, 7); ctx.fill();
    }
    for (const t of texts) { ctx.globalAlpha = 1 - t.t / 1.3; label(t.text, t.x, t.y - top - t.t * 40, t.big ? 40 : 22, t.color, 'center'); ctx.globalAlpha = 1; }
    ctx.restore();
    drawFlash();
    drawHud();
  }
  function drawItem(it, x, y) {
    if (it.kind === 'rock') {
      ctx.fillStyle = '#7d7d7d'; ctx.beginPath(); ctx.arc(x, y, it.r, 0, 7); ctx.fill();
      ctx.fillStyle = '#9e9e9e'; ctx.beginPath(); ctx.arc(x - it.r * 0.3, y - it.r * 0.3, it.r * 0.45, 0, 7); ctx.fill();
    } else if (it.kind === 'log') {
      ctx.save(); ctx.translate(x, y); ctx.rotate(it.a); ctx.fillStyle = '#8d5a2b';
      ctx.beginPath(); ctx.arc(-it.len / 2 + 11, 0, 11, Math.PI / 2, Math.PI * 1.5); ctx.arc(it.len / 2 - 11, 0, 11, -Math.PI / 2, Math.PI / 2); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#c49a6c'; ctx.beginPath(); ctx.ellipse(it.len / 2 - 4, 0, 5, 10, 0, 0, 7); ctx.fill(); ctx.restore();
    } else if (it.kind === 'whirl') {
      ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.lineWidth = 3;
      for (let k = 0; k < 3; k++) { ctx.beginPath(); ctx.arc(x, y, it.r * (0.3 + k * 0.3), time * 3 * it.dir + k, time * 3 * it.dir + k + 4); ctx.stroke(); }
    } else if (it.kind === 'bumper') {
      const sq = 1 + Math.sin(it.hit * 30) * it.hit * 0.8;
      ctx.fillStyle = 'rgba(0,0,0,.2)'; ctx.beginPath(); ctx.arc(x + 5, y + 6, it.r * sq, 0, 7); ctx.fill();
      ctx.fillStyle = '#e53935'; ctx.beginPath(); ctx.arc(x, y, it.r * sq, 0, 7); ctx.fill();
      ctx.fillStyle = '#fff'; for (const [dx, dy, rr] of [[-0.4, -0.3, 0.22], [0.35, -0.35, 0.18], [0.1, 0.4, 0.2], [-0.35, 0.35, 0.12]]) { ctx.beginPath(); ctx.arc(x + dx * it.r * sq, y + dy * it.r * sq, rr * it.r, 0, 7); ctx.fill(); }
    } else if (it.kind === 'sweeper') {
      const ex = x + Math.cos(it.a) * it.len, ey = y + Math.sin(it.a) * it.len;
      ctx.strokeStyle = '#ff3fa4'; ctx.lineWidth = 16; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(ex, ey); ctx.stroke(); ctx.lineCap = 'butt';
      ctx.fillStyle = '#fff';
      for (let k = 0.15; k < 1; k += 0.12) { const sx = x + (ex - x) * k, sy = y + (ey - y) * k, nx = -Math.sin(it.a), ny = Math.cos(it.a);
        for (const sd of [-1, 1]) { ctx.beginPath(); ctx.moveTo(sx - Math.cos(it.a) * 5, sy - Math.sin(it.a) * 5); ctx.lineTo(sx + nx * sd * 18, sy + ny * sd * 18); ctx.lineTo(sx + Math.cos(it.a) * 5, sy + Math.sin(it.a) * 5); ctx.fill(); } }
      ctx.fillStyle = '#ff8a3d'; ctx.beginPath(); ctx.arc(x, y, 14, 0, 7); ctx.fill();
    } else if (it.kind === 'bean' && !it.got) {
      const b = Math.sin(time * 4 + x) * 3;
      for (const [dx, c] of [[-7, '#a1462b'], [7, '#b8552f']]) { ctx.fillStyle = c; ctx.beginPath(); ctx.ellipse(x + dx, y + b, 8, 12, dx * 0.04, 0, 7); ctx.fill(); }
    } else if (it.kind === 'star' && !it.got) {
      ctx.save(); ctx.translate(x, y); ctx.rotate(time * 1.5); ctx.fillStyle = '#ffd600'; ctx.beginPath();
      for (let i = 0; i < 10; i++) { const r = i % 2 ? 8 : 18, a = i * Math.PI / 5; ctx.lineTo(Math.sin(a) * r, -Math.cos(a) * r); } ctx.closePath(); ctx.fill(); ctx.restore();
    }
  }
  function drawBoat(x, y) {
    ctx.save(); ctx.translate(x, y);
    ctx.fillStyle = 'rgba(0,0,0,.18)'; ctx.beginPath(); ctx.arc(6, 8, RAFT_R + 4, 0, 7); ctx.fill();
    ctx.rotate(boat.a);
    // inflatable tube, cream stripe, mint floor, yellow grab handles
    ctx.fillStyle = '#ff8a3d'; ctx.beginPath(); ctx.arc(0, 0, RAFT_R, 0, 7); ctx.fill();
    ctx.strokeStyle = '#ffe9c7'; ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(0, 0, RAFT_R - 9, 0, 7); ctx.stroke();
    ctx.fillStyle = '#7fd8be'; ctx.beginPath(); ctx.arc(0, 0, RAFT_R - 17, 0, 7); ctx.fill();
    ctx.fillStyle = '#ffd23f'; for (let k = 0; k < 8; k++) { const a = k / 8 * Math.PI * 2 + Math.PI / 8; ctx.beginPath(); ctx.arc(Math.sin(a) * (RAFT_R - 2), -Math.cos(a) * (RAFT_R - 2), 5, 0, 7); ctx.fill(); }
    ctx.fillStyle = 'rgba(255,255,255,.5)'; ctx.beginPath(); ctx.moveTo(0, -RAFT_R + 20); ctx.lineTo(-8, -RAFT_R + 32); ctx.lineTo(8, -RAFT_R + 32); ctx.fill();   // bow arrow
    for (const st of seats) drawCritter(st.x, st.y, st);
    ctx.restore();
  }
  function drawCritter(x, y, s) {
    // a round puffball seen from above, facing out from the rim; cheeks puff when tooting
    const r = seats.length === 4 ? 14 : 16, puff = s.puff > 0 ? 1 + s.puff * 0.6 : 1, ox = Math.sin(s.ang), oy = -Math.cos(s.ang);
    ctx.fillStyle = s.color; ctx.beginPath(); ctx.arc(x, y, r * puff, 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.35)'; ctx.beginPath(); ctx.arc(x - r * 0.35, y - r * 0.35, r * 0.3, 0, 7); ctx.fill();
    for (const side of [-0.4, 0.4]) { const ex = x + ox * r * 0.55 - oy * side * r, ey = y + oy * r * 0.55 + ox * side * r;
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(ex, ey, r * 0.28, 0, 7); ctx.fill();
      ctx.fillStyle = '#111'; ctx.beginPath(); ctx.arc(ex + ox * r * 0.12, ey + oy * r * 0.12, r * 0.13, 0, 7); ctx.fill(); }
  }
  function drawFlash() {
    if (efx.flash > 0) { ctx.fillStyle = `rgba(225,255,140,${efx.flash * 0.45})`; ctx.fillRect(0, 0, W, H); }
  }
  function label(str, x, y, size, color, align) {
    ctx.font = `900 ${size}px system-ui, sans-serif`; ctx.textAlign = align || 'left';
    ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fillText(str, x + 2, y + 2); ctx.fillStyle = color || '#fff'; ctx.fillText(str, x, y);
  }
  function drawHud() {
    label(fmt(time), 20, 40, 30); label(`★ ${stars}`, 20, 76, 24, '#ffeb3b');
    // river progress on the right
    const prog = clamp(-boat.y / course.length, 0, 1);
    ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fillRect(W - 30, 40, 10, H - 120);
    ctx.fillStyle = '#fff'; ctx.fillRect(W - 34, 40 + (H - 120) * (1 - prog) - 3, 18, 6);
    label('🏁', W - 37, 34, 16);
    // gas gauges along the bottom
    const n = seats.length, bw = Math.min(200, (W - 40) / n - 12);
    seats.forEach((s, i) => {
      const x = 20 + i * (bw + 12), y = H - 34;
      ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.fillRect(x, y, bw, 22);
      ctx.fillStyle = s.color; ctx.fillRect(x, y, bw * s.gas, 22);
      label(s.label, x + 6, y + 17, 15, '#fff');
    });
    let msg = null;
    if (state === 'countdown') msg = String(Math.ceil(countdown));
    else if (state === 'done') msg = finishTime != null ? `FINISHED IN ${fmt(finishTime)}!` : 'OUT OF TIME';
    if (msg) label(msg, W / 2, H * 0.36, msg.length > 3 ? 46 : 90, '#fff', 'center');
    if (state === 'play' && time > 6 && time < 12) label('Hold a full second for a MEGA TOOT!', W / 2, H * 0.36 + 44, 20, '#d4ff3a', 'center');
    if (state === 'countdown' || time < 6) label(seats.length === 2 && crew.length === 1 ? 'Left and right toots turn the boat. Both together go straight!' :
      'Toot together to go straight. Alone, you turn!', W / 2, H * 0.36 + 44, 20, '#fff', 'center');
  }

  // ---------------------------------------------------------------- loop
  function frame(now) {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.25, (now - last) / 1000 || 0); last = now; acc += dt;
    while (acc >= STEP) { update(STEP); acc -= STEP; }
    draw();
  }
  function sendHud() {
    if (!hooks.hud) return;
    hooks.hud({ seats: seats.map(s => ({ owner: s.owner.id, gas: +s.gas.toFixed(2) })), progress: +clamp(-boat.y / course.length, 0, 1).toFixed(3),
      time: +time.toFixed(1), stars, status: state });
  }

  window.Boat = {
    start(cfg) {
      this.stop();
      canvas = cfg.canvas; canvas.width = W; canvas.height = H; ctx = canvas.getContext('2d');
      hooks = cfg; rng = mulberry(cfg.seed || 1);
      buildCourse(cfg.length || 9000); makeBoat(cfg.crew, cfg.bots);
      puffs = []; texts = []; wakes = []; efx = { flash: 0, shake: 0, megas: [] }; wakeT = 0; stars = 0; time = 0; finishTime = null; countdown = 3.99; state = 'countdown';
      camY = boat.y - H * 0.18; acc = 0; last = performance.now(); hudT = 0;
      r3d = null;
      if (cfg.threeD !== false && window.Boat3D && window.Boat3D.supported()) {
        try { window.Boat3D.init(canvas.parentNode, canvas, view3d); r3d = window.Boat3D; canvas.style.background = 'transparent'; }
        catch (e) { r3d = null; }                         // no 3D on this TV: the flat view still works
      }
      raf = requestAnimationFrame(frame);
    },
    // a toot from a player: seat index (or -1 for "my seat"), power 0..1 from how long they charged
    toot(id, seat, power) {
      const mine = seats.map((s, i) => s.owner.id === id ? i : -1).filter(i => i >= 0);
      const i = mine.includes(seat) ? seat : mine[0];
      if (i != null) toot(i, power);
    },
    // TV remote for the first player: 'left' / 'right' toot their outermost seats, 'all' toots every seat they have
    remote(kind, power) {
      const id = crew.find(c => !c.bot).id, mine = seats.map((s, i) => s.owner.id === id ? i : -1).filter(i => i >= 0);
      if (!mine.length) return;
      const list = kind === 'left' ? [mine[0]] : kind === 'right' ? [mine[mine.length - 1]] : mine;
      list.forEach(i => toot(i, power));
    },
    unlockAudio() { if (window.Toot) window.Toot.unlock(); try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch (e) {} },
    stop() { cancelAnimationFrame(raf); clearTimeout(endTimer); raf = 0; if (r3d) { r3d.dispose(); r3d = null; } },
    get is3d() { return !!r3d; },
    get running() { return !!raf; },
    _debug() { return { state, time, stars, boat: { x: Math.round(boat.x), y: Math.round(boat.y), a: +boat.a.toFixed(2), vx: Math.round(boat.vx), vy: Math.round(boat.vy) },
      progress: -boat.y / course.length, seats: seats.map(s => ({ owner: s.owner.id, gas: +s.gas.toFixed(2) })), cx: course.cx(boat.y),
      near: items.filter(i => Math.abs(i.y - boat.y) < 250).map(i => i.kind + '@' + Math.round(i.y)) }; },
  };
})();
