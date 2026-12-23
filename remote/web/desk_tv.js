/* TV side of the desktop page: shows it in a frame, draws the cursor and turns what the phone sends into
   the mouse and keyboard events a desktop browser would produce. Also keeps the phone's copy of whatever
   the page saves (see desk.py). */
'use strict';
const $ = s => document.querySelector(s);
const cur = $('#cur'), msg = $('#msg');
const REV = 'tvdesk:rev', QUALITY = 'tvdesk:quality';
const FULL = localStorage.getItem(QUALITY) === 'full';
let frame = null, W = null, D = null;              // the page's window and document
const say = (t, ms) => { msg.textContent = t || ''; clearTimeout(say.t); if (ms) say.t = setTimeout(() => msg.textContent = '', ms); };
const tell = ev => fetch('/api/desk/state', { method: 'POST', body: JSON.stringify(ev) }).catch(() => {});
const wait = ms => new Promise(r => setTimeout(r, ms));

// ---------------------------------------------------------------- the phone's copy of what the page saves
const dbNames = new Set(), sent = new Set();
let dirty = false, saveTimer = 0, saving = false, stopped = false;
const touch = () => { dirty = true; if (!saveTimer) saveTimer = setTimeout(save, 1500); };
const asked = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const openDb = (name, v, up) => new Promise((ok, no) => {
  const r = v ? indexedDB.open(name, v) : indexedDB.open(name);
  r.onupgradeneeded = () => up && up(r.result); r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error); r.onblocked = () => no(new Error('storage is busy'));
});

async function pack(v, where, blobs) {
  if (v instanceof Blob || Object.prototype.toString.call(v) === '[object Blob]' || Object.prototype.toString.call(v) === '[object File]') {
    const id = `${where}|${v.size}`;
    blobs.push(id);
    if (!sent.has(id)) {
      const r = await fetch('/api/desk/blob?id=' + encodeURIComponent(id), { method: 'POST', body: v });
      if (!r.ok) throw new Error('file not copied');
      sent.add(id);
    }
    return { $blob: id, type: v.type, name: v.name };
  }
  if (Object.prototype.toString.call(v) === '[object Date]') return { $date: +v };
  if (Array.isArray(v)) return Promise.all(v.map((x, i) => pack(x, where + '/' + i, blobs)));
  if (v && typeof v === 'object') {
    if (ArrayBuffer.isView(v) || Object.prototype.toString.call(v) === '[object ArrayBuffer]') throw new Error('unsupported saved data');
    const o = {}; for (const k of Object.keys(v)) o[k] = await pack(v[k], where + '/' + k, blobs); return o;
  }
  return v;
}
async function unpack(v) {
  if (Array.isArray(v)) return Promise.all(v.map(unpack));
  if (!v || typeof v !== 'object') return v;
  if (v.$blob) {
    const r = await fetch('/api/desk/blob?id=' + encodeURIComponent(v.$blob));
    if (!r.ok) throw new Error('a saved file is missing on the phone');
    const b = await r.blob(); sent.add(v.$blob);
    return v.name ? new File([b], v.name, { type: v.type }) : new Blob([b], { type: v.type });
  }
  if ('$date' in v) return new Date(v.$date);
  const o = {}; for (const k of Object.keys(v)) o[k] = await unpack(v[k]); return o;
}
const ours = k => k.startsWith('tvdesk:');

