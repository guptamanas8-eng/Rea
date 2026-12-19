// 3D view for Toot Boat, built with three.js (bundled, MIT). The simulation stays in boat.js; this
// module only draws it: terracotta banks topped with grass and lined with spiky candy rails, a start
// gate, rocks, logs, whirlpools, mushroom bumpers, swinging spiked bars, beans and stars, the round
// inflatable raft with its puffball crew facing out, big toot clouds, rings on the water, and a low
// chase camera that shakes on a MEGA TOOT.
// World (x, y) from the simulation maps to three.js (x, height, y); the river runs toward -z.
import * as THREE from '/vendor/three.module.min.js';

const W = 960, H = 540;
let renderer, scene, camera, st, boatGroup, critters = [], itemMeshes = [], puffMeshes = [], ripples, whirls = [], wakeMeshes = [], megaMeshes = [];
let camHead = 0, camPos = null, lastT = 0;

function rngFrom(seed) { return function () { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

function supported() {
  try { const c = document.createElement('canvas'); return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl'))); }
  catch (e) { return false; }
}

// ------------------------------------------------------------------ land and water
function buildTerrain(course) {
  const step = 40, y0 = 600, y1 = -course.length - 900, rows = Math.ceil((y0 - y1) / step) + 1;
  // cross-section, left bank then right bank: dx from the bank edge, height, kind (grass, wall, bed)
  const cols = [[-1500, 46, 'g'], [-64, 44, 'g'], [-34, 42, 'g'], [-26, 34, 'w'], [-16, -4, 'w'], [6, -16, 'b'],
                [-6, -16, 'b'], [16, -4, 'w'], [26, 34, 'w'], [34, 42, 'g'], [64, 44, 'g'], [1500, 46, 'g']];
  const half = cols.length / 2;
  const pos = [], col = [], idx = [], c = new THREE.Color(), rnd = rngFrom(7);
  for (let r = 0; r < rows; r++) {
    const y = y0 - r * step, cx = course.cx(y), hw = course.width(y) / 2;
    cols.forEach(([dx, h, kind], k) => {
      const x = k < half ? cx - hw + dx : cx + hw + dx;
      pos.push(x, h + (kind === 'g' && Math.abs(dx) > 40 ? (rnd() - 0.5) * 8 : 0), y);
      c.set(kind === 'g' ? '#6cc04a' : kind === 'w' ? '#e07a4f' : '#1565c0');
      if (kind === 'g') c.offsetHSL(0, 0, (rnd() - 0.5) * 0.05);
      col.push(c.r, c.g, c.b);
    });
    if (r > 0) for (let k = 0; k < cols.length - 1; k++) {
      const a = (r - 1) * cols.length + k, b = a + 1, d = r * cols.length + k, e = d + 1;
      idx.push(a, b, d, b, e, d);   // counter-clockwise seen from above, so faces point up
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx); g.computeVertexNormals();
  scene.add(new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true })));

  // water surface: a strip that follows the river
  const wp = [], wi = [];
  for (let r = 0; r < rows; r++) {
    const y = y0 - r * step, cx = course.cx(y), hw = course.width(y) / 2 + 22;
    wp.push(cx - hw, 0, y, cx + hw, 0, y);
    if (r > 0) { const a = (r - 1) * 2; wi.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  }
  const wg = new THREE.BufferGeometry();
  wg.setAttribute('position', new THREE.Float32BufferAttribute(wp, 3)); wg.setIndex(wi); wg.computeVertexNormals();
  scene.add(new THREE.Mesh(wg, new THREE.MeshPhongMaterial({ color: '#1fc8f2', specular: '#ffffff', shininess: 90, transparent: true, opacity: 0.93 })));

  // candy rails along both banks, white spikes pointing into the river
  const segs = [];
  for (let y = y0; y > y1 + step; y -= 36) for (const side of [-1, 1]) {
    const hw = course.width(y) / 2, x = course.cx(y) + side * (hw + 6), y2 = y - 36, x2 = course.cx(y2) + side * (course.width(y2) / 2 + 6);
    segs.push([x, y, x2, y2, side]);
  }
  const rails = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 12, 10), new THREE.MeshLambertMaterial({ color: '#ff3fa4' }), segs.length);
  const spikeGeo = new THREE.ConeGeometry(5, 18, 6); spikeGeo.rotateZ(-Math.PI / 2);   // tip along +x
  const spikes = new THREE.InstancedMesh(spikeGeo, new THREE.MeshLambertMaterial({ color: '#ffffff' }), segs.length);
  const m4 = new THREE.Matrix4(), qq = new THREE.Quaternion(), sv = new THREE.Vector3(), pv = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  segs.forEach(([x, y, x2, y2, side], i) => {
    const len = Math.hypot(x2 - x, y2 - y), ang = Math.atan2(-(y2 - y), x2 - x);
    qq.setFromAxisAngle(up, ang); m4.compose(pv.set((x + x2) / 2, 12, (y + y2) / 2), qq, sv.set(len + 1, 1, 1)); rails.setMatrixAt(i, m4);
    qq.setFromAxisAngle(up, side < 0 ? 0 : Math.PI); m4.compose(pv.set(x - side * 9, 12, y), qq, sv.set(1, 1, 1)); spikes.setMatrixAt(i, m4);
  });
  scene.add(rails, spikes);

  // start gate: two posts and a sign over the river
  const gy = st.gateY, gw = course.width(gy) + 70, gcx = course.cx(gy);
  const postMat = new THREE.MeshLambertMaterial({ color: '#8d5a2b' });
  for (const side of [-1, 1]) { const post = new THREE.Mesh(new THREE.BoxGeometry(14, 150, 14), postMat); post.position.set(gcx + side * gw / 2, 75, gy); scene.add(post); }
  const beam = new THREE.Mesh(new THREE.BoxGeometry(gw + 30, 12, 12), postMat); beam.position.set(gcx, 146, gy); scene.add(beam);
  const sc = document.createElement('canvas'); sc.width = 256; sc.height = 64;
  const sx = sc.getContext('2d'); sx.fillStyle = '#ffd23f'; sx.fillRect(0, 0, 256, 64); sx.strokeStyle = '#c2185b'; sx.lineWidth = 6; sx.strokeRect(3, 3, 250, 58);
  sx.fillStyle = '#c2185b'; sx.font = '900 46px system-ui, sans-serif'; sx.textAlign = 'center'; sx.fillText('START', 128, 50);
  const sign = new THREE.Mesh(new THREE.BoxGeometry(150, 38, 6), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(sc) }));
  sign.position.set(gcx, 120, gy); scene.add(sign);

  // ripples drifting downstream (recycled around the boat each frame)
  ripples = new THREE.InstancedMesh(new THREE.PlaneGeometry(26, 3), new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.35 }), 90);
  ripples.userData.seeds = Array.from({ length: 90 }, () => [rnd(), rnd()]);
  scene.add(ripples);

  // finish line across the river
  const can = document.createElement('canvas'); can.width = 64; can.height = 16;
  const cx2 = can.getContext('2d'); for (let i = 0; i < 16; i++) for (let j = 0; j < 4; j++) { cx2.fillStyle = (i + j) % 2 ? '#fff' : '#222'; cx2.fillRect(i * 4, j * 4, 4, 4); }
  const tex = new THREE.CanvasTexture(can); tex.magFilter = THREE.NearestFilter;
  const fy = -course.length, fw = course.width(fy) + 40;
  const finish = new THREE.Mesh(new THREE.PlaneGeometry(fw, 30), new THREE.MeshBasicMaterial({ map: tex }));
  finish.rotation.x = -Math.PI / 2; finish.position.set(course.cx(fy), 1, fy); scene.add(finish);
  for (const side of [-1, 1]) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(4, 4, 120, 8), new THREE.MeshLambertMaterial({ color: '#eeeeee' }));
    post.position.set(course.cx(fy) + side * (fw / 2 + 10), 60, fy); scene.add(post);
  }
  const banner = new THREE.Mesh(new THREE.BoxGeometry(fw + 20, 22, 4), new THREE.MeshBasicMaterial({ map: tex }));
  banner.position.set(course.cx(fy), 118, fy); scene.add(banner);
}

