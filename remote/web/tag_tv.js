// Neon Tag, TV side: the arena screen. Lobby with the join code and everyone's tag, a countdown,
// live player cards (health, shield, tags, respawn timers), a hit feed, bonus targets that appear on
// the TV itself for players to shoot with their phones, and the podium at the end.
(function () {
  'use strict';
  const W = 1280, H = 720;
  let canvas, g, raf = 0, view = null, gotAt = 0, qr = null, qrUrl = '', flashes = {}, banners = [], feed = [], parts = [], lastStage = '', burst = 0;
  const now = () => performance.now() / 1000;
  const TEAM = { A: { name: 'TEAM BLUE', col: '#3fb7ff' }, B: { name: 'TEAM RED', col: '#ff4d6d' } };

  function rr(x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
  function text(s, x, y, size, col, align, weight, glow) {
    g.font = `${weight || 800} ${size}px system-ui, sans-serif`; g.textAlign = align || 'left'; g.textBaseline = 'middle';
    if (glow) { g.shadowColor = glow; g.shadowBlur = size * 0.6; }
    g.fillStyle = col || '#fff'; g.fillText(s, x, y); g.shadowBlur = 0;
  }
  function glowRect(x, y, w, h, r, col, fill, lw) {
    rr(x, y, w, h, r); g.fillStyle = fill || 'rgba(10,18,32,.72)'; g.fill();
    g.shadowColor = col; g.shadowBlur = 14; g.strokeStyle = col; g.lineWidth = lw || 1.5; g.stroke(); g.shadowBlur = 0;
  }

  // ------------------------------------------------------------------ background
  function backdrop(t) {
    const bg = g.createRadialGradient(W / 2, H * 0.35, 50, W / 2, H * 0.5, W * 0.8);
    bg.addColorStop(0, '#0d2140'); bg.addColorStop(0.6, '#060b18'); bg.addColorStop(1, '#020309');
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    // perspective floor grid rushing toward the viewer
    const hz = H * 0.55;
    g.save(); g.beginPath(); g.rect(0, hz, W, H - hz); g.clip();
    g.strokeStyle = '#00e5ff'; g.lineWidth = 1.2;
    for (let i = -14; i <= 14; i++) { g.globalAlpha = 0.18; g.beginPath(); g.moveTo(W / 2 + i * 18, hz); g.lineTo(W / 2 + i * 150, H); g.stroke(); }
    for (let k = 0; k < 14; k++) {
      const z = ((k + (t * 0.6) % 1) / 14), y = hz + (H - hz) * z * z;
      g.globalAlpha = 0.05 + 0.3 * z; g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke();
    }
    g.restore(); g.globalAlpha = 1;
    const hg = g.createLinearGradient(0, hz - 40, 0, hz + 30); hg.addColorStop(0, 'rgba(0,229,255,0)'); hg.addColorStop(0.6, 'rgba(0,229,255,.18)'); hg.addColorStop(1, 'rgba(0,229,255,0)');
    g.fillStyle = hg; g.fillRect(0, hz - 40, W, 70);
    // drifting motes
    while (parts.length < 60) parts.push({ x: Math.random() * W, y: Math.random() * H, v: 6 + Math.random() * 20, r: Math.random() * 1.8 + 0.4 });
    g.fillStyle = '#7fefff';
    for (const p of parts) { p.y -= p.v / 60; if (p.y < -5) { p.y = H + 5; p.x = Math.random() * W; } g.globalAlpha = 0.25 + 0.25 * Math.sin(t * 2 + p.x); g.beginPath(); g.arc(p.x, p.y, p.r, 0, 7); g.fill(); }
    g.globalAlpha = 1;
  }
  function title(x, y, size) {
    text('NEON', x - size * 1.45, y, size, '#ffffff', 'center', 900, '#00e5ff');
    text('TAG', x + size * 1.35, y, size, '#ff2d95', 'center', 900, '#ff2d95');
  }

  // ------------------------------------------------------------------ screens
  function lobby(t) {
    const v = view, tg = v.tag;
    title(W / 2, 78, 64);
    text(['FREE-FOR-ALL', 'TEAMS', 'SURVIVAL'][tg.style] + ` · ${tg.minutes} MIN` + (tg.style === 2 ? ` · ${tg.lives} LIVES` : ''), W / 2, 136, 20, '#9fdcff', 'center', 800);
    // join card
    glowRect(70, 180, 380, 470, 22, '#00e5ff');
    text('1  SCAN TO JOIN', 260, 214, 22, '#fff', 'center', 900);
    if (qr && qr.complete) { rr(130, 240, 260, 260, 16); g.fillStyle = '#fff'; g.fill(); g.drawImage(qr, 142, 252, 236, 236); }
    text((v.join_url || '').replace(/^https?:\/\//, ''), 260, 526, 17, '#7fefff', 'center', 700);
    text('Phone warns "not private"?', 260, 566, 16, '#cfe6f2', 'center', 700);
    text('Android: Advanced → Proceed', 260, 592, 15, '#9fb8c8', 'center', 600);
    text('iPhone: Show Details → visit this website', 260, 616, 15, '#9fb8c8', 'center', 600);
    // how to play
    glowRect(490, 180, 720, 190, 22, '#ff2d95');
    text('2  WEAR YOUR TAG', 520, 214, 22, '#fff', 'left', 900);
    text('Print tags from the phone (My tag → Print), or show it on a spare phone.', 520, 250, 17, '#cfe6f2', 'left', 600);
    text('Pin it flat on your chest. Then:', 520, 278, 17, '#cfe6f2', 'left', 600);
    text('3  AIM AT TAGS AND TAP TO FIRE', 520, 318, 22, '#fff', 'left', 900);
    text('4 hits tag someone out · shoot the bonus targets on this TV', 520, 350, 17, '#cfe6f2', 'left', 600);
    // roster with each player's tag
    glowRect(490, 390, 720, 260, 22, '#00e5ff');
    const ro = tg.roster;
    if (!ro.length) text('Waiting for players…', 850, 520, 24, '#9fb8c8', 'center', 700);
    ro.forEach((r, i) => {
      const col = i % 2, row = Math.floor(i / 2), x = 516 + col * 350, y = 410 + row * 46;
      g.fillStyle = '#fff'; g.fillRect(x, y, 38, 38); TagFX.drawMarker(g, r.tag, x + 4, y + 4, 30);
      g.fillStyle = r.color; g.fillRect(x + 48, y + 6, 6, 26);
      text(r.name, x + 64, y + 19, 21, '#fff', 'left', 800);
      text('#' + r.tag, x + 320, y + 19, 16, '#7fa8bd', 'right', 700);
    });
    text('The host starts the match from the remote', W / 2, 690, 16, '#6f8da0', 'center', 600);
  }

  function countdown(t) {
    const left = Math.max(0, view.tag.left - (t - gotAt)), n = Math.ceil(left), f = left - Math.floor(left);
    title(W / 2, 110, 54);
    const s = 1 + (1 - f) * 0.25;
    g.save(); g.translate(W / 2, H * 0.5); g.scale(s, s);
    text(n > 0 ? String(n) : 'GO!', 0, 0, 220, '#fff', 'center', 900, '#00e5ff'); g.restore();
    g.strokeStyle = '#00e5ff'; g.lineWidth = 4; g.globalAlpha = f; g.beginPath(); g.arc(W / 2, H * 0.5, 160 + (1 - f) * 260, 0, 7); g.stroke(); g.globalAlpha = 1;
    text('TAGS ON · CAMERAS UP', W / 2, H * 0.82, 26, '#9fdcff', 'center', 900);
  }

  function playScreen(t) {
    const v = view, tg = v.tag, left = Math.max(0, tg.left - (t - gotAt));
    // header
    text(`${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, '0')}`, W / 2, 46, 52, left < 15 ? '#ff4d6d' : '#fff', 'center', 900, left < 15 ? '#ff4d6d' : '#00e5ff');
    text('NEON TAG', 40, 40, 24, '#fff', 'left', 900, '#ff2d95');
    if (tg.style === 1) {
      text(`${tg.team_score.A}`, W / 2 - 150, 46, 48, TEAM.A.col, 'center', 900, TEAM.A.col);
      text(`${tg.team_score.B}`, W / 2 + 150, 46, 48, TEAM.B.col, 'center', 900, TEAM.B.col);
      text('BLUE', W / 2 - 150, 84, 14, TEAM.A.col, 'center', 900); text('RED', W / 2 + 150, 84, 14, TEAM.B.col, 'center', 900);
    }
    // player cards down the left (two columns when crowded)
    const ro = tg.roster.slice().sort((a, b) => (tg.style === 1 ? (a.team || '').localeCompare(b.team || '') : 0) || b.score - a.score);
    const cols = ro.length > 5 ? 2 : 1, cw = cols === 2 ? 300 : 380, chh = 104;
    ro.forEach((r, i) => card(r, 30 + Math.floor(i / 5) * (cw + 14), 110 + (i % 5) * (chh + 10), cw, chh, t));
    // the centre: bonus target, or the leader
    const cx = cols === 2 ? 930 : 830;
    if (tg.drone) drone(tg.drone, t, cx);
    else {
      const lead = ro.slice().sort((a, b) => b.score - a.score)[0];
      g.save(); g.translate(cx, 380); g.rotate(t * 0.3);
      for (let i = 0; i < 6; i++) { g.rotate(Math.PI / 3); g.strokeStyle = i % 2 ? '#ff2d95' : '#00e5ff'; g.globalAlpha = 0.5; g.lineWidth = 3; g.beginPath(); g.arc(0, 0, 150, 0, 0.7); g.stroke(); }
      g.restore(); g.globalAlpha = 1;
      if (lead) { text('LEADER', cx, 340, 18, '#9fdcff', 'center', 900); text(lead.name, cx, 384, 40, lead.color, 'center', 900, lead.color); text(lead.score + ' PTS', cx, 426, 20, '#fff', 'center', 800); }
    }
    // hit feed on the right
    feed = feed.filter(f => t - f.t < 7);
    feed.slice(-4).forEach((f, i, arr) => {
      const a = t - f.t, slide = Math.max(0, 1 - a * 5) * 260, y = 128 + (arr.length - 1 - i) * 40;
      g.globalAlpha = Math.min(1, (7 - a) * 1.5);
      glowRect(W - 380 + slide, y - 17, 350, 34, 10, f.ko ? '#ff2d55' : 'rgba(0,229,255,.5)', 'rgba(8,14,26,.8)', 1);
      text(f.by, W - 366 + slide, y, 17, f.byCol, 'left', 800);
      text(f.ko ? '⚡ TAGGED' : '→', W - 205 + slide, y, 15, f.ko ? '#ff6b8b' : '#9fb8c8', 'center', 900);
      text(f.to, W - 44 + slide, y, 17, f.toCol, 'right', 800);
      g.globalAlpha = 1;
    });
    // big banner on a tag-out
    banners = banners.filter(b => t - b.t < 2.2);
    for (const b of banners) {
      const a = t - b.t, k = a < 0.25 ? a / 0.25 : a > 1.8 ? (2.2 - a) / 0.4 : 1, y = H - 40;   // low, clear of the bonus target
      g.globalAlpha = k; g.fillStyle = 'rgba(255,20,80,.22)'; g.fillRect(0, y - 40, W, 80);
      g.fillStyle = '#ff2d55'; g.fillRect(0, y - 40, W, 3); g.fillRect(0, y + 37, W, 3);
      text(b.text, W / 2 + (1 - k) * 200, y, 40, '#fff', 'center', 900, '#ff2d55'); g.globalAlpha = 1;
    }
  }
  function card(r, x, y, w, h, t) {
    const fl = flashes[r.id] || 0, hitK = Math.max(0, 1 - (t - fl) / 0.5), down = r.down > 0 || r.out;
    const sx = hitK ? (Math.random() - 0.5) * 10 * hitK : 0;
    const edge = r.team ? TEAM[r.team].col : r.color;
    g.save(); g.translate(sx, 0); g.globalAlpha = down ? 0.6 : 1;
    glowRect(x, y, w, h, 14, hitK ? '#ff2d55' : edge, hitK ? `rgba(80,0,20,${0.5 + hitK * 0.3})` : 'rgba(8,14,26,.78)', hitK ? 3 : 1.5);
    g.fillStyle = r.color; rr(x, y, 8, h, 4); g.fill();
    text(r.name, x + 22, y + 24, 22, '#fff', 'left', 900);
    text(r.score + '', x + w - 16, y + 24, 22, '#fff', 'right', 900);
    // health pips
    for (let i = 0; i < 4; i++) {
      const on = (r.hp || 0) > i * 25; g.fillStyle = on ? (r.hp > 50 ? '#3dff9a' : r.hp > 25 ? '#ffd54d' : '#ff3b6b') : 'rgba(255,255,255,.12)';
      g.shadowColor = g.fillStyle; g.shadowBlur = on ? 8 : 0; rr(x + 22 + i * 40, y + 50, 34, 10, 3); g.fill(); g.shadowBlur = 0;
    }
    if (r.shield > 0) { g.fillStyle = '#00e5ff'; rr(x + 22, y + 64, 154 * r.shield / 50, 4, 2); g.fill(); }
    const k = r.kills || 0, d = r.deaths || 0;
    let st = `${k} tag${k === 1 ? '' : 's'} · out ${d} time${d === 1 ? '' : 's'}`;
    if (r.lives != null && view.tag.style === 2) st += ' · ' + '♥'.repeat(Math.max(0, r.lives));
    text(st, x + 22, y + 84, 15, '#9fb8c8', 'left', 700);
    if (r.out) text('OUT', x + w - 16, y + 70, 22, '#ff4d6d', 'right', 900);
    else if (r.down > 0) text('BACK IN ' + Math.ceil(Math.max(0, r.down - (now() - gotAt))), x + w - 16, y + 70, 16, '#ff9db0', 'right', 900);
    else if (r.boost > 0) text('OVERCHARGED', x + w - 16, y + 70, 14, '#ffa000', 'right', 900);
    else if (r.safe) text('SHIELDED', x + w - 16, y + 70, 14, '#7fefff', 'right', 900);
    g.restore(); g.globalAlpha = 1;
  }
  // the bonus target: a big tag in a pulsing frame, at a spot on screen that changes each time
  function drone(d, t, cx) {
    // its own clear patch of screen: nothing may cover the tag or phones can't read it
    const size = 230, x = cx + (d.x - 0.5) * 120, y = 450 + (d.y - 0.5) * 60;
    const pulse = 0.5 + 0.5 * Math.sin(t * 6), left = Math.max(0, d.left - (t - gotAt));
    const col = { shield: '#00e5ff', overcharge: '#ffa000', points: '#ffe14d' }[d.kind];
    g.shadowColor = col; g.shadowBlur = 30 + pulse * 30; g.fillStyle = '#fff';
    rr(x - size / 2 - 26, y - size / 2 - 26, size + 52, size + 52, 18); g.fill(); g.shadowBlur = 0;
    g.strokeStyle = col; g.lineWidth = 8; rr(x - size / 2 - 26, y - size / 2 - 26, size + 52, size + 52, 18); g.stroke();
    TagFX.drawMarker(g, view.tag.drone_tag, x - size / 2, y - size / 2, size);   // keep the white margin clean so phones can read it
    text('★ SHOOT FOR ' + { shield: 'A SHIELD', overcharge: 'OVERCHARGE', points: '+80 POINTS' }[d.kind] + ' ★', x, y - size / 2 - 48, 22, col, 'center', 900, col);
    g.fillStyle = 'rgba(255,255,255,.15)'; g.fillRect(x - size / 2, y + size / 2 + 36, size, 7);
    g.fillStyle = col; g.fillRect(x - size / 2, y + size / 2 + 36, size * Math.min(1, left / 9), 7);
  }

  function results(t) {
    const tg = view.tag, ro = tg.roster.slice().sort((a, b) => b.score - a.score);
    title(W / 2, 70, 48);
    if (tg.style === 1) {
      const a = tg.team_score.A, b = tg.team_score.B, win = a === b ? null : a > b ? 'A' : 'B';
      text(win ? TEAM[win].name + ' WINS' : 'DRAW', W / 2, 140, 44, win ? TEAM[win].col : '#fff', 'center', 900, win ? TEAM[win].col : '#00e5ff');
      text(`${a} – ${b}`, W / 2, 190, 30, '#fff', 'center', 900);
    }
    const pod = [ro[1], ro[0], ro[2]], hs = [170, 240, 120], cols = ['#c0c8d4', '#ffd54d', '#e08a4f'];
    pod.forEach((r, i) => {
      if (!r) return;
      const x = W / 2 + (i - 1) * 240, h = hs[i], top = 600 - h, rise = Math.min(1, (t - burst) * 1.5);
      const hh = h * rise;
      glowRect(x - 100, 600 - hh, 200, hh, 12, cols[i], 'rgba(10,18,32,.85)', 2);
      text(['2', '1', '3'][i], x, 600 - hh + 40, 46, cols[i], 'center', 900, cols[i]);
      text(r.name, x, top - 70, 28, r.color, 'center', 900, r.color);
      text(`${r.score} pts · ${r.kills || 0} tag${r.kills === 1 ? '' : 's'}`, x, top - 36, 17, '#cfe6f2', 'center', 700);
      text(r.acc == null ? '' : `${r.acc}% accuracy`, x, top - 14, 14, '#9fb8c8', 'center', 600);
    });
    ro.slice(3).forEach((r, i) => text(`${i + 4}. ${r.name} – ${r.score}`, W / 2, 630 + i * 22, 16, '#9fb8c8', 'center', 700));
  }

  function frame() {
    raf = requestAnimationFrame(frame);
    if (!view || !view.tag) return;
    const t = now(), tg = view.tag, stage = view.phase === 'over' ? 'over' : tg.stage || 'lobby';
    if (stage !== lastStage) { lastStage = stage; burst = t; }
    g.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
    backdrop(t);
    if (stage === 'lobby') lobby(t);
    else if (stage === 'countdown') countdown(t);
    else if (stage === 'play') playScreen(t);
    else results(t);
  }
  function size() { const d = Math.min(2, devicePixelRatio || 1); canvas.width = innerWidth * d; canvas.height = innerHeight * d; }

  window.TagTV = {
    start(c) {
      canvas = c; g = canvas.getContext('2d'); size(); addEventListener('resize', size);
      feed = []; banners = []; flashes = {}; lastStage = '';
      raf = requestAnimationFrame(frame);
    },
    view(v) {
      view = v; gotAt = now();
      if (v.join_url && v.join_url !== qrUrl) { qrUrl = v.join_url; qr = new Image(); qr.src = '/api/game/qr.svg?' + Date.now(); }
    },
    event(ev) {
      if (!view) return;
      const ro = view.tag.roster, col = id => (ro.find(r => r.id === id) || {}).color || '#fff', t = now();
      if (ev.type === 'tag_hit') {
        flashes[ev.to] = t;
        feed.push({ t, by: ev.by_name, to: ev.to_name, byCol: col(ev.by), toCol: col(ev.to), ko: ev.ko });
        if (ev.ko) { banners.push({ t, text: `${ev.by_name}  ⚡  ${ev.to_name}` }); TagFX.sfx.ko(); } else TagFX.sfx.hit();
      } else if (ev.type === 'tag_fx') {
        if (ev.kind === 'drone') TagFX.sfx.bonus();
        else if (ev.kind === 'drone_hit') { const n = (ro.find(r => r.id === ev.by) || {}).name || ''; banners.push({ t, text: `${n} GRABBED THE ${String(ev.bonus).toUpperCase()}` }); TagFX.sfx.bonus(); }
        else if (ev.kind === 'go') TagFX.sfx.beep(true);
      }
    },
    stop() { cancelAnimationFrame(raf); raf = 0; view = null; removeEventListener('resize', size); },
  };
})();