async function save() {
  clearTimeout(saveTimer); saveTimer = 0;
  if (saving) { saveTimer = setTimeout(save, 1000); return; }
  if (!dirty || stopped) return;
  saving = true; dirty = false;
  try {
    const rev = Math.max(Date.now(), (+localStorage.getItem(REV) || 0) + 1), blobs = [], ls = {}, idb = {};
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (!ours(k)) ls[k] = localStorage.getItem(k); }
    const names = indexedDB.databases ? (await indexedDB.databases()).map(d => d.name) : [...dbNames];
    for (const name of names) {
      const db = await openDb(name);
      try {
        const out = idb[name] = { version: db.version, stores: {} };
        for (const s of db.objectStoreNames) {
          const st = db.transaction(s).objectStore(s), gk = asked(st.getAllKeys()), gv = asked(st.getAll());
          const [keys, vals] = [await gk, await gv];
          out.stores[s] = { keyPath: st.keyPath, auto: st.autoIncrement, rows: [],
            indexes: [...st.indexNames].map(n => { const x = st.index(n); return [n, x.keyPath, x.unique, x.multiEntry]; }) };
          for (let i = 0; i < keys.length; i++) out.stores[s].rows.push([keys[i], await pack(vals[i], `${name}/${s}/${JSON.stringify(keys[i])}`, blobs)]);
        }
      } finally { db.close(); }
    }
    localStorage.setItem(REV, rev);     // first, so work done while this is sent never looks older than the copy
    const r = await fetch('/api/desk/backup', { method: 'POST', body: JSON.stringify({ rev, ls, idb, blobs }) });
    if (!r.ok) throw new Error((await r.json()).error);
    if (save.failed) { save.failed = false; tell({ t: 'saved' }); }
  } catch (e) {
    dirty = true; saveTimer = setTimeout(save, 8000);
    if (!save.failed) { save.failed = true; tell({ t: 'error', msg: 'The copy on this phone could not be updated: ' + e.message }); }
  }
  saving = false;
}

/** Put the phone's copy back when it is newer than what this TV has (new IP address, new TV, reset app). */
async function restore() {
  const r = await fetch('/api/desk/backup');
  if (!r.ok) throw new Error('phone refused');
  const b = await r.json();
  if (!b) { dirty = true; return; }
  if (b.rev <= (+localStorage.getItem(REV) || 0)) { b.blobs.forEach(x => sent.add(x)); dirty = true; return; }
  say('Bringing back your saved work…');
  for (const k of Object.keys(localStorage)) if (!ours(k)) localStorage.removeItem(k);
  for (const [k, v] of Object.entries(b.ls)) localStorage.setItem(k, v);
  for (const [name, d] of Object.entries(b.idb)) {
    await new Promise((ok, no) => { const q = indexedDB.deleteDatabase(name); q.onsuccess = ok; q.onerror = () => no(q.error); q.onblocked = () => no(new Error('storage is busy')); });
    const db = await openDb(name, d.version, x => {
      for (const [s, o] of Object.entries(d.stores)) {
        const st = x.createObjectStore(s, { keyPath: o.keyPath, autoIncrement: o.auto });
        o.indexes.forEach(([n, kp, unique, multiEntry]) => st.createIndex(n, kp, { unique, multiEntry }));
      }
    });
    try {
      for (const [s, o] of Object.entries(d.stores)) for (const [k, v] of o.rows) {
        const val = await unpack(v), st = db.transaction(s, 'readwrite').objectStore(s);
        await asked(o.keyPath === null ? st.put(val, k) : st.put(val));
      }
    } finally { db.close(); }
  }
  localStorage.setItem(REV, b.rev);
}