function buildTrees(course) {
  const rnd = rngFrom(11), spots = [];
  for (let y = 300; y > -course.length - 700; y -= 55) for (const side of [-1, 1]) {
    if (rnd() < 0.35) continue;
    const hw = course.width(y) / 2, x = course.cx(y) + side * (hw + 90 + rnd() * 650);
    spots.push([x, y, rnd(), 0.7 + rnd() * 0.7]);
  }
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
  const trunks = new THREE.InstancedMesh(new THREE.CylinderGeometry(6, 9, 60, 6), new THREE.MeshLambertMaterial({ color: '#6d4c41' }), spots.length);
  const pines = new THREE.InstancedMesh(new THREE.ConeGeometry(42, 120, 7), new THREE.MeshLambertMaterial({ color: '#2e6b2f', flatShading: true }), spots.length);
  const rounds = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(48, 1), new THREE.MeshLambertMaterial({ color: '#4caf3f', flatShading: true }), spots.length);
  let np = 0, nr = 0;
  spots.forEach(([x, y, kind, sc], i) => {
    s.set(sc, sc, sc); m.compose(p.set(x, 40 + 30 * sc, y), q, s); trunks.setMatrixAt(i, m);
    if (kind < 0.5) { m.compose(p.set(x, 40 + 60 * sc + 50 * sc, y), q, s); pines.setMatrixAt(np++, m); }
    else { m.compose(p.set(x, 40 + 60 * sc + 30 * sc, y), q, s); rounds.setMatrixAt(nr++, m); }
  });
  pines.count = np; rounds.count = nr;
  scene.add(trunks, pines, rounds);
}

