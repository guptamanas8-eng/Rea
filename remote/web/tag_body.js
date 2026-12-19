// Neon Tag: finding real people in the camera and telling who is who.
// MediaPipe's pose model (downloaded once by the host phone, served from /mp/) finds up to 4 bodies per
// frame. Each player scans their outfit with the selfie camera in the lobby; that gives a small colour
// histogram of their top, which every other phone compares against the body under its crosshair.
(function () {
  'use strict';
  let lm = null, state = 'idle', err = '', lastTs = 0, loading = null;
  const samp = document.createElement('canvas'), sctx = samp.getContext('2d', { willReadFrequently: true });
  // landmark indexes: 0 nose, 11/12 shoulders, 13/14 elbows, 15/16 wrists, 23/24 hips, 25/26 knees, 27/28 ankles
  const BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28]];

  async function waitForFiles(onStatus) {
    for (let i = 0; i < 400; i++) {
      let j = null;
      try { j = await fetch('/api/game/mp', { cache: 'no-store' }).then(r => r.json()); } catch (e) {}
      if (j && j.state === 'ready') return;
      if (j && j.state === 'failed') throw new Error('The host phone could not download the person detector (' + (j.error || 'no internet') + '). Check its internet, then restart the remote.');
      onStatus && onStatus('The host phone is downloading the person detector (first time only, about 25 MB)…');
      await new Promise(r => setTimeout(r, 1500));
    }
    throw new Error('The person detector download is taking too long.');
  }

  function load(onStatus) {
    if (loading) return loading;
    state = 'loading';
    loading = (async () => {
      await waitForFiles(onStatus);
      onStatus && onStatus('Loading the person detector…');
      const vision = await import('/mp/vision_bundle.mjs');
      const files = await vision.FilesetResolver.forVisionTasks(location.origin + '/mp');
      const opts = d => ({ baseOptions: { modelAssetPath: '/mp/pose_landmarker_lite.task', delegate: d }, runningMode: 'VIDEO', numPoses: 4,
        minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5 });
      try { lm = await vision.PoseLandmarker.createFromOptions(files, opts('GPU')); }
      catch (e) { lm = await vision.PoseLandmarker.createFromOptions(files, opts('CPU')); }
      state = 'ready';
    })().catch(e => { state = 'failed'; err = e.message || String(e); loading = null; throw e; });
    return loading;
  }

  // People in the frame, in video pixels: landmarks, a body box and the torso area used for colours.
  function detect(video) {
    if (state !== 'ready' || !video.videoWidth) return [];
    let ts = performance.now(); if (ts <= lastTs) ts = lastTs + 1; lastTs = ts;
    let res;
    try { res = lm.detectForVideo(video, ts); } catch (e) { return []; }
    const vw = video.videoWidth, vh = video.videoHeight, out = [];
    for (const l of res.landmarks || []) {
      const pts = l.map(p => ({ x: p.x * vw, y: p.y * vh, v: p.visibility == null ? 1 : p.visibility }));
      const seen = pts.filter(p => p.v > 0.45);
      const sh = [pts[11], pts[12]];
      if (seen.length < 5 || sh[0].v < 0.4 || sh[1].v < 0.4) continue;
      const sw = Math.hypot(sh[0].x - sh[1].x, sh[0].y - sh[1].y);
      if (sw < 8) continue;
      // the body's core (head, torso, legs; not outstretched arms) is what you have to hit
      const core = pts.filter((p, i) => p.v > 0.45 && (i < 13 || i > 22));
      let x0 = Math.min(...core.map(p => p.x)), x1 = Math.max(...core.map(p => p.x)), y0 = Math.min(...core.map(p => p.y)), y1 = Math.max(...core.map(p => p.y));
      const pad = sw * 0.3; x0 -= pad; x1 += pad; y0 -= sw * 0.55; y1 += sw * 0.15;   // room for the top of the head and loose clothes
      out.push({ pts, sw, box: [Math.max(0, x0), Math.max(0, y0), Math.min(vw, x1), Math.min(vh, y1)], torso: torso(pts, sw, vh) });
    }
    return out;
  }
  function torso(pts, sw, vh) {
    const L = pts[11], R = pts[12];
    const hipsSeen = pts[23].v > 0.4 && pts[24].v > 0.4;
    const down = hipsSeen ? null : sw * 1.0;   // selfies rarely show the hips: take a chest-high band instead
    const HL = hipsSeen ? pts[23] : { x: L.x, y: Math.min(vh, L.y + down) }, HR = hipsSeen ? pts[24] : { x: R.x, y: Math.min(vh, R.y + down) };
    // pull the edges in so arms and background stay out, and skip the neckline
    const shrink = (a, b, f) => ({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f });
    const tl = shrink(L, R, 0.18), tr = shrink(R, L, 0.18), bl = shrink(HL, HR, 0.18), br = shrink(HR, HL, 0.18);
    const top = 0.15, bot = 0.85, lerp = (a, b, f) => ({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f });
    return [lerp(tl, bl, top), lerp(tr, br, top), lerp(tr, br, bot), lerp(tl, bl, bot)];
  }

  // Colour signature of a body's top: 12 hues x dark/bright, plus black, grey, white. Sums to 1.
  const BINS = 27;
  function signature(video, person) {
    const q = person.torso, xs = q.map(p => p.x), ys = q.map(p => p.y);
    const x0 = Math.max(0, Math.floor(Math.min(...xs))), y0 = Math.max(0, Math.floor(Math.min(...ys)));
    const x1 = Math.min(video.videoWidth, Math.ceil(Math.max(...xs))), y1 = Math.min(video.videoHeight, Math.ceil(Math.max(...ys)));
    const w = x1 - x0, h = y1 - y0;
    if (w < 6 || h < 6) return null;
    const k = Math.min(1, 48 / Math.max(w, h)), sw = Math.max(4, Math.round(w * k)), sh = Math.max(4, Math.round(h * k));
    samp.width = sw; samp.height = sh;
    sctx.drawImage(video, x0, y0, w, h, 0, 0, sw, sh);
    const d = sctx.getImageData(0, 0, sw, sh).data, hist = new Float32Array(BINS);
    const poly = q.map(p => [(p.x - x0) * k, (p.y - y0) * k]);
    let n = 0;
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      if (!inside(x + 0.5, y + 0.5, poly)) continue;
      const i = (y * sw + x) * 4, r = d[i] / 255, gg = d[i + 1] / 255, b = d[i + 2] / 255;
      const mx = Math.max(r, gg, b), mn = Math.min(r, gg, b), v = mx, s = mx ? (mx - mn) / mx : 0;
      let bin;
      if (s > 0.28 && v > 0.18) {
        let hue = mx === mn ? 0 : mx === r ? ((gg - b) / (mx - mn)) % 6 : mx === gg ? (b - r) / (mx - mn) + 2 : (r - gg) / (mx - mn) + 4;
        hue = (hue * 60 + 360) % 360;
        bin = Math.floor(hue / 30) % 12 + (v < 0.55 ? 0 : 12);
      } else bin = v < 0.22 ? 24 : (v > 0.72 && s < 0.18) ? 26 : 25;
      hist[bin]++; n++;
    }
    if (n < 12) return null;
    return Array.from(hist, x => x / n);
  }
  function inside(x, y, poly) {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
    }
    return c;
  }
  // Blur neighbouring colours together: two cameras never see a shirt quite the same.
  function soften(h) {
    const o = new Array(BINS).fill(0);
    for (let lvl = 0; lvl < 2; lvl++) for (let i = 0; i < 12; i++) {
      const x = h[lvl * 12 + i] || 0; if (!x) continue;
      o[lvl * 12 + i] += x * 0.5; o[lvl * 12 + (i + 1) % 12] += x * 0.15; o[lvl * 12 + (i + 11) % 12] += x * 0.15; o[(1 - lvl) * 12 + i] += x * 0.2;
    }
    const bk = h[24] || 0, gr = h[25] || 0, wh = h[26] || 0;
    o[24] += bk * 0.7 + gr * 0.15; o[25] += gr * 0.7 + bk * 0.15 + wh * 0.15; o[26] += wh * 0.7 + gr * 0.15;
    for (let i = 0; i < 12; i++) o[i] += bk * 0.3 / 12;        // a very dark colour can read as black
    o[25] += wh * 0.15;
    return o;
  }
  function similarity(a, b) {
    if (!a || !b) return 0;
    const x = soften(a), y = soften(b);
    let s = 0, ta = 0, tb = 0;
    for (let i = 0; i < BINS; i++) { s += Math.min(x[i], y[i]); ta += x[i]; tb += y[i]; }
    return s / Math.max(ta, tb, 1e-6);
  }
  function average(sigs) {
    const ok = sigs.filter(Boolean); if (!ok.length) return null;
    const o = new Array(BINS).fill(0); for (const s of ok) for (let i = 0; i < BINS; i++) o[i] += s[i] / ok.length;
    return o;
  }

  window.TagBody = { load, detect, signature, similarity, average, BONES, get state() { return state; }, get error() { return err; } };
})();