// ---------------------------------------------------------------- runs inside the page before its own code
let picking = null;
window.deskHook = w => {
  const after = (proto, name, fn) => { const f = proto[name]; proto[name] = function (...a) { const r = f.apply(this, a); try { fn.call(this, a); } catch (e) {} return r; }; };
  for (const m of ['setItem', 'removeItem', 'clear']) after(w.Storage.prototype, m, touch);
  for (const m of ['put', 'add', 'delete', 'clear']) after(w.IDBObjectStore.prototype, m, function (a) {
    const key = m === 'delete' ? a[0] : a[1], pre = `${this.transaction.db.name}/${this.name}/` + (key === undefined ? '' : JSON.stringify(key));
    for (const id of sent) if (id.startsWith(pre)) sent.delete(id);     // a replaced file is copied again
    touch();
  });
  after(w.IDBFactory.prototype, 'open', a => dbNames.add(a[0]));
  if (!FULL) {
    Object.defineProperty(w, 'devicePixelRatio', { get: () => 1 });
    const gc = w.HTMLCanvasElement.prototype.getContext;
    w.HTMLCanvasElement.prototype.getContext = function (t, o) { return gc.call(this, t, /webgl/.test(t) ? { ...o, antialias: false } : o); };
  }
  const pick = w.HTMLInputElement.prototype.click;
  w.HTMLInputElement.prototype.click = function () { this.type === 'file' ? askFiles(this) : pick.call(this); };
  const go = w.HTMLAnchorElement.prototype.click;
  w.HTMLAnchorElement.prototype.click = function () { this.hasAttribute('download') ? download(this) : go.call(this); };
  w.addEventListener('click', e => {
    const a = e.target.closest && e.target.closest('a[href],input[type=file]');
    if (!a) return;
    if (a.type === 'file') { e.preventDefault(); askFiles(a); }
    else if (a.hasAttribute('download')) { e.preventDefault(); download(a); }
  });
  try {
    Object.defineProperty(w.navigator, 'clipboard', { configurable: true, value: {
      writeText: async t => { tell({ t: 'copy', text: String(t) }); }, readText: async () => '' } });
  } catch (e) {}
  w.addEventListener('error', e => { if (e.message) tell({ t: 'error', msg: 'The page reported a problem: ' + e.message }); });
};
function askFiles(input) {
  picking = input;
  say('Choose the files on your phone', 15000);
  tell({ t: 'pick', multiple: input.multiple, accept: input.accept });
}
async function takeFiles(list) {
  const input = picking; picking = null;
  if (!input || !input.isConnected) return say('Press the “add files” button again first', 4000);
  say('Getting the files from your phone…');
  try {
    const dt = new W.DataTransfer();
    for (const f of list) {
      const r = await fetch('/api/desk/file?id=' + f.id);
      if (!r.ok) throw new Error();
      dt.items.add(new W.File([await r.arrayBuffer()], f.name, { type: f.type }));
    }
    input.files = dt.files;
    for (const t of ['input', 'change']) input.dispatchEvent(new W.Event(t, { bubbles: true }));
    say(''); light.wake(2500);
  } catch (e) { say('The files didn’t arrive. Try again.', 5000); }
}
async function download(a) {
  try {
    const b = await (await W.fetch(a.href)).blob();
    const r = await fetch('/api/desk/download?name=' + encodeURIComponent(a.download || 'download'), { method: 'POST', body: b });
    if (!r.ok) throw new Error();
    say('Saved to your phone: ' + (await r.json()).name, 4000);
  } catch (e) { say('The download didn’t work', 4000); }
}

// ---------------------------------------------------------------- cursor
let x = innerWidth / 2, y = innerHeight / 2, sx = x, sy = y, mx = 0, my = 0, moved = true, buttons = 0;
let over = null, chain = [], pressed = null, lastClick = { t: 0, n: 0 }, idle = 0;

/** What is under the cursor: something in our own drop-down menu, else something in the page. */
function hit() {
  const own = document.elementFromPoint(x, y);
  if (own && own.closest('#menu')) return own;
  return D && D.elementFromPoint(x, y);
}
function fire(type, el, o = {}) {
  const w = el.ownerDocument.defaultView, C = /^(pointer|click|contextmenu|auxclick)/.test(type) ? w.PointerEvent : w.MouseEvent;
  return el.dispatchEvent(new C(type, { bubbles: !/enter|leave/.test(type), cancelable: !/enter|leave/.test(type), composed: true, view: w,
    clientX: x, clientY: y, screenX: x, screenY: y, movementX: mx, movementY: my, pointerId: 1, pointerType: 'mouse', isPrimary: true,
    width: 1, height: 1, pressure: buttons ? .5 : 0, button: 0, buttons, ...o }));
}
function lineage(el) { const a = []; for (; el; el = el.parentElement) a.push(el); return a; }
function setOver(el) {
  if (el === over) return;
  const next = lineage(el), old = chain;
  if (over && over.isConnected) for (const p of ['pointer', 'mouse']) fire(p + 'out', over, { relatedTarget: null });
  for (const e of old) if (!next.includes(e)) { e.classList.remove('tvhover'); fire('pointerleave', e); fire('mouseleave', e); }
  over = el; chain = next;
  if (el) for (const p of ['pointer', 'mouse']) fire(p + 'over', el);
  for (const e of [...next].reverse()) if (!old.includes(e)) { if (e.parentElement) e.classList.add('tvhover'); fire('pointerenter', e); fire('mouseenter', e); }
}
function look() {
  const el = over; let k = 'arrow';
  if (el) {
    const c = el.ownerDocument.defaultView.getComputedStyle(el).cursor;
    const isText = el.matches('textarea, input:not([type=button],[type=submit],[type=checkbox],[type=radio],[type=file],[type=range],[type=color])');
    k = c === 'none' ? 'none' : c === 'pointer' || el.closest('#menu') ? 'hand' : c === 'text' || (c === 'auto' && isText) ? 'text' : 'arrow';
  }
  cur.dataset.k = k;
}
let told = 0;
function moveNow(must) {
  // the cursor itself glides every frame; the page only needs to hear about it now and then (3D pages do heavy work each time)
  const now = performance.now();
  if (!moved || (!must && !FULL && !pressed && now - told < 110)) return;
  moved = false; told = now;
  setOver(hit());
  if (over) { fire('pointermove', pressed || over); fire('mousemove', pressed || over); }
  mx = my = 0; look(); light.moved();
}
let lastTick = 0;
function tick(now) {
  requestAnimationFrame(tick);
  const k = 1 - Math.exp(-Math.min(200, now - lastTick) / 18); lastTick = now;   // same glide at any frame rate
  sx += (x - sx) * k; sy += (y - sy) * k;
  if (tick.x !== sx || tick.y !== sy) cur.style.transform = `translate(${tick.x = sx}px,${tick.y = sy}px)`;
  moveNow();
}
function move(dx, dy) {
  const s = innerWidth / 960, nx = Math.max(0, Math.min(innerWidth - 1, x + dx * s)), ny = Math.max(0, Math.min(innerHeight - 1, y + dy * s));
  mx += nx - x; my += ny - y; x = nx; y = ny; moved = true;
  cur.style.opacity = 1; clearTimeout(idle); idle = setTimeout(() => cur.style.opacity = 0, 20000);
}