// ------------------------------------------------------------------ things in the river
function starShape() {
  const sh = new THREE.Shape();
  for (let i = 0; i < 10; i++) { const r = i % 2 ? 7 : 16, a = i * Math.PI / 5; const x = Math.sin(a) * r, y = Math.cos(a) * r; i ? sh.lineTo(x, y) : sh.moveTo(x, y); }
  sh.closePath(); return sh;
}
function buildItems(items) {
  const rockMat = new THREE.MeshLambertMaterial({ color: '#8a8a8a', flatShading: true });
  const logMat = new THREE.MeshLambertMaterial({ color: '#8d5a2b' }), endMat = new THREE.MeshLambertMaterial({ color: '#c9a06e' });
  const beanMat = new THREE.MeshLambertMaterial({ color: '#a8492c' });
  const starMat = new THREE.MeshStandardMaterial({ color: '#ffd600', emissive: '#7a5c00', metalness: 0.3, roughness: 0.4 });
  const starGeo = new THREE.ExtrudeGeometry(starShape(), { depth: 5, bevelEnabled: false });
  const whirlMat = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.4 });
  const stemMat = new THREE.MeshLambertMaterial({ color: '#fff8e7' }), capMat = new THREE.MeshLambertMaterial({ color: '#e53935' });
  const postMat2 = new THREE.MeshLambertMaterial({ color: '#ff8a3d' }), barMat = new THREE.MeshLambertMaterial({ color: '#ff3fa4' }), whiteMat = new THREE.MeshLambertMaterial({ color: '#ffffff' });
  const spikeGeo = new THREE.ConeGeometry(4, 12, 5); spikeGeo.translate(0, 6, 0);
  for (const it of items) {
    let mesh;
    if (it.kind === 'rock') {
      mesh = new THREE.Mesh(new THREE.DodecahedronGeometry(it.r, 0), rockMat);
      mesh.scale.set(1, 0.7, 1); mesh.rotation.set(Math.random(), Math.random(), 0); mesh.position.set(it.x, 2, it.y);
    } else if (it.kind === 'log') {
      mesh = new THREE.Group();
      const body = new THREE.Mesh(new THREE.CylinderGeometry(11, 11, it.len, 10, 1, true), logMat); body.rotation.z = Math.PI / 2; mesh.add(body);
      for (const e of [-1, 1]) { const cap = new THREE.Mesh(new THREE.CircleGeometry(11, 10), endMat); cap.position.x = e * it.len / 2; cap.rotation.y = e * Math.PI / 2; mesh.add(cap); }
      mesh.position.y = 3;
    } else if (it.kind === 'whirl') {
      mesh = new THREE.Group();
      for (let k = 0; k < 3; k++) { const ring = new THREE.Mesh(new THREE.TorusGeometry(it.r * (0.3 + k * 0.3), 2.2, 4, 28, Math.PI * 1.4), whirlMat); ring.rotation.x = -Math.PI / 2; ring.rotation.z = k * 2; mesh.add(ring); }
      mesh.position.set(it.x, 1.5, it.y); whirls.push([mesh, it]);
    } else if (it.kind === 'bean') {
      mesh = new THREE.Group();
      for (const dx of [-7, 7]) { const b = new THREE.Mesh(new THREE.SphereGeometry(7, 10, 8), beanMat); b.scale.set(1, 0.8, 1.6); b.position.x = dx; b.rotation.y = dx * 0.04; mesh.add(b); }
      mesh.position.set(it.x, 8, it.y);
    } else if (it.kind === 'star') {
      mesh = new THREE.Mesh(starGeo, starMat); mesh.position.set(it.x, 24, it.y);
    } else if (it.kind === 'bumper') {
      // a red-capped mushroom sticking out of the water
      mesh = new THREE.Group();
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(it.r * 0.45, it.r * 0.55, 22, 10), stemMat); stem.position.y = 6; mesh.add(stem);
      const cap = new THREE.Mesh(new THREE.SphereGeometry(it.r, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), capMat); cap.position.y = 15; cap.scale.y = 0.75; mesh.add(cap);
      for (let k = 0; k < 6; k++) { const a = k * 1.05, el = k % 2 ? 0.5 : 0.9;
        const dot = new THREE.Mesh(new THREE.SphereGeometry(it.r * 0.16, 6, 5), stemMat);
        dot.position.set(Math.cos(a) * Math.cos(el) * it.r, 15 + Math.sin(el) * it.r * 0.75, Math.sin(a) * Math.cos(el) * it.r); mesh.add(dot); }
      mesh.position.set(it.x, 0, it.y); mesh.userData.cap = cap;
    } else if (it.kind === 'sweeper') {
      // a post at the bank with a spiked pink bar that swings out over the water
      mesh = new THREE.Group();
      const post = new THREE.Mesh(new THREE.CylinderGeometry(11, 13, 46, 10), postMat2); post.position.y = 18; mesh.add(post);
      const arm = new THREE.Group(); arm.position.y = 16; mesh.add(arm);
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(8, 8, it.len, 10), barMat); bar.rotation.z = Math.PI / 2; bar.position.x = it.len / 2; arm.add(bar);
      for (let x = 22; x < it.len; x += 20) for (let k = 0; k < 4; k++) {
        const sp = new THREE.Mesh(spikeGeo, whiteMat), a = k * Math.PI / 2 + (x % 40 ? Math.PI / 4 : 0);
        sp.position.set(x, Math.cos(a) * 7, Math.sin(a) * 7); sp.rotation.x = a; arm.add(sp);
      }
      mesh.position.set(it.px, 0, it.y); mesh.userData.arm = arm;
    }
    scene.add(mesh); itemMeshes.push([mesh, it]);
  }
}

