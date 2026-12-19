// Neon Tag shared bits: the square tags players wear (ArUco "MIP 36h12" markers, read by the bundled
// js-aruco2 detector) and the synthesised sound effects. Used by the phone, the TV and the print page.
(function () {
  'use strict';
  let dict = null;
  function bits(id) {
    dict = dict || new AR.Dictionary('ARUCO_MIP_36h12');
    const code = dict.codeList[id], n = dict.markSize - 2;   // 6x6 data cells inside a black border
    const out = [];
    for (let y = 0; y < n; y++) { const row = []; for (let x = 0; x < n; x++) row.push(code[y * n + x] === '1'); out.push(row); }
    return out;
  }
  // the marker itself: 8x8 cells (black border + 6x6 data). Keep a white margin of at least one cell around it.
  function drawMarker(ctx, id, x, y, size) {
    const b = bits(id), c = size / 8;
    ctx.fillStyle = '#000'; ctx.fillRect(x, y, size, size);
    ctx.fillStyle = '#fff';
    for (let r = 0; r < 6; r++) for (let k = 0; k < 6; k++) if (b[r][k]) ctx.fillRect(Math.floor(x + (k + 1) * c), Math.floor(y + (r + 1) * c), Math.ceil(c), Math.ceil(c));
  }
  function markerSVG(id) {
    const b = bits(id);
    let s = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" shape-rendering="crispEdges"><rect width="10" height="10" fill="#fff"/><rect x="1" y="1" width="8" height="8" fill="#000"/>';
    for (let r = 0; r < 6; r++) for (let k = 0; k < 6; k++) if (b[r][k]) s += `<rect x="${k + 2}" y="${r + 2}" width="1" height="1" fill="#fff"/>`;
    return s + '</svg>';
  }

  // ------------------------------------------------------------------ sound
  let ac = null, master = null, noiseBuf = null;
  function ctx() {
    if (!ac) {
      ac = new (window.AudioContext || window.webkitAudioContext)();
      master = ac.createDynamicsCompressor(); master.threshold.value = -14; master.ratio.value = 6;
      const g = ac.createGain(); g.gain.value = 0.9; master.connect(g); g.connect(ac.destination);
      noiseBuf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
      const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (ac.state === 'suspended') ac.resume();
    return ac;
  }
  // iPhones only play sound after a tap: call this from a tap handler once
  function unlock() {
    try { const a = ctx(), s = a.createBufferSource(); s.buffer = a.createBuffer(1, 1, 22050); s.connect(a.destination); s.start(0); } catch (e) {}
  }
  function env(g, t, a, peak, d) { g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + a); g.gain.exponentialRampToValueAtTime(0.0001, t + a + d); }
  function tone(type, f0, f1, dur, vol, when, filt) {
    const a = ctx(), t = a.currentTime + (when || 0), o = a.createOscillator(), g = a.createGain();
    o.type = type; o.frequency.setValueAtTime(f0, t); if (f1) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    env(g, t, 0.004, vol, dur);
    let node = o;
    if (filt) { const f = a.createBiquadFilter(); f.type = filt[0]; f.frequency.value = filt[1]; f.Q.value = filt[2] || 1; o.connect(f); node = f; }
    node.connect(g); g.connect(master); o.start(t); o.stop(t + dur + 0.05);
  }
  function noise(dur, vol, type, freq, q, when, f1) {
    const a = ctx(), t = a.currentTime + (when || 0), s = a.createBufferSource(), f = a.createBiquadFilter(), g = a.createGain();
    s.buffer = noiseBuf; s.playbackRate.value = 0.7 + Math.random() * 0.6;
    f.type = type; f.frequency.setValueAtTime(freq, t); if (f1) f.frequency.exponentialRampToValueAtTime(f1, t + dur); f.Q.value = q || 1;
    env(g, t, 0.003, vol, dur); s.connect(f); f.connect(g); g.connect(master); s.start(t, Math.random() * 0.5); s.stop(t + dur + 0.05);
  }
  const SFX = {
    // a pistol shot: a sharp bright crack, a short body, a low thump, a bit of room, then the slide's clack
    gun() {
      try {
        noise(0.055, 0.95, 'highpass', 1800, 0.7);
        noise(0.13, 0.6, 'bandpass', 1000, 0.9, 0, 300);
        tone('sine', 150, 45, 0.16, 0.55);
        noise(0.38, 0.13, 'lowpass', 2600, 0.7, 0.015, 500);
        noise(0.025, 0.22, 'bandpass', 3600, 4, 0.055);
        tone('square', 2300, 1700, 0.018, 0.05, 0.075, ['highpass', 1500, 1]);
      } catch (e) {}
    },
    // a bright zap: two detuned sweeping oscillators through a resonant filter, plus a crack of noise
    laser(power) {
      try {
        const p = power || 1, base = 1700 + Math.random() * 500;
        tone('sawtooth', base, 140, 0.2, 0.22 * p, 0, ['bandpass', 1400, 1.4]);
        tone('square', base * 1.51, 220, 0.16, 0.08 * p, 0, ['lowpass', 3200, 2]);
        tone('sine', 120, 50, 0.12, 0.35 * p);
        noise(0.07, 0.25 * p, 'highpass', 2500, 0.7);
      } catch (e) {}
    },
    hit() { try { tone('sine', 1320, 0, 0.09, 0.28); tone('sine', 1980, 0, 0.12, 0.2, 0.05); tone('triangle', 2640, 0, 0.08, 0.1, 0.09); } catch (e) {} },
    ko() {
      try {
        [523, 659, 784, 1046].forEach((f, i) => tone('triangle', f, 0, 0.25, 0.18, i * 0.07));
        noise(0.6, 0.2, 'bandpass', 600, 0.8, 0, 6000); tone('sawtooth', 90, 40, 0.5, 0.2);
      } catch (e) {}
    },
    damage() { try { tone('sine', 160, 45, 0.3, 0.55); noise(0.25, 0.45, 'lowpass', 1800, 0.7, 0, 200); tone('square', 70, 50, 0.18, 0.12, 0, ['lowpass', 400]); } catch (e) {} },
    down() { try { tone('sawtooth', 440, 55, 1.1, 0.25, 0, ['lowpass', 1400, 4]); noise(0.9, 0.25, 'lowpass', 3000, 1, 0, 120); } catch (e) {} },
    empty() { try { noise(0.03, 0.3, 'bandpass', 3200, 4); tone('square', 900, 0, 0.03, 0.05); } catch (e) {} },
    reload() {
      try {
        noise(0.05, 0.35, 'bandpass', 2600, 5); noise(0.05, 0.35, 'bandpass', 1800, 5, 0.32);
        tone('sine', 300, 1300, 0.45, 0.08, 0.05); noise(0.06, 0.4, 'bandpass', 3800, 6, 0.6);
      } catch (e) {}
    },
    respawn() { try { [392, 523, 659, 784].forEach((f, i) => tone('sine', f, 0, 0.3, 0.14, i * 0.08)); noise(0.5, 0.12, 'highpass', 4000, 0.5); } catch (e) {} },
    bonus() { try { [784, 988, 1175, 1568].forEach((f, i) => tone('triangle', f, 0, 0.22, 0.16, i * 0.06)); } catch (e) {} },
    beep(hi) { try { tone('square', hi ? 1320 : 660, 0, hi ? 0.4 : 0.15, 0.14, 0, ['lowpass', 3000]); } catch (e) {} },
    lock() { try { tone('sine', 2400, 0, 0.035, 0.05); } catch (e) {} },
  };
  window.TagFX = { bits, drawMarker, markerSVG, unlock, sfx: SFX };
})();