const FOCUSABLE = 'a[href],button,input,select,textarea,[tabindex],[contenteditable=""],[contenteditable=true],summary';
function focusAt(el) {
  const label = el.closest('label'), f = el.closest(FOCUSABLE) || (label && label.control);
  if (f && !f.disabled) { if (D.activeElement !== f) f.focus({ preventScroll: true }); }
  else if (D.activeElement && D.activeElement !== D.body) D.activeElement.blur();
}
function placeCaret(el) {
  if (!D.caretPositionFromPoint || !isEdit(el) || el.selectionStart == null) return;
  const p = D.caretPositionFromPoint(x, y);
  if (p && p.offsetNode === el) el.setSelectionRange(p.offset, p.offset);
}
function down(button = 0) {
  moved = true; moveNow(true);
  cur.classList.add('down'); cur.style.opacity = 1;
  const el = over; if (!el) return;
  if (!el.closest('#menu')) closeMenu();
  pressed = el; buttons = button === 2 ? 2 : 1;
  const ok = fire('pointerdown', el, { button }), ok2 = !ok || fire('mousedown', el, { button });
  if (ok && ok2 && el.ownerDocument === D) { focusAt(el); placeCaret(el); }
}
function up(button = 0) {
  moveNow(true); cur.classList.remove('down');
  const from = pressed; pressed = null; buttons = 0;
  if (!over || !from) return;
  fire('pointerup', over, { button }); fire('mouseup', over, { button });
  const el = lineage(over).find(e => e === from || e.contains(from));   // dragged off it: no click, like a real mouse
  if (!el || !from.isConnected) return;
  if (button === 2) { fire('contextmenu', el, { button }); return; }
  if (el.closest(':disabled')) return;
  const now = performance.now(); lastClick = { t: now, n: now - lastClick.t < 450 ? lastClick.n + 1 : 1 };
  if (el.closest('#menu')) return choose(el);
  const go = fire('click', el, { detail: lastClick.n });
  if (lastClick.n === 2) fire('dblclick', el, { detail: 2 });
  const sel = el.closest('select'); if (go && sel && !sel.disabled) openMenu(sel);
  report(); light.wake(1500);
}
function scroll(dx, dy) {
  setOver(hit()); if (!over) return;
  const s = innerWidth / 960, w = over.ownerDocument.defaultView; dx *= s; dy *= s;
  if (!over.dispatchEvent(new w.WheelEvent('wheel', { bubbles: true, cancelable: true, composed: true, view: w, clientX: x, clientY: y, deltaX: dx, deltaY: dy }))) return;
  for (const e of lineage(over)) {
    const c = w.getComputedStyle(e), can = (o, a, b) => /auto|scroll/.test(o) && a > b + 1;
    if (can(c.overflowY, e.scrollHeight, e.clientHeight) || can(c.overflowX, e.scrollWidth, e.clientWidth)
        || e === e.ownerDocument.scrollingElement) { e.scrollBy(dx, dy); moved = true; return; }
  }
}