// ------------------------------------------------------------------ boat and crew
function buildBoat(seats) {
  boatGroup = new THREE.Group();
  const R = st.raftR;
  // inflatable tube with a cream stripe, mint floor and yellow grab handles
  const tube = new THREE.Mesh(new THREE.TorusGeometry(R - 9, 11, 10, 32), new THREE.MeshLambertMaterial({ color: '#ff8a3d' }));
  tube.rotation.x = -Math.PI / 2; tube.position.y = 9; boatGroup.add(tube);
  const stripe = new THREE.Mesh(new THREE.TorusGeometry(R - 9, 11.4, 4, 32, Math.PI * 2), new THREE.MeshLambertMaterial({ color: '#ffe9c7' }));
  stripe.rotation.x = -Math.PI / 2; stripe.scale.z = 0.18; stripe.position.y = 9; boatGroup.add(stripe);
  const floor = new THREE.Mesh(new THREE.CylinderGeometry(R - 14, R - 14, 4, 28), new THREE.MeshLambertMaterial({ color: '#7fd8be' }));
  floor.position.y = 3; boatGroup.add(floor);
  const handleMat = new THREE.MeshLambertMaterial({ color: '#ffd23f' });
  for (let k = 0; k < 8; k++) { const a = k / 8 * Math.PI * 2 + Math.PI / 8, h = new THREE.Mesh(new THREE.SphereGeometry(5.5, 8, 6), handleMat);
    h.position.set(Math.sin(a) * (R + 1), 11, -Math.cos(a) * (R + 1)); boatGroup.add(h); }
  scene.add(boatGroup);
  // puffballs sit on the rim facing out, one per seat, in each player's colour
  const eyeMat = new THREE.MeshBasicMaterial({ color: '#ffffff' }), pupilMat = new THREE.MeshBasicMaterial({ color: '#111111' });
  critters = seats.map(s => {
    const g = new THREE.Group(), r = seats.length === 4 ? 15 : 17;
    const mat = new THREE.MeshLambertMaterial({ color: s.color });
    const body = new THREE.Mesh(new THREE.SphereGeometry(r, 18, 14), mat); g.add(body);
    const tuft = new THREE.Mesh(new THREE.ConeGeometry(r * 0.35, r * 0.6, 6), mat); tuft.position.y = r * 1.05; tuft.rotation.z = 0.3; g.add(tuft);
    for (const ex of [-0.38, 0.38]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(r * 0.3, 10, 8), eyeMat); eye.position.set(ex * r, r * 0.3, -r * 0.82); g.add(eye);
      const pupil = new THREE.Mesh(new THREE.SphereGeometry(r * 0.14, 8, 6), pupilMat); pupil.position.set(ex * r, r * 0.32, -r * 1.06); g.add(pupil);
    }
    for (const fx of [-0.6, 0.6]) { const foot = new THREE.Mesh(new THREE.SphereGeometry(r * 0.28, 8, 6), mat); foot.scale.set(1, 0.6, 1.4); foot.position.set(fx * r, -r * 0.8, -r * 0.5); g.add(foot); }
    g.position.set(s.x, 18 + r * 0.9, s.y);
    g.rotation.y = -s.ang;   // eyes look out over the water
    boatGroup.add(g);
    return { g, body, r, s };
  });
  // toot clouds: chunky, bright, slightly glowing blobs
  const blob = new THREE.IcosahedronGeometry(1, 2);   // round, puffy clouds
  for (let i = 0; i < 140; i++) {
    const p = new THREE.Mesh(blob, new THREE.MeshLambertMaterial({ color: '#8fe03a', emissive: '#3d7a00', transparent: true, opacity: 0.85, depthWrite: false }));
    p.visible = false; p.rotation.set(Math.random() * 6, Math.random() * 6, 0); scene.add(p); puffMeshes.push(p);
  }
  // rings on the water and the MEGA TOOT shock ring
  const ringGeo = new THREE.RingGeometry(0.86, 1, 40); ringGeo.rotateX(-Math.PI / 2);
  for (let i = 0; i < 12; i++) { const m = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.6, depthWrite: false })); m.visible = false; scene.add(m); wakeMeshes.push(m); }
  for (let i = 0; i < 3; i++) { const m = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: '#d4ff3a', transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide })); m.visible = false; scene.add(m); megaMeshes.push(m); }
}

