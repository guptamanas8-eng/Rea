// Procedural toot sounds, shared by the TV (Toot Boat) and the phone controllers.
// A real one is a buzzing flap: a train of pulses whose rate wobbles and drifts, coloured by a couple
// of body resonances, with breathy noise, stutters and sometimes a wet sputter at the end. Each call
// builds a fresh random variation, so no two sound alike. window.Toot.play(power 0..1, voice 0..7).
// Players' own voices are three recorded toots (web/sfx/): player 1 gets the first, 2 the second, 3 the
// third, then it repeats. How hard the toot is sets how much of it plays, how loud and how deep it is.
// The synth fills in until the recordings have loaded.
(function () {
  'use strict';
  const SR = 22050;
  let ac = null;
  const SAMPLES = ['/sfx/fart_big.mp3', '/sfx/fart_squeak.mp3', '/sfx/fart_muffled.mp3'], bufs = [];
  let loading = false;
  function loadSamples() {
    if (loading) return; loading = true;
    const a = context();
    SAMPLES.forEach((u, i) => fetch(u).then(r => r.arrayBuffer())
      .then(d => new Promise((res, rej) => a.decodeAudioData(d, res, rej))).then(b => { bufs[i] = b; }).catch(() => {}));
  }
  function playSample(power, voice, mega) {
    const buf = bufs[((voice || 0) % SAMPLES.length + SAMPLES.length) % SAMPLES.length];
    if (!buf) return false;
    const a = context(), t0 = a.currentTime, R = Math.random;
    const rate = mega ? 0.82 : (1.2 - 0.32 * power) * (0.95 + R() * 0.1);     // soft: shorter and higher, hard: deep
    const short = buf.duration < 1;
    const len = buf.duration * (mega ? 1 : Math.max(short ? 0.55 : 0.28, 0.25 + 0.75 * power)) / rate;
    const src = a.createBufferSource(), g = a.createGain();
    src.buffer = buf; src.playbackRate.value = rate;
    const vol = mega ? 1 : 0.35 + 0.65 * power;
    g.gain.setValueAtTime(vol, t0); g.gain.setValueAtTime(vol, t0 + Math.max(0.01, len - 0.07)); g.gain.linearRampToValueAtTime(0.0001, t0 + len);
    src.connect(g); g.connect(a.destination); src.start(t0); src.stop(t0 + len + 0.02);
    if (mega) {   // a second, lower copy under it for the big rumble
      const s2 = a.createBufferSource(), g2 = a.createGain(), lp = a.createBiquadFilter();
      s2.buffer = buf; s2.playbackRate.value = 0.6; lp.type = 'lowpass'; lp.frequency.value = 400; g2.gain.value = 0.7;
      s2.connect(lp); lp.connect(g2); g2.connect(a.destination); s2.start(t0); s2.stop(t0 + buf.duration / 0.6);
    }
    return true;
  }

  function context() {
    if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)();
    if (ac.state === 'suspended') ac.resume();
    return ac;
  }

  // two-pole resonator (a formant), returns a per-sample filter function
  function resonator(freq, bw) {
    const r = Math.exp(-Math.PI * bw / SR), a1 = 2 * r * Math.cos(2 * Math.PI * freq / SR), a2 = -r * r, g = (1 - r * r) * 0.5;
    let y1 = 0, y2 = 0;
    return x => { const y = g * x + a1 * y1 + a2 * y2; y2 = y1; y1 = y; return y; };
  }

  function synth(power, voice, force) {
    const R = Math.random;
    const kinds = power < 0.35 ? ['squeak', 'classic', 'puff'] : power > 0.75 ? ['rumble', 'classic', 'wet', 'trumpet', 'brass'] : ['classic', 'wet', 'squeak', 'trumpet', 'brass'];
    const kind = force || kinds[Math.floor(R() * kinds.length)];
    const dur = kind === 'mega' ? 1.7 + R() * 0.4 : Math.min(2.2, (kind === 'puff' ? 0.18 : kind === 'squeak' ? 0.25 : 0.35) + power * (kind === 'rumble' || kind === 'brass' ? 1.5 : 1.0) + R() * 0.25);
    const n = Math.floor(dur * SR), out = new Float32Array(n);
    // base buzz rate: low rumbles to high squeaks, nudged per player so voices differ
    // 'brass' and 'mega' are the long, buzzy, rippling cartoon kind: a steady low buzz full of harmonics
    const base = { rumble: 38 + R() * 22, classic: 70 + R() * 50, wet: 55 + R() * 35, squeak: 170 + R() * 120, trumpet: 85 + R() * 45, puff: 110 + R() * 60,
      brass: 95 + R() * 45, mega: 62 + R() * 18 }[kind] * (1 + (voice % 4) * 0.06);
    // flutter: the flap rattling open and shut many times a second (the "brrrrap")
    const flut = { rumble: 0.45, classic: 0.25, wet: 0.3, brass: 0.35, mega: 0.5, trumpet: 0.1 }[kind] || 0, ff = 18 + R() * 14;
    const f1 = resonator(140 + R() * 120, 90 + R() * 60), f2 = resonator(420 + R() * 380, 160 + R() * 140), f3 = resonator(1300 + R() * 900, 500);
    const nf = resonator(300 + R() * 500, 600);
    const wob = [R() * 6, 3 + R() * 6, 9 + R() * 14], wobA = [0.12 + R() * 0.12, 0.06 + R() * 0.08, 0.03 + R() * 0.05], ph = [R() * 6, R() * 6, R() * 6];
    // stutters: short gaps where the flap closes (lots for wet ones)
    const gaps = [];
    const gapCount = kind === 'wet' ? 3 + Math.floor(R() * 5) : kind === 'puff' || kind === 'mega' ? 0 : Math.floor(R() * 3);
    for (let i = 0; i < gapCount; i++) { const s = (0.15 + R() * 0.75) * n; gaps.push([s, s + (0.012 + R() * 0.035) * SR]); }
    const breath = kind === 'puff' ? 0.9 : kind === 'wet' ? 0.35 : 0.12;
    let phase = 0, brown = 0, period = 0, pulse = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SR, k = i / n;
      // pitch drifts down as pressure drops; trumpets rise at the very end
      let f = base * (1.15 - 0.35 * k) * (1 + wobA[0] * Math.sin(2 * Math.PI * wob[0] * t + ph[0]) + wobA[1] * Math.sin(2 * Math.PI * wob[1] * t + ph[1]) + wobA[2] * Math.sin(2 * Math.PI * wob[2] * t + ph[2]));
      if (kind === 'trumpet' && k > 0.8) f *= 1 + (k - 0.8) * 3;
      phase += f / SR;
      if (phase >= 1) { phase -= 1; period = SR / f * (0.92 + R() * 0.16); pulse = 1 * (0.75 + R() * 0.5); }   // each flap a bit irregular
      // the flap excitation: a sharp click that decays within the period
      const ex = pulse; pulse *= 0.72;
      brown = brown * 0.985 + (R() * 2 - 1) * 0.15;
      const noise = nf(brown) * breath * (kind === 'wet' ? (0.5 + 0.5 * Math.sin(t * 60 + R())) : 1);
      let s = f1(ex) * 1.0 + f2(ex) * (kind === 'brass' || kind === 'mega' ? 0.9 : 0.55) + f3(ex) * (kind === 'brass' || kind === 'mega' ? 0.3 : 0.12) + noise * 2.2;
      if (kind === 'mega' && t < 0.16) {
        // the opening POP: a low thump and a burst of air
        const e = Math.exp(-t * 28);
        s += Math.sin(2 * Math.PI * (48 + 40 * e) * t) * e * 3 + (R() * 2 - 1) * e * 1.6;
      }
      // envelope: quick start, wobbly sustain, tail-off; wet ones end in a sputter
      let env = Math.min(1, t / 0.012) * (k < 0.85 ? 1 : (1 - k) / 0.15) * (0.75 + 0.25 * Math.sin(2 * Math.PI * (2 + wob[0]) * t));
      env *= 1 - flut * (0.5 + 0.5 * Math.sin(2 * Math.PI * ff * (1 - 0.3 * k) * t));
      if ((kind === 'wet' || kind === 'mega') && k > 0.75 && Math.sin(t * 2 * Math.PI * (35 + R() * 4)) < -0.2) env *= 0.15;
      for (const [a, b] of gaps) if (i > a && i < b) env *= 0.05;
      out[i] = s * env;
    }
    // soft saturation for that flappy rasp, then normalise
    let peak = 0;
    for (let i = 0; i < n; i++) { out[i] = Math.tanh(out[i] * 3); peak = Math.max(peak, Math.abs(out[i])); }
    const g = (0.55 + power * 0.4) / (peak || 1);
    for (let i = 0; i < n; i++) out[i] *= g;
    return { data: out, kind, dur };
  }

  window.Toot = {
    // the MEGA TOOT: a pop, then a long rippling blast that sputters out
    mega(voice) { return this.play(1, voice, 'mega'); },
    play(power, voice, force) {
      try {
        loadSamples();
        if (playSample(Math.max(0, Math.min(1, power)), voice, force === 'mega')) return 'voice';
        const a = context(), s = synth(Math.max(0, Math.min(1, power)), voice || 0, force);
        const buf = a.createBuffer(1, s.data.length, SR);
        buf.getChannelData(0).set(s.data);
        const src = a.createBufferSource(), gain = a.createGain();
        src.buffer = buf; src.playbackRate.value = force ? 1 : 0.92 + Math.random() * 0.16; gain.gain.value = force ? 1 : 0.9;
        src.connect(gain); gain.connect(a.destination); src.start();
        return s.kind;
      } catch (e) { return null; }   // no audio on this device
    },
    unlock() { try { context(); loadSamples(); } catch (e) {} },
    _synth: synth,
  };
})();