// drop-downs: a browser won't open its own list for a simulated click
let menuFor = null;
function closeMenu() { const m = $('#menu'); if (m) m.remove(); menuFor = null; }
function openMenu(sel) {
  if (menuFor === sel) return closeMenu();
  closeMenu(); menuFor = sel;
  const m = document.createElement('div'), r = sel.getBoundingClientRect(); m.id = 'menu';
  [...sel.options].forEach((o, i) => {
    if (o.hidden) return;
    const d = document.createElement('div'); d.textContent = (i === sel.selectedIndex ? '✓ ' : '') + o.label; d.dataset.i = i;
    if (o.disabled) d.setAttribute('aria-disabled', 'true'); m.append(d);
  });
  document.body.append(m);
  m.style.left = Math.max(8, Math.min(r.left, innerWidth - m.offsetWidth - 8)) + 'px';
  m.style.top = (r.bottom + 6 + m.offsetHeight > innerHeight ? Math.max(8, r.top - m.offsetHeight - 6) : r.bottom + 6) + 'px';
}
function choose(el) {
  const i = +el.dataset.i, sel = menuFor;
  if (!sel || !(i >= 0) || el.hasAttribute('aria-disabled')) return;
  closeMenu(); if (sel.selectedIndex === i) return;
  sel.selectedIndex = i;
  for (const t of ['input', 'change']) sel.dispatchEvent(new W.Event(t, { bubbles: true }));
}

/** The page's ":hover" looks only answer to a real mouse, so repeat those rules for our own class. */
function copyHover(rules, into) {
  for (let i = rules.length - 1; i >= 0; i--) {
    const r = rules[i];
    if (r.selectorText && r.selectorText.includes(':hover')) {
      try { into.insertRule(r.cssText.replace(r.selectorText, r.selectorText.replace(/:hover/g, '.tvhover')), i + 1); } catch (e) {}
    } else if (r.cssRules && r.insertRule && r.cssRules.length) copyHover(r.cssRules, r);
  }
}