// ------------------------------------------------------------------ per frame
function wrapAngle(a) { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; }
function render(time) {
  const dt = Math.min(0.1, Math.max(0, time - lastT)); lastT = time;
  const b = st.boat, bob = Math.sin(time * 2.2) * 1.5;
  boatGroup.position.set(b.x, bob, b.y);
  boatGroup.rotation.set(Math.sin(time * 1.7) * 0.03, -b.a, Math.sin(time * 1.3) * 0.03);
  for (const c of critters) {
    const puff = c.s.puff > 0 ? 1 + c.s.puff * 0.9 : 1;
    c.g.scale.set(puff, 1 + (puff - 1) * 0.4, puff);
    c.g.position.y = 18 + c.r * 0.9 + (c.s.puff > 0 ? c.s.puff * 22 : Math.sin(time * 5 + c.s.x) * 0.8);   // hop on a toot
    c.g.rotation.x = c.s.puff > 0 ? -c.s.puff * 0.6 : 0;                                                     // lean out
  }
  for (const [m, it] of itemMeshes) {
    if (it.kind === 'log') { m.position.x = it.x; m.position.z = it.y; m.rotation.y = -it.a; }
    else if (it.kind === 'bean') { m.visible = !it.got; m.position.y = 8 + Math.sin(time * 3 + it.x) * 3; m.rotation.y = time; }
    else if (it.kind === 'star') { m.visible = !it.got; m.rotation.y = time * 2; m.position.y = 24 + Math.sin(time * 2 + it.x) * 4; }
    else if (it.kind === 'sweeper') m.userData.arm.rotation.y = -it.a;
    else if (it.kind === 'bumper') { const sq = 1 + Math.sin(it.hit * 30) * it.hit * 0.9; m.userData.cap.scale.set(sq, 0.75 / sq, sq); }
  }
  for (const [m, it] of whirls) m.rotation.y = -time * 2.5 * it.dir;
  // toot clouds
  puffMeshes.forEach((m, i) => {
    const p = st.puffs[st.puffs.length - 1 - i];
    if (!p) { m.visible = false; return; }
    const k = p.t / p.life, grow = Math.min(1, p.t * 6);   // pops out, swells, fades
    m.visible = true; const sc = p.r * 0.62 * (0.5 + grow * 0.5) * (1 + p.t * 0.45);
    m.scale.set(sc, sc * 0.85, sc); m.position.set(p.x, 14 + p.t * (20 + 26 * (p.pow == null ? 0.6 : p.pow)), p.y);
    // fade out anything drifting into the camera so the raft stays visible
    const near = Math.min(1, Math.max(0, (m.position.distanceTo(camera.position) - 120) / 160));
    m.material.opacity = 0.9 * (1 - k * k) * near;
    // soft toots are small yellow puffs, hard ones big lime clouds
    const pw = p.pow == null ? 0.6 : p.pow;
    if (p.col) { m.material.color.set('#d4ff3a'); m.material.emissive.set('#5a7a00'); }
    else { m.material.color.setRGB(1 - 0.42 * pw, 0.9 + 0.04 * pw, 0.3 - 0.1 * pw); m.material.emissive.setRGB(0.35 - 0.2 * pw, 0.33 + 0.05 * pw, 0); }
  });
  wakeMeshes.forEach((m, i) => {
    const w = st.wakes[st.wakes.length - 1 - i];
    if (!w) { m.visible = false; return; }
    const k = w.t / 1.8, r = st.raftR + 8 + k * (80 + w.big * 70);
    m.visible = true; m.scale.set(r, 1, r); m.position.set(w.x, 0.8, w.y); m.material.opacity = 0.65 * (1 - k);
  });
  megaMeshes.forEach((m, i) => {
    const g = st.fx.megas[i];
    if (!g) { m.visible = false; return; }
    const k = g.t / 0.9, r = 50 + k * 300;
    m.visible = true; m.scale.set(r, 1, r); m.position.set(g.x, 10 + k * 20, g.y); m.material.opacity = 0.95 * (1 - k);
  });
  // ripples near the boat, flowing downstream
  const mtx = new THREE.Matrix4(), q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0)), one = new THREE.Vector3(1, 1, 1), v = new THREE.Vector3();
  ripples.userData.seeds.forEach(([u, w], i) => {
    const span = 1400, y = b.y - 1000 + ((w * span + time * 30) % span);
    const hw = st.course.width(y) / 2 - 10, x = st.course.cx(y) - hw + u * hw * 2;
    mtx.compose(v.set(x, 0.6, y), q, one); ripples.setMatrixAt(i, mtx);
  });
  ripples.instanceMatrix.needsUpdate = true;
  // chase camera: behind and above, turning smoothly with the boat
  camHead += wrapAngle(b.a - camHead) * Math.min(1, dt * 2.2);
  const fx = Math.sin(camHead), fz = -Math.cos(camHead);
  const want = new THREE.Vector3(b.x - fx * 300, 330, b.y - fz * 300);   // high and behind: the raft small, the river wide
  if (!camPos) camPos = want.clone(); else camPos.lerp(want, Math.min(1, dt * 3));
  const shk = st.fx.shake * 22;
  camera.position.set(camPos.x + (Math.random() - 0.5) * shk, camPos.y + (Math.random() - 0.5) * shk, camPos.z);
  camera.fov = 52 + st.fx.flash * 10; camera.updateProjectionMatrix();   // a punch-in kick on a MEGA TOOT
  camera.lookAt(b.x + fx * 170, 0, b.y + fz * 170);
  renderer.render(scene, camera);
}