// ---------------------------------------------------------------- keyboard
const NOT_TEXT = /^(button|submit|reset|checkbox|radio|file|range|color|image|hidden)$/;
const isEdit = el => !!el && !el.disabled && !el.readOnly && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !NOT_TEXT.test(el.type)) || el.isContentEditable);
const edited = new WeakSet();
function key(type, el, k, o) {
  const code = { Enter: 13, Backspace: 8, Escape: 27, Tab: 9, ' ': 32, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 }[k] || (k.length === 1 ? k.toUpperCase().charCodeAt(0) : 0);
  return el.dispatchEvent(new W.KeyboardEvent(type, { key: k, code: /^[a-z]$/i.test(k) ? 'Key' + k.toUpperCase() : k === ' ' ? 'Space' : k.length === 1 ? '' : k,
    keyCode: code, which: code, bubbles: true, cancelable: true, composed: true, view: W, ...o }));
}
function edit(el, text, inputType) {
  if (el.isContentEditable) return D.execCommand(inputType === 'insertText' ? 'insertText' : inputType === 'insertLineBreak' ? 'insertLineBreak' : 'delete', false, text);
  if (!el.dispatchEvent(new W.InputEvent('beforeinput', { bubbles: true, cancelable: true, data: text || null, inputType }))) return;
  let s = el.selectionStart, e = el.selectionEnd;
  if (s == null) { el.value = text ? el.value + text : el.value.slice(0, -1); }   // e.g. number boxes
  else {
    if (!text && s === e) { if (!s) return; s -= [...el.value.slice(0, s)].pop().length; }
    if (text && el.maxLength >= 0 && el.value.length - (e - s) + text.length > el.maxLength) return;
    el.setRangeText(text, s, e, 'end');
  }
  if (!edited.has(el)) {      // browsers only send "change" for real typing, so send it when leaving the box
    edited.add(el);
    el.addEventListener('blur', () => { edited.delete(el); el.dispatchEvent(new W.Event('change', { bubbles: true })); }, { once: true });
  }
  el.dispatchEvent(new W.InputEvent('input', { bubbles: true, data: text || null, inputType }));
  el.scrollTop = s != null && el.selectionEnd === el.value.length ? el.scrollHeight : el.scrollTop;
}
function arrow(el, k, extend) {
  if (el.selectionStart == null) return;
  const v = el.value; let p = el.selectionEnd;
  if (k === 'ArrowLeft') p = Math.max(0, p - 1); else if (k === 'ArrowRight') p = Math.min(v.length, p + 1);
  else {
    const start = v.lastIndexOf('\n', p - 1) + 1, col = p - start;
    if (k === 'ArrowUp') { if (!start) p = 0; else { const b = v.lastIndexOf('\n', start - 2) + 1; p = Math.min(b + col, start - 1); } }
    else { const n = v.indexOf('\n', p); if (n < 0) p = v.length; else { const e = v.indexOf('\n', n + 1); p = Math.min(n + 1 + col, e < 0 ? v.length : e); } }
  }
  el.setSelectionRange(extend ? el.selectionStart : p, p);
}
function press(k, o = {}) {
  if (!D) return;
  if (k === 'Escape' && menuFor) return closeMenu();
  light.wake(k === 'Enter' ? 900 : k === 'Escape' ? 1500 : 350);
  const at = () => D.activeElement || D.body;
  const go = key('keydown', at(), k, o), el = at();     // the page may move focus on keydown; typing then lands there
  if (go && !o.ctrlKey) {
    if (isEdit(el)) {
      if (k.length === 1 || [...k].length === 1) edit(el, k, 'insertText');
      else if (k === 'Backspace') edit(el, '', 'deleteContentBackward');
      else if (k === 'Enter') {
        if (el.tagName === 'INPUT') { el.dispatchEvent(new W.Event('change', { bubbles: true })); if (el.form) el.form.requestSubmit(); }
        else edit(el, '\n', 'insertLineBreak');
      } else if (k.startsWith('Arrow')) arrow(el, k, o.shiftKey);
    } else if ((k === 'Enter' || k === ' ') && el.matches('button,a[href],summary,input')) el.click();
  }
  key('keyup', at(), k, o);
}
// letters land one after another, so a swiped word still sounds and looks typed
const keys = []; let typing = false;
async function type() {
  if (typing) return; typing = true;
  let from = performance.now();
  while (keys.length) {
    const now = performance.now(), gap = keys.length > 60 ? 4 : 28;
    // on a slow TV one wait can take many letters' time, so type all that are due rather than fall behind
    for (let n = Math.max(1, Math.floor((now - from) / gap)); n > 0 && keys.length; n--) press(...keys.shift());
    from = now;
    if (keys.length) await wait(gap);
  }
  typing = false; report();
}

let lastReport = '';
function report() {
  const e = D && D.activeElement, s = isEdit(e) ? 'text' : '';
  if (s !== lastReport) { lastReport = s; tell({ t: 'focus', text: !!s }); }
}

// ---------------------------------------------------------------- light drawing for weak TVs
/* Lamplight redraws its whole 3D desk 60 times a second. Here it is drawn only while something is happening: at a low
   resolution while things move, then once, sharply and with fresh shadows, when they settle. */
const light = {
  on: false, until: 0, low: .6, sharp: true, busy: false, ms: 0, n: 0,
  async start() {
    for (let i = 0; i < 1200 && !(W.__lamplight && D.body.classList.contains('ready')); i++) await wait(50);
    const L = this.L = W.__lamplight;
    if (!L || !L.gl || !L.res || !L.tick) return;      // some other page: leave it alone
    L.hold = true; this.on = true;
    L.gl.shadowMap.autoUpdate = false; L.gl.shadowMap.needsUpdate = true;
    L.scene.traverse(o => { if (o.isMesh) for (const m of [].concat(o.material)) if (m.clearcoat) m.clearcoat = 0; });
    this.wake(1200);
  },
  wake(ms) { if (!this.on) return; this.until = Math.max(this.until, performance.now() + ms); if (!this.busy) this.run(); },
  moved() {
    if (!this.on || !over || over.id !== 'stage') return;
    const s = this.L.S, book = s.mode === 'shelf' ? cur.dataset.k + D.getElementById('tip').textContent : '';
    if ((s.dark && s.mode !== 'type') || book !== this.book) this.wake(400);     // the torch, or a book sliding out
    this.book = book;
  },
  async run() {
    this.busy = true;
    const next = () => new Promise(r => requestAnimationFrame(r));
    let last = performance.now() - 33;
    try {
      for (;;) {
        const now = performance.now(), more = now < this.until || this.L.S.feeding;
        if (!more) {
          if (now < this.until + 700) { await wait(60); last = performance.now() - 33; continue; }    // still typing? stay light
          this.L.gl.shadowMap.needsUpdate = true; this.L.res(1.25); this.sharp = true;
          await this.L.tick(1 / 30); break;
        }
        if (this.sharp) { this.sharp = false; this.L.res(this.low); }
        if (now - (this.shade || 0) > 1000) { this.shade = now; this.L.gl.shadowMap.needsUpdate = true; }   // shadows trail a little; that's cheap
        await this.L.tick(Math.max(1, Math.min(12, Math.round((now - last) * .03))) / 30);     // catch up in time, draw once
        last = now; await next(); await next();
        const took = performance.now() - now; this.ms = this.ms ? this.ms * .8 + took * .2 : took;
        if (++this.n % 12 === 0) {
          const want = this.ms > 110 ? Math.max(.4, this.low - .1) : this.ms < 40 ? Math.min(1, this.low + .1) : this.low;
          if (want !== this.low) { this.low = want; this.L.res(want); }
          if (this.n % 48 === 12) this.tell();
        }
      }
    } catch (e) { console.error(e); this.on = false; this.L.hold = false; }
    this.busy = false;
    if (this.on && performance.now() < this.until) this.run();
  },
  tell() {
    const g = this.L.gl.getContext(), x = g.getExtension('WEBGL_debug_renderer_info');
    tell({ t: 'speed', ms: Math.round(this.ms), gpu: x ? String(g.getParameter(x.UNMASKED_RENDERER_WEBGL)).slice(0, 80) : '' });
  },
};

// ---------------------------------------------------------------- start
function handle(ev) {
  switch (ev.t) {
    case 'm': move(+ev.x || 0, +ev.y || 0); break;
    case 'down': down(); break;
    case 'up': up(); break;
    case 'click': down(); up(); break;
    case 'right': down(2); up(2); break;
    case 'scroll': scroll(+ev.x || 0, +ev.y || 0); break;
    case 'text': for (const c of String(ev.s)) keys.push([c === '\n' ? 'Enter' : c, {}]); type(); break;
    case 'key': for (let i = 0; i < Math.min(500, ev.n || 1); i++) keys.push([String(ev.k), { ctrlKey: !!ev.ctrl }]); type(); break;
    case 'files': takeFiles(ev.files); break;
    case 'sharp': localStorage.setItem(QUALITY, ev.on ? 'full' : 'fast'); restart(); break;
    case 'reload': restart(); break;
  }
}
async function restart() { while (typing) await wait(50); await save(); stopped = true; location.reload(); }

async function open() {
  for (;;) {
    try { await restore(); break; }
    catch (e) { say('Can’t get your saved work from the phone (' + e.message + '). Trying again…'); await wait(3000); }
  }
  frame = document.createElement('iframe');
  frame.onload = () => {
    W = frame.contentWindow; D = W.document; W.focus();
    for (const s of D.styleSheets) try { copyHover(s.cssRules, s); } catch (e) {}
    D.addEventListener('focusin', () => setTimeout(report)); D.addEventListener('focusout', () => setTimeout(report));
    say(''); tell({ t: 'ready', sharp: FULL }); if (!FULL) light.start();
    moved = true;
    if (dirty) touch();
  };
  frame.src = '/desk/app.html'; frame.allow = 'autoplay';
  document.body.prepend(frame);
}
document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });
addEventListener('pagehide', save);
const es = new EventSource('/api/desk/events');
es.onmessage = m => { const v = JSON.parse(m.data); (v.e || [v]).forEach(ev => { try { handle(ev); } catch (e) { console.error(e); } }); };
es.onerror = () => say('Lost contact with the phone. Reconnecting…');
es.onopen = () => { if (/^Lost/.test(msg.textContent)) say(''); };
requestAnimationFrame(tick); open();