window.Boat3D = {
  supported,
  init(container, before, state) {
    st = state;
    renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(1); renderer.setSize(W, H, false);
    Object.assign(renderer.domElement.style, { position: 'fixed', inset: '0', width: '100vw', height: '100vh' });
    container.insertBefore(renderer.domElement, before);
    scene = new THREE.Scene();
    scene.background = new THREE.Color('#8fd3ff');
    scene.fog = new THREE.Fog('#8fd3ff', 900, 2600);
    camera = new THREE.PerspectiveCamera(55, W / H, 5, 3200);
    scene.add(new THREE.HemisphereLight('#e6f6ff', '#4f7f35', 0.95));
    const sun = new THREE.DirectionalLight('#ffffff', 1.0); sun.position.set(400, 700, 300); scene.add(sun);
    critters = []; itemMeshes = []; puffMeshes = []; whirls = []; wakeMeshes = []; megaMeshes = []; camPos = null; camHead = state.boat.a; lastT = 0;
    buildTerrain(state.course); buildTrees(state.course); buildItems(state.items); buildBoat(state.seats);
  },
  render(time) { render(time); },
  // screen position (in the 960x540 overlay) of a world point at a height
  project(x, y, h) {
    const v = new THREE.Vector3(x, h || 0, y).project(camera);
    return v.z < 1 ? [(v.x + 1) / 2 * W, (1 - v.y) / 2 * H] : null;
  },
  dispose() {
    if (!renderer) return;
    renderer.domElement.remove();
    scene.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) [].concat(o.material).forEach(m => { if (m.map) m.map.dispose(); m.dispose(); }); });
    renderer.dispose(); renderer = null;
  },
};
