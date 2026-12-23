import * as C from './core.js';
import * as S from './storage.js';
import * as M from './media.js';
import { Engine, BLENDS, curveTable } from './engine.js';
import { exportVideo, exportSize, saveToGallery } from './export.js';

const $ = s => document.querySelector(s);
const { evalProp, clamp } = C;
function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e[k] = v; else if (k in e && k !== 'list') e[k] = v; else e.setAttribute(k, v);
  }
  e.append(...kids.flat().filter(x => x != null && x !== false));
  return e;
}
const btn = (label, onclick, attrs = {}) => h('button', { type: 'button', onclick, ...attrs }, label);
let toastTimer;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 3000); }

let project, selId = null, time = 0, playing = false, tab = null, zoom = 60, penMask = null, picking = null, previewShort = 540;
const history = new C.History();
const engine = new Engine($('#preview'));
const pool = new M.VideoPool();
const LABEL = 92;
const sel = () => project.layers.find(l => l.id === selId) || null;
const local = () => time - sel().start;
const total = () => C.duration(project);

// ---------- сохранение и история ----------
let saveTimer, dirty = false;
async function flush() {
  clearTimeout(saveTimer);
  if (!dirty) return;
  dirty = false;
  try { await S.saveProject(structuredClone(project)); $('#status').textContent = 'Сохранено'; }
  catch (e) { dirty = true; $('#status').textContent = 'Не сохранено!'; toast('Ошибка сохранения: ' + (e?.message || 'нет места')); }
}
function scheduleSave() { dirty = true; project.updated = Date.now(); $('#status').textContent = '…'; clearTimeout(saveTimer); saveTimer = setTimeout(flush, 600); }
document.addEventListener('visibilitychange', () => { if (document.hidden) { stop(); flush(); } });
const snapshot = () => JSON.stringify({ ...project, updated: 0 });
function commit(panel = true) {
  stop();
  if (history.push(snapshot())) scheduleSave();
  refresh(panel);
}
function restore(state) {
  if (!state) return;
  stop(); project = JSON.parse(state);
  if (!sel()) selId = null;
  penMask = null; scheduleSave(); fitScreen(); refresh();
}
function refresh(panel = true) {
  engine.prune(project);
  time = clamp(time, 0, total());
  $('#pname').textContent = project.name;
  $('#btnUndo').disabled = history.i <= 0;
  $('#btnRedo').disabled = history.i >= history.stack.length - 1;
  for (const id of ['#btnSplit', '#btnDup', '#btnDel']) $(id).disabled = !sel();
  drawTimeline();
  if (panel) drawPanel();
  requestRender();
}

// ---------- превью ----------
function fitScreen() {
  const stage = $('#stage'), r = project.width / project.height;
  let w = stage.clientWidth - 8, ht = w / r;
  if (ht > stage.clientHeight - 8) { ht = stage.clientHeight - 8; w = ht * r; }
  Object.assign($('#screen').style, { width: w + 'px', height: ht + 'px', left: (stage.clientWidth - w) / 2 + 'px', top: (stage.clientHeight - ht) / 2 + 'px' });
  const o = $('#overlay'), d = devicePixelRatio || 1;
  o.width = Math.max(1, w * d); o.height = Math.max(1, ht * d);
  const k = previewShort / Math.min(project.width, project.height);
  engine.resize(Math.round(project.width * k), Math.round(project.height * k));
  requestRender();
}
new ResizeObserver(() => project && fitScreen()).observe($('#stage'));
engine.onRestore = () => requestRender();

let queued = false;
function requestRender() { if (!queued) { queued = true; requestAnimationFrame(renderNow); } }

function previewSource(layer) {
  if (layer.type === 'image') { const a = M.assets.get(layer.asset); return a && { el: a.bitmap, version: layer.asset }; }
  const v = pool.get(layer);
  if (!v) return null;
  const st = M.videoTime(layer, time, v);
  if (playing) return v.readyState >= 2 ? { el: v, version: null } : null;
  const key = layer.asset + '@' + Math.round(st * 30), hit = M.frameCache.get(key);
  if (hit) return { el: hit, version: key };
  if (!v.onseeked) v.onseeked = v.onloadeddata = () => {
    if (!v.seeking) { M.frameCache.put(layer.asset + '@' + Math.round(v.currentTime * 30), v).catch(() => {}); requestRender(); }
  };
  if (!v.seeking && Math.abs(v.currentTime - st) > 0.012) v.currentTime = st;
  return v.readyState >= 2 ? { el: v, version: null } : null;
}

function renderNow() {
  queued = false;
  if (!project) return;
  try { engine.render(project, Math.min(time, Math.max(0, total() - 0.001)), previewSource); }
  catch (e) { console.error(e); toast('Ошибка рендера: ' + e.message); }
  drawOverlay();
  const fmt = s => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`;
  $('#time').textContent = `${fmt(time)} / ${fmt(total())}`;
  const ph = $('#playhead');
  if (ph) ph.style.left = LABEL + time * zoom + 'px';
}

function contentSize(l) {
  const r = engine.rasters.get(l.id);
  if (r) return [r.canvas.lw, r.canvas.lh];
  const m = project.assets[l.asset];
  if (m?.w) { const k = Math.min(project.width / m.w, project.height / m.h); return [m.w * k, m.h * k]; }
  return l.type === 'null' ? [120, 120] : null;
}

function drawOverlay() {
  const c = $('#overlay'), x = c.getContext('2d'), l = sel();
  x.clearRect(0, 0, c.width, c.height);
  if (!l || playing || l.type === 'audio' || l.type === 'adjust' || !engine.visible(l, time)) return;
  const size = contentSize(l);
  if (!size) return;
  const k = c.width / project.width, m = C.fullMatrix(project, l, time);
  const scr = (px, py) => { const [a, b] = C.apply(m, px, py); return [(a + project.width / 2) * k, (b + project.height / 2) * k]; };
  const [w, ht] = size;
  x.lineWidth = 2; x.strokeStyle = '#7c5cff'; x.beginPath();
  [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([i, j], n) => x[n ? 'lineTo' : 'moveTo'](...scr(i * w / 2, j * ht / 2)));
  x.closePath(); x.stroke();
  if (penMask) {
    const mk = l.masks.find(q => q.id === penMask);
    if (!mk) return;
    x.fillStyle = '#ffc24b'; x.strokeStyle = '#ffc24b'; x.beginPath();
    mk.points.forEach((p, i) => x[i ? 'lineTo' : 'moveTo'](...scr(...maskToLayer(mk, p))));
    if (mk.points.length > 2) x.closePath();
    x.stroke();
    for (const p of mk.points) { x.beginPath(); x.arc(...scr(...maskToLayer(mk, p)), 7, 0, 7); x.fill(); }
  }
}
const maskTrs = mk => { const v = n => evalProp(mk.props[n], local()); return C.trs(v('x'), v('y'), v('rotation'), Math.max(0.001, v('scale') / 100)); };
const maskToLayer = (mk, p) => C.apply(maskTrs(mk), p.x, p.y);

// ---------- жесты на превью ----------
const pointers = new Map();
let gesture = null;
const toProject = e => {
  const r = $('#overlay').getBoundingClientRect();
  return [(e.clientX - r.left) / r.width * project.width - project.width / 2, (e.clientY - r.top) / r.height * project.height - project.height / 2];
};
function hitLayer([px, py]) {
  for (let i = project.layers.length - 1; i >= 0; i--) {
    const l = project.layers[i];
    if (!engine.visible(l, time) || l.type === 'audio' || l.type === 'adjust') continue;
    const s = contentSize(l);
    if (!s) continue;
    const [x, y] = C.apply(C.invert(C.fullMatrix(project, l, time)), px, py);
    if (Math.abs(x) <= s[0] / 2 && Math.abs(y) <= s[1] / 2) return l;
  }
  return null;
}
function startGesture() {
  const l = sel(), pts = [...pointers.values()];
  if (!l || !engine.visible(l, time)) return { pts, moved: false };
  const t = local(), v = n => evalProp(l.props[n], t);
  const par = l.parent && project.layers.find(q => q.id === l.parent);
  return { pts, l, moved: false, x: v('x'), y: v('y'), s: v('scale'), r: v('rotation'), inv: par ? C.invert(C.worldMatrix(project, par, time)) : [1, 0, 0, 1, 0, 0] };
}
$('#screen').onpointerdown = e => {
  if (e.target !== $('#overlay')) return;
  e.target.setPointerCapture(e.pointerId);
  stop();
  const p = toProject(e);
  if (picking) return pickColor(e);
  pointers.set(e.pointerId, { p, start: p });
  const l = sel();
  if (penMask && l) {
    const mk = l.masks.find(q => q.id === penMask);
    const q = C.apply(C.invert(maskTrs(mk)), ...C.apply(C.invert(C.fullMatrix(project, l, time)), ...p));
    const radius = 24 * project.width / $('#overlay').clientWidth;
    let i = mk.points.findIndex(pt => Math.hypot(...C.apply(C.fullMatrix(project, l, time), ...maskToLayer(mk, pt)).map((v, n) => v - p[n])) < radius);
    if (i < 0) { mk.points.push({ x: q[0], y: q[1] }); i = mk.points.length - 1; }
    gesture = { pen: mk, i };
    return requestRender();
  }
  gesture = startGesture();
};
$('#screen').onpointermove = e => {
  const pt = pointers.get(e.pointerId);
  if (!pt || !gesture) return;
  pt.p = toProject(e);
  const l = sel();
  if (gesture.pen) {
    const q = C.apply(C.invert(maskTrs(gesture.pen)), ...C.apply(C.invert(C.fullMatrix(project, l, time)), ...pt.p));
    gesture.pen.points[gesture.i] = { x: q[0], y: q[1] };
    return requestRender();
  }
  const all = [...pointers.values()];
  if (!gesture.l) return;
  const t = local(), set = (n, v) => C.setValue(l.props[n], t, Math.round(v * 10) / 10);
  if (all.length >= 2) {
    const [a, b] = all, d0 = [b.start[0] - a.start[0], b.start[1] - a.start[1]], d1 = [b.p[0] - a.p[0], b.p[1] - a.p[1]];
    set('scale', gesture.s * Math.hypot(...d1) / Math.max(1, Math.hypot(...d0)));
    set('rotation', gesture.r + (Math.atan2(d1[1], d1[0]) - Math.atan2(d0[1], d0[0])) * 180 / Math.PI);
  } else {
    const dx = pt.p[0] - pt.start[0], dy = pt.p[1] - pt.start[1];
    if (!gesture.moved && Math.hypot(dx, dy) < project.width * 0.015) return;
    const [a, b, c, d] = gesture.inv;
    set('x', gesture.x + a * dx + c * dy); set('y', gesture.y + b * dx + d * dy);
  }
  gesture.moved = true;
  requestRender(); syncProps();
};
$('#screen').onpointerup = $('#screen').onpointercancel = e => {
  const pt = pointers.get(e.pointerId);
  if (!pt) return;
  pointers.delete(e.pointerId);
  if (!gesture) return;
  if (gesture.pen) { gesture = null; return commit(); }
  if (pointers.size) { for (const q of pointers.values()) q.start = q.p; gesture = { ...startGesture(), moved: true }; return; }
  const moved = gesture.moved;
  gesture = null;
  if (moved) return commit();
  const hit = hitLayer(pt.p);
  select(hit?.id || null);
};
function pickColor(e) {
  const fx = picking, gl = engine.gl, r = $('#overlay').getBoundingClientRect();
  picking = null; fx.on = false;
  engine.render(project, time, previewSource);
  const px = new Uint8Array(4);
  gl.readPixels(clamp(Math.floor((e.clientX - r.left) / r.width * engine.w), 0, engine.w - 1), clamp(Math.floor((1 - (e.clientY - r.top) / r.height) * engine.h), 0, engine.h - 1), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  fx.color = '#' + [...px.slice(0, 3)].map(v => v.toString(16).padStart(2, '0')).join('');
  fx.on = true;
  commit(); toast('Цвет выбран: ' + fx.color);
}

// ---------- воспроизведение ----------
let audioNodes = [], clock0 = 0, from = 0, raf = 0;
async function play() {
  if (!total()) return toast('Сначала добавьте слой');
  if (time >= total() - 0.02) time = 0;
  const ctx = M.audioCtx();
  await ctx.resume();
  playing = true; from = time; clock0 = ctx.currentTime + 0.08;
  audioNodes = M.scheduleAudio(ctx, project, from, clock0);
  $('#btnPlay').textContent = '⏸';
  tick();
}
function tick() {
  if (!playing) return;
  time = from + Math.max(0, M.audioCtx().currentTime - clock0);
  if (time >= total()) { time = total(); return stop(); }
  for (const l of project.layers) {
    if (l.type !== 'video') continue;
    const v = pool.get(l);
    if (!v) continue;
    if (!engine.visible(l, time)) { if (!v.paused) v.pause(); continue; }
    const want = M.videoTime(l, time, v), rate = clamp(evalProp(l.props.speed, time - l.start), 0.1, 4);
    if (Math.abs(v.playbackRate - rate) > 0.01) v.playbackRate = rate;
    if (v.paused) { v.currentTime = want; v.play().catch(() => {}); }
    else if (Math.abs(v.currentTime - want) > 0.25 && !v.seeking) v.currentTime = want;
  }
  renderNow();
  const tl = $('#timeline'), x = LABEL + time * zoom;
  if (x > tl.scrollLeft + tl.clientWidth - 30 || x < tl.scrollLeft + LABEL) tl.scrollLeft = x - LABEL - 20;
  raf = requestAnimationFrame(tick);
}
function stop() {
  if (!playing) return;
  playing = false; cancelAnimationFrame(raf);
  for (const n of audioNodes) { try { n.stop(); } catch { /* уже остановлен */ } n.disconnect(); }
  pool.pauseAll();
  $('#btnPlay').textContent = '▶';
  requestRender(); syncProps();
}
function seek(t) { stop(); time = clamp(t, 0, total()); requestRender(); syncProps(); }
function select(id) { selId = id; penMask = null; picking = null; refresh(); }

// ---------- Timeline ----------
function snap(t, skipId) {
  const pts = [0, time];
  for (const l of project.layers) if (l.id !== skipId) pts.push(l.start, l.start + l.duration);
  for (const p of pts) if (Math.abs(p - t) < 8 / zoom) return p;
  return Math.round(t * project.fps) / project.fps;
}
function drawTimeline() {
  const inner = $('#tlInner'), width = Math.max($('#timeline').clientWidth - LABEL, (total() + 3) * zoom);
  inner.textContent = '';
  inner.style.width = LABEL + width + 'px';
  const ruler = h('div', { className: 'ruler' }, h('canvas'));
  inner.append(ruler);
  for (const l of [...project.layers].reverse()) {
    const clip = h('div', { className: `clip ${l.type}${l.id === selId ? ' sel' : ''}` });
    clip.dataset.id = l.id;
    Object.assign(clip.style, { left: l.start * zoom + 'px', width: Math.max(6, l.duration * zoom) + 'px' });
    const peaks = M.assets.get(l.asset)?.peaks;
    if (peaks && !l.muted) clip.append(waveform(l, peaks));
    clip.append(h('span', {}, (l.parent ? '↳ ' : '') + l.name));
    for (const t of new Set(C.allProps(l).flatMap(p => p.k.map(k => +k.t.toFixed(2))))) if (t >= 0 && t <= l.duration) clip.append(h('u', { style: `left:${t * zoom}px` }));
    if (l.id === selId) clip.append(h('div', { className: 'handle l' }), h('div', { className: 'handle r' }));
    bindClip(clip, l);
    const toggle = (icon, label, key) => btn(icon, () => { l[key] = !l[key]; commit(); }, { className: 'icon', 'aria-label': label, style: l[key] ? 'opacity:.3' : '' });
    inner.append(h('div', { className: 'row' },
      h('div', { className: 'label' + (l.id === selId ? ' sel' : '') }, h('span', { onclick: () => select(l.id) }, l.name),
        l.type === 'audio' || l.type === 'video' ? toggle('🔊', 'Звук', 'muted') : null, toggle('👁', 'Видимость', 'hidden')),
      h('div', { className: 'lane', style: `width:${width}px` }, clip)));
  }
  if (!project.layers.length) inner.append(h('div', { className: 'empty' }, 'Нажмите «Добавить», чтобы начать монтаж'));
  inner.append(h('div', { id: 'playhead', style: `left:${LABEL + time * zoom}px` }));
  drawRuler();
  const scrub = e => seek((e.clientX - $('#timeline').getBoundingClientRect().left + $('#timeline').scrollLeft - LABEL) / zoom);
  ruler.onpointerdown = e => { ruler.setPointerCapture(e.pointerId); scrub(e); ruler.onpointermove = scrub; };
  ruler.onpointerup = ruler.onpointercancel = () => ruler.onpointermove = null;
}
function drawRuler() {
  const c = $('.ruler canvas'), tl = $('#timeline');
  if (!c) return;
  const d = devicePixelRatio || 1, w = tl.clientWidth;
  c.width = w * d; c.height = 24 * d; c.style.width = w + 'px';
  const x = c.getContext('2d'); x.scale(d, d); x.fillStyle = '#8b90a0'; x.font = '10px sans-serif';
  const step = [0.1, 0.5, 1, 2, 5, 10, 30, 60, 300].find(s => s * zoom >= 44) || 600, sl = tl.scrollLeft;
  for (let i = Math.floor(sl / zoom / step); ; i++) {
    const px = LABEL + i * step * zoom - sl;
    if (px > w) break;
    if (px < LABEL) continue;
    x.fillRect(px, 14, 1, 10); x.fillText(+(i * step).toFixed(1) + 's', px + 3, 12);
  }
}
$('#timeline').addEventListener('scroll', drawRuler, { passive: true });
function waveform(l, peaks) {
  const w = Math.min(4000, Math.max(6, Math.round(l.duration * zoom))), c = h('canvas', { width: w, height: 30, style: 'width:100%;height:100%' });
  const x = c.getContext('2d'); x.fillStyle = 'rgba(255,255,255,.55)';
  for (let i = 0; i < w; i++) {
    const a = Math.floor(C.sourceTime(l, l.duration * i / w) * 100), b = Math.max(a + 1, Math.floor(C.sourceTime(l, l.duration * (i + 1) / w) * 100));
    let m = 0;
    for (let j = a; j < b && j < peaks.length; j++) m = Math.max(m, peaks[j]);
    x.fillRect(i, 30 - m * 28, 1, m * 28);
  }
  return c;
}
M.setOnPeaks(() => project && drawTimeline());

// максимальная длина клипа, ограниченная длиной исходника
function maxDuration(l) {
  const src = project.assets[l.asset]?.duration;
  if (!src || !l.props.speed) return 36000;
  if (!l.props.speed.k.length) return Math.max(0.1, (src - l.inPoint) / l.props.speed.v);
  let lo = 0, hi = src * 10;
  for (let i = 0; i < 25; i++) { const m = (lo + hi) / 2; C.sourceTime(l, m) > src ? hi = m : lo = m; }
  return Math.max(0.1, lo);
}
function trimStart(l, newStart) {
  let d = clamp(newStart - l.start, -l.start, l.duration - 0.1);
  if (l.props.speed) {
    const sp = Math.max(0.1, evalProp(l.props.speed, 0));
    if (d < 0) d = Math.max(d, -l.inPoint / sp);
    l.inPoint = Math.max(0, d >= 0 ? C.sourceTime(l, d) : l.inPoint + d * sp);
  }
  l.start += d; l.duration -= d;
  for (const p of C.allProps(l)) for (const k of p.k) k.t -= d;
}
const trimEnd = (l, end) => l.duration = clamp(end - l.start, 0.1, maxDuration(l));
function bindClip(el, l) {
  el.onpointerdown = e => {
    if (l.id !== selId) return; // невыбранный клип: жест прокручивает шкалу
    e.preventDefault(); stop(); el.setPointerCapture(e.pointerId);
    const x0 = e.clientX, mode = e.target.classList.contains('handle') ? (e.target.classList.contains('l') ? 'l' : 'r') : 'move';
    const orig = structuredClone(l);
    let moved = false;
    el.onpointermove = ev => {
      const d = (ev.clientX - x0) / zoom;
      if (!moved && Math.abs(ev.clientX - x0) < 5) return;
      moved = true;
      Object.assign(l, structuredClone(orig));
      if (mode === 'move') {
        let s = snap(orig.start + d, l.id);
        const end = snap(orig.start + d + l.duration, l.id) - l.duration;
        if (Math.abs(end - orig.start - d) < Math.abs(s - orig.start - d)) s = end;
        l.start = Math.max(0, s);
      } else if (mode === 'l') trimStart(l, snap(orig.start + d, l.id));
      else trimEnd(l, snap(orig.start + orig.duration + d, l.id));
      Object.assign(el.style, { left: l.start * zoom + 'px', width: l.duration * zoom + 'px' });
      requestRender();
    };
    el.onpointerup = el.onpointercancel = () => { el.onpointermove = el.onpointerup = el.onpointercancel = null; if (moved) commit(); };
  };
  el.onclick = () => { if (l.id !== selId) select(l.id); };
}

// ---------- панели ----------
const TITLES = { add: 'Добавить', props: 'Свойства', fx: 'Эффекты', mask: 'Маски и Pen Tool', anim: 'Анимация', layer: 'Слой', graph: 'График и Bezier', project: 'Проект', export: 'Экспорт' };
let syncers = [], graphTarget = null;
function syncProps() { for (const f of syncers) f(); }
function openPanel(name) {
  tab = name; penMask = null; picking = null;
  drawPanel(); requestRender();
}
function drawPanel() {
  syncers = [];
  $('#sheet').hidden = !tab; $('#app').classList.toggle('sheet-open', !!tab);
  for (const b of $('#tabs').children) b.classList.toggle('on', b.dataset.tab === tab);
  if (!tab) return drawTimeline();
  const body = $('#sheetBody'), scroll = body.dataset.tab === tab ? body.scrollTop : 0;
  body.dataset.tab = tab; body.textContent = '';
  $('#sheetTitle').textContent = TITLES[tab];
  const needLayer = !['add', 'project', 'export'].includes(tab);
  if (needLayer && !sel()) {
    body.append(h('p', { className: 'note' }, 'Выберите слой:'), h('div', { className: 'grid' }, project.layers.map(l => btn(l.name, () => select(l.id)))));
    return;
  }
  PANELS[tab](body, sel());
  body.scrollTop = scroll;
  syncProps();
}

// строка параметра с keyframe и графиком
function propRow(label, prop, min, max, step) {
  const l = sel();
  const range = h('input', { type: 'range', min, max, step, 'aria-label': label });
  const num = h('input', { type: 'number', step, 'aria-label': label });
  const key = btn('◆', () => { if (!inClip()) return; C.toggleKey(prop, local()); commit(); }, { 'aria-label': 'Keyframe: ' + label });
  const graph = btn('∿', () => { graphTarget = { prop, label, min, max }; openPanel('graph'); }, { 'aria-label': 'График: ' + label });
  const inClip = () => { const ok = local() >= -0.001 && local() <= l.duration + 0.001; if (!ok) toast('Поставьте курсор внутрь клипа'); return ok; };
  const write = v => {
    if (!isFinite(v) || (prop.k.length && !inClip())) return false;
    if (prop === l.props.speed) v = clamp(v, 0.1, 4);
    C.setValue(prop, local(), v);
    if (prop === l.props.speed) l.duration = Math.min(l.duration, maxDuration(l));
    requestRender(); return true;
  };
  range.oninput = () => { if (write(+range.value)) num.value = range.value; };
  num.onchange = () => { write(+num.value); commit(); };
  range.onchange = () => commit();
  syncers.push(() => {
    const v = +evalProp(prop, local()).toFixed(3);
    if (document.activeElement !== num) { range.value = v; num.value = v; }
    key.className = C.keyAt(prop, local()) >= 0 ? 'has' : '';
    graph.className = prop.k.length ? 'has' : '';
    key.textContent = C.keyAt(prop, local()) >= 0 ? '◆' : '◇';
  });
  return h('div', { className: 'prop' }, h('label', {}, label), range, num, key, graph);
}
const color = (label, obj, k) => h('label', { className: 'row2' }, label, h('input', { type: 'color', value: obj[k], oninput: e => { obj[k] = e.target.value; requestRender(); }, onchange: () => commit(false) }));
const check = (label, value, fn) => h('label', { className: 'row2' }, h('input', { type: 'checkbox', checked: value, onchange: e => { fn(e.target.checked); commit(); } }), label);
const select_ = (label, value, options, fn) => {
  const s = h('select', { 'aria-label': label, onchange: e => fn(e.target.value) }, options.map(([v, t]) => h('option', { value: v }, t)));
  s.value = value;
  return h('label', { className: 'row2' }, label, s);
};
const numField = (label, value, fn, step = 1) => h('label', { className: 'row2' }, label, h('input', { type: 'number', value: +value.toFixed(2), step, style: 'width:100px', onchange: e => { if (isFinite(+e.target.value) && e.target.value !== '') { fn(+e.target.value); commit(); } } }));

function addLayer(layer, message) {
  layer.start = Math.round(time * project.fps) / project.fps;
  project.layers.push(layer);
  selId = layer.id;
  commit();
  if (message) toast(message);
}
function pickFiles(accept, cb) {
  const f = $('#file');
  f.accept = accept; f.value = '';
  f.onchange = () => cb([...f.files]);
  f.click();
}
async function importMedia(files) {
  const target = project;
  for (const file of files) {
    try {
      toast('Импорт: ' + file.name);
      const meta = await M.importFile(file);
      if (project !== target) return;
      project.assets[meta.id] = meta;
      if (meta.type !== 'font') addLayer(C.makeLayer(meta.type, { name: meta.name.slice(0, 40), asset: meta.id, duration: meta.duration || 5 }), 'Добавлено: ' + meta.name);
      else { const l = sel(); if (l?.text) l.text.font = meta.family; commit(); toast('Шрифт добавлен'); }
    } catch (e) { toast(e.message || 'Не удалось импортировать файл'); }
  }
}

const PANELS = {
  add(body) {
    const shape = (kind, name) => btn(name, () => { const l = C.makeLayer('shape', { name }); l.shape.kind = kind; addLayer(l); });
    body.append(h('div', { className: 'grid' },
      btn('🎬 Видео', () => pickFiles('video/*', importMedia)),
      btn('🖼 Фото', () => pickFiles('image/*', importMedia)),
      btn('🎵 Аудио', () => pickFiles('audio/*', importMedia)),
      btn('T Текст', () => addLayer(C.makeLayer('text', { name: 'Текст' }))),
      shape('rect', 'Прямоугольник'), shape('ellipse', 'Эллипс'), shape('star', 'Звезда'), shape('triangle', 'Треугольник'),
      btn('Null-объект', () => addLayer(C.makeLayer('null', { name: 'Null' }))),
      btn('Корр. слой', () => addLayer(C.makeLayer('adjust', { name: 'Коррекция' }), 'Эффекты этого слоя действуют на всё под ним'))));
  },
  props(body, l) {
    if (l.text) {
      const t = l.text, fonts = [['sans-serif', 'Sans'], ['serif', 'Serif'], ['monospace', 'Mono'], ['cursive', 'Cursive'],
        ...Object.values(project.assets).filter(a => a.type === 'font').map(a => [a.family, a.name])];
      body.append(h('textarea', { rows: 2, value: t.content, 'aria-label': 'Текст', oninput: e => { t.content = e.target.value; requestRender(); }, onchange: () => commit(false) }),
        select_('Шрифт', t.font, fonts, v => { t.font = v; commit(); }),
        btn('Загрузить шрифт (TTF/OTF)', () => pickFiles('.ttf,.otf,.woff,.woff2', importMedia)),
        select_('Выравнивание', t.align, [['left', 'Слева'], ['center', 'По центру'], ['right', 'Справа']], v => { t.align = v; commit(); }),
        numField('Кегль', t.size, v => t.size = clamp(v, 8, 600)), check('Жирный', t.bold, v => t.bold = v),
        color('Цвет', t, 'color'), color('Обводка', t, 'stroke'), numField('Толщина обводки', t.strokeWidth, v => t.strokeWidth = clamp(v, 0, 50)));
    }
    if (l.shape) {
      const s = l.shape;
      body.append(color('Заливка', s, 'color'), color('Обводка', s, 'stroke'),
        numField('Толщина обводки', s.strokeWidth, v => s.strokeWidth = clamp(v, 0, 200)),
        numField('Ширина', s.w, v => s.w = clamp(v, 2, 4000)), numField('Высота', s.h, v => s.h = clamp(v, 2, 4000)),
        numField('Скругление', s.radius, v => s.radius = clamp(v, 0, 2000)));
    }
    const names = l.type === 'audio' ? ['volume', 'speed'] : l.type === 'adjust' ? ['opacity']
      : ['x', 'y', 'scale', 'rotation', 'opacity', 'anchorX', 'anchorY', 'speed', 'volume', 'reveal'];
    for (const n of names) if (l.props[n]) body.append(propRow(C.PROP_INFO[n][0], l.props[n], ...C.PROP_INFO[n].slice(1)));
    if (!['audio', 'adjust', 'null'].includes(l.type)) body.append(
      check('Motion Blur (виден при движении слоя)', l.motionBlur, v => l.motionBlur = v),
      select_('Смешивание', l.blend, BLENDS.map(b => [b, b]), v => { l.blend = v; commit(); }));
  },
  fx(body, l) {
    if (l.type === 'audio' || l.type === 'null') return body.append(h('p', { className: 'note' }, 'Для этого слоя визуальных эффектов нет.'));
    body.append(h('div', { className: 'grid' }, Object.entries(C.EFFECTS).map(([type, d]) => btn('+ ' + d.name, () => { l.effects.push(C.makeEffect(type)); commit(); }))));
    l.effects.forEach((fx, i) => {
      const move = d => { const j = i + d; if (j < 0 || j >= l.effects.length) return; [l.effects[i], l.effects[j]] = [l.effects[j], l.effects[i]]; commit(); };
      const card = h('div', { className: 'card' }, h('div', { className: 'head' },
        h('input', { type: 'checkbox', checked: fx.on, 'aria-label': 'Включить эффект', onchange: e => { fx.on = e.target.checked; commit(); } }),
        h('b', {}, C.EFFECTS[fx.type].name), btn('↑', () => move(-1)), btn('↓', () => move(1)), btn('✕', () => { l.effects.splice(i, 1); commit(); }, { 'aria-label': 'Удалить эффект' })));
      for (const [n, d] of Object.entries(C.EFFECTS[fx.type].params)) card.append(propRow(d[0], fx.params[n], d[1], d[2], d[3]));
      if (fx.type === 'chromakey') card.append(color('Ключевой цвет', fx, 'color'), btn('Пипетка: коснитесь фона в превью', () => { picking = fx; toast('Коснитесь цвета в превью'); }));
      if (fx.type === 'curves') card.append(curvesEditor(fx));
      body.append(card);
    });
  },
  mask(body, l) {
    if (['audio', 'null', 'adjust'].includes(l.type)) return body.append(h('p', { className: 'note' }, 'Маски доступны для видео, фото, текста и фигур.'));
    const add = type => {
      const mk = { id: C.uid(), type, points: [], invert: false, curved: false, props: { x: C.P(0), y: C.P(0), scale: C.P(100), rotation: C.P(0), feather: C.P(0) } };
      l.masks.push(mk); commit();
      if (type === 'path') { penMask = mk.id; drawPanel(); requestRender(); toast('Касайтесь превью, чтобы ставить точки'); }
    };
    body.append(h('div', { className: 'grid' }, btn('+ Прямоугольник', () => add('rect')), btn('+ Эллипс', () => add('ellipse')), btn('✒ Pen Tool', () => add('path'))));
    l.masks.forEach((mk, i) => {
      const card = h('div', { className: 'card' }, h('div', { className: 'head' },
        h('b', {}, { rect: 'Прямоугольник', ellipse: 'Эллипс', path: `Контур (${mk.points.length} точек)` }[mk.type]),
        btn('✕', () => { l.masks.splice(i, 1); penMask = null; commit(); }, { 'aria-label': 'Удалить маску' })));
      if (mk.type === 'path') card.append(h('div', { className: 'row2' },
        btn(penMask === mk.id ? 'Готово' : 'Редактировать точки', () => { penMask = penMask === mk.id ? null : mk.id; drawPanel(); requestRender(); }, { className: penMask === mk.id ? 'on' : '' }),
        btn('Убрать последнюю точку', () => { mk.points.pop(); commit(); })), check('Bezier-сглаживание', mk.curved, v => mk.curved = v));
      card.append(check('Инвертировать', mk.invert, v => mk.invert = v),
        propRow('Смещение X', mk.props.x, -1000, 1000, 1), propRow('Смещение Y', mk.props.y, -1000, 1000, 1),
        propRow('Размер %', mk.props.scale, 1, 300, 1), propRow('Поворот °', mk.props.rotation, -360, 360, 1), propRow('Растушёвка', mk.props.feather, 0, 200, 1));
      body.append(card);
    });
  },
  anim(body, l) {
    const preset = (id, name) => btn(name, () => { C.applyPreset(l, id); commit(); toast('Добавлены keyframes: ' + name); });
    body.append(h('p', { className: 'note' }, 'Пресеты создают обычные keyframes — их можно править.'), h('div', { className: 'grid' },
      preset('fadeIn', 'Появление'), preset('fadeOut', 'Исчезание'), preset('slideUp', 'Выезд снизу'), preset('slideLeft', 'Выезд справа'),
      preset('pop', 'Pop'), preset('zoom', 'Медленный зум'), preset('spin', 'Вращение'), l.text ? preset('type', 'Печатная машинка') : null));
    const times = () => [...new Set(C.allProps(l).flatMap(p => p.k.map(k => +(k.t + l.start).toFixed(3))))].sort((a, b) => a - b);
    body.append(h('div', { className: 'row2' },
      btn('◀ Keyframe', () => { const t = times().filter(t => t < time - 0.01).pop(); if (t != null) seek(t); else toast('Раньше keyframes нет'); }),
      btn('Keyframe ▶', () => { const t = times().find(t => t > time + 0.01); if (t != null) seek(t); else toast('Дальше keyframes нет'); }),
      btn('Удалить все keyframes', () => { for (const p of C.allProps(l)) if (p.k.length) { p.v = evalProp(p, local()); p.k = []; } commit(); })));
  },
  graph(body, l) {
    const g = graphTarget;
    if (!g || !C.allProps(l).includes(g.prop)) {
      const found = C.allProps(l).includes(g?.prop);
      if (!found) return body.append(h('p', { className: 'note' }, 'Откройте график кнопкой ∿ рядом с параметром.'), btn('К свойствам', () => openPanel('props')));
    }
    body.append(graphEditor(l, g), propRow(g.label, g.prop, g.min, g.max, 0.01));
  },
  layer(body, l) {
    const i = project.layers.indexOf(l);
    const order = d => { const j = i + d; if (j < 0 || j >= project.layers.length) return; [project.layers[i], project.layers[j]] = [project.layers[j], project.layers[i]]; commit(); };
    body.append(h('label', { className: 'row2' }, 'Имя', h('input', { type: 'text', value: l.name, onchange: e => { l.name = e.target.value.trim() || l.name; commit(); } })),
      numField('Начало, с', l.start, v => l.start = Math.max(0, v), 0.1),
      numField('Длина, с', l.duration, v => l.duration = clamp(v, 0.1, maxDuration(l)), 0.1),
      h('div', { className: 'grid' },
        btn('Обрезать начало', () => { if (time <= l.start || time >= l.start + l.duration) return toast('Курсор должен быть внутри клипа'); trimStart(l, time); commit(); }),
        btn('Обрезать конец', () => { if (time <= l.start || time >= l.start + l.duration) return toast('Курсор должен быть внутри клипа'); trimEnd(l, time); commit(); }),
        btn('Склеить части', () => C.joinLayer(project, l.id) ? commit() : toast('Нет соседней части этого клипа')),
        btn('Встык к предыдущему', () => { const ends = project.layers.filter(q => q !== l && q.start < l.start + 0.001).map(q => q.start + q.duration); if (!ends.length) return toast('Перед клипом ничего нет'); l.start = Math.max(...ends); commit(); }),
        btn('Слой выше', () => order(1)), btn('Слой ниже', () => order(-1))));
    const parents = project.layers.filter(q => q !== l && q.type !== 'audio' && !C.isDescendant(project, q.id, l.id));
    body.append(select_('Родитель', l.parent || '', [['', 'нет'], ...parents.map(q => [q.id, q.name])], v => { C.setParent(project, l, v, time); commit(); }));
    const chosen = new Set([l.id]);
    body.append(h('div', { className: 'card' }, h('b', {}, 'Группировка'),
      project.layers.filter(q => q.type !== 'audio').map(q => h('label', { className: 'row2' }, h('input', { type: 'checkbox', checked: q === l, onchange: e => e.target.checked ? chosen.add(q.id) : chosen.delete(q.id) }), q.name)),
      h('div', { className: 'row2' }, btn('Сгруппировать', () => {
        const items = project.layers.filter(q => chosen.has(q.id) && q.type !== 'audio' && !chosen.has(q.parent));
        if (items.length < 2) return toast('Отметьте минимум два слоя');
        const g = C.makeLayer('null', { name: 'Группа' });
        g.start = Math.min(...items.map(q => q.start));
        g.duration = Math.max(...items.map(q => q.start + q.duration)) - g.start;
        project.layers.push(g);
        for (const q of items) C.setParent(project, q, g.id, time);
        selId = g.id; commit(); toast('Двигайте слой «Группа», чтобы менять всё вместе');
      }), l.type === 'null' ? btn('Разгруппировать', () => { for (const q of project.layers) if (q.parent === l.id) C.setParent(project, q, null, time); commit(); }) : null)));
  },
  async project(body) {
    body.append(h('label', { className: 'row2' }, 'Название', h('input', { type: 'text', value: project.name, onchange: e => { project.name = e.target.value.trim() || project.name; commit(); } })),
      select_('Формат кадра', `${project.width}x${project.height}`, [['1080x1920', '9:16'], ['1920x1080', '16:9'], ['1080x1080', '1:1'], ['1080x1350', '4:5']], v => { [project.width, project.height] = v.split('x').map(Number); commit(); fitScreen(); }),
      select_('FPS проекта', project.fps, [24, 30, 60].map(v => [v, v]), v => { project.fps = +v; commit(); }),
      color('Фон', project, 'bg'),
      select_('Качество превью', previewShort, [[360, '360p'], [540, '540p'], [720, '720p']], v => { previewShort = +v; fitScreen(); }),
      h('div', { className: 'row2' }, btn('+ Новый проект', async () => { await flush(); await open(C.makeProject('Проект ' + new Date().toLocaleDateString('ru'))); dirty = true; await flush(); openPanel('project'); })));
    const list = h('div');
    body.append(h('b', {}, 'Мои проекты'), list);
    await flush();
    for (const p of await S.listProjects()) list.append(h('div', { className: 'row2' },
      btn(`${p.name} · ${new Date(p.updated).toLocaleString('ru')}`, async () => { await flush(); await open(p); openPanel(null); }, { className: p.id === project.id ? 'on' : '', style: 'flex:1;text-align:left' }),
      p.id === project.id ? null : btn('🗑', async () => { if (confirm(`Удалить проект «${p.name}»?`)) { await S.removeProject(p.id); drawPanel(); } }, { 'aria-label': 'Удалить проект' })));
  },
  export(body) { body.append(exportForm); },
};

function graphEditor(l, g) {
  const prop = g.prop, W = 320, H = 200;
  const wrap = h('div'), bez = h('canvas', { className: 'graph', width: W, height: H }), val = h('canvas', { className: 'graph', width: W, height: 110 });
  const segment = () => { const t = local(), k = prop.k; if (k.length < 2) return null; let i = 0; while (i < k.length - 2 && k[i + 1].t <= t) i++; return k[i]; };
  const PAD = 45, sx = v => 20 + v * (W - 40), sy = v => H - PAD - v * (H - PAD * 2);
  const draw = () => {
    const x = bez.getContext('2d'), k = segment();
    x.clearRect(0, 0, W, H); x.strokeStyle = '#2a2e39'; x.lineWidth = 1; x.strokeRect(sx(0), sy(1), sx(1) - sx(0), sy(0) - sy(1));
    x.fillStyle = '#8b90a0'; x.font = '12px sans-serif';
    if (!k) x.fillText('Нужно минимум 2 keyframe: поставьте ◇ в двух местах', 12, H / 2);
    else if (k.e === 'hold') x.fillText('Удержание (без интерполяции)', 70, H / 2);
    else {
      const e = k.e;
      x.strokeStyle = '#7c5cff'; x.lineWidth = 3; x.beginPath(); x.moveTo(sx(0), sy(0)); x.bezierCurveTo(sx(e[0]), sy(e[1]), sx(e[2]), sy(e[3]), sx(1), sy(1)); x.stroke();
      x.lineWidth = 1; x.strokeStyle = x.fillStyle = '#ffc24b';
      for (const [ax, ay, hx, hy] of [[0, 0, e[0], e[1]], [1, 1, e[2], e[3]]]) { x.beginPath(); x.moveTo(sx(ax), sy(ay)); x.lineTo(sx(hx), sy(hy)); x.stroke(); x.beginPath(); x.arc(sx(hx), sy(hy), 9, 0, 7); x.fill(); }
    }
    const y = val.getContext('2d'), n = 160, vals = Array.from({ length: n + 1 }, (_, i) => evalProp(prop, l.duration * i / n));
    const lo = Math.min(...vals), hi = Math.max(...vals), Y = v => 95 - (hi === lo ? 0.5 : (v - lo) / (hi - lo)) * 75;
    y.clearRect(0, 0, W, 110); y.strokeStyle = '#4fd1c5'; y.lineWidth = 2; y.beginPath();
    vals.forEach((v, i) => y.lineTo(10 + i / n * (W - 20), Y(v))); y.stroke();
    y.fillStyle = '#ffc24b'; for (const q of prop.k) y.fillRect(7 + q.t / l.duration * (W - 20), Y(q.v) - 3, 6, 6);
    y.fillStyle = '#ff4d6d'; y.fillRect(10 + clamp(local() / l.duration, 0, 1) * (W - 20), 0, 1, 110);
    y.fillStyle = '#8b90a0'; y.font = '11px sans-serif'; y.fillText(`${g.label}: ${lo.toFixed(2)} … ${hi.toFixed(2)}`, 8, 12);
  };
  let handle = null;
  const at = e => { const r = bez.getBoundingClientRect(); return [((e.clientX - r.left) / r.width * W - 20) / (W - 40), (H - PAD - (e.clientY - r.top) / r.height * H) / (H - PAD * 2)]; };
  bez.onpointerdown = e => {
    const k = segment();
    if (!k || k.e === 'hold') return;
    bez.setPointerCapture(e.pointerId);
    const [x, y] = at(e);
    handle = Math.hypot(x - k.e[0], y - k.e[1]) < Math.hypot(x - k.e[2], y - k.e[3]) ? 0 : 2;
    bez.onpointermove = ev => { const [px, py] = at(ev); k.e[handle] = clamp(px, 0, 1); k.e[handle + 1] = clamp(py, -0.5, 1.5); draw(); requestRender(); };
  };
  bez.onpointerup = bez.onpointercancel = () => { if (bez.onpointermove) { bez.onpointermove = null; commit(); } };
  const preset = (name, e) => btn(name, () => { const k = segment(); if (!k) return toast('Нужно минимум 2 keyframe'); k.e = e === 'hold' ? e : [...e]; commit(); });
  wrap.append(h('p', { className: 'note' }, `Отрезок под курсором · ${g.label}`), bez,
    h('div', { className: 'grid' }, preset('Linear', C.LINEAR), preset('Ease In', [0.42, 0, 1, 1]), preset('Ease Out', [0, 0, 0.58, 1]), preset('Ease In-Out', [0.42, 0, 0.58, 1]), preset('Overshoot', [0.3, 1.5, 0.6, 1]), preset('Hold', 'hold')), val);
  syncers.push(draw);
  return wrap;
}

let curveChannel = 'm';
function curvesEditor(fx) {
  const S_ = 256, c = h('canvas', { className: 'graph', width: S_, height: S_, style: 'max-width:240px' }), wrap = h('div');
  let active = -1;
  const draw = () => {
    const x = c.getContext('2d'), pts = fx.curves[curveChannel], t = curveTable(pts);
    x.clearRect(0, 0, S_, S_); x.strokeStyle = '#2a2e39'; x.lineWidth = 1;
    for (let i = 1; i < 4; i++) { x.strokeRect(i * 64, 0, 0.1, S_); x.strokeRect(0, i * 64, S_, 0.1); }
    x.strokeStyle = { m: '#fff', r: '#ff5c6c', g: '#4fd17a', b: '#5c9bff' }[curveChannel]; x.lineWidth = 2; x.beginPath();
    t.forEach((v, i) => x.lineTo(i, S_ - v * 255)); x.stroke();
    x.fillStyle = '#ffc24b';
    for (const [px, py] of pts) { x.beginPath(); x.arc(px * 255, S_ - py * 255, 7, 0, 7); x.fill(); }
  };
  const at = e => { const r = c.getBoundingClientRect(); return [clamp((e.clientX - r.left) / r.width, 0, 1), clamp(1 - (e.clientY - r.top) / r.height, 0, 1)]; };
  c.onpointerdown = e => {
    c.setPointerCapture(e.pointerId);
    const pts = fx.curves[curveChannel], [x, y] = at(e);
    active = pts.findIndex(p => Math.hypot(p[0] - x, p[1] - y) < 0.09);
    if (active < 0) { pts.push([x, y]); pts.sort((a, b) => a[0] - b[0]); active = pts.findIndex(p => p[0] === x); }
    c.onpointermove = ev => {
      const [nx, ny] = at(ev), last = pts.length - 1;
      pts[active] = [active === 0 ? 0 : active === last ? 1 : clamp(nx, pts[active - 1][0] + 0.01, pts[active + 1][0] - 0.01), ny];
      draw(); requestRender();
    };
    c.onpointermove(e);
  };
  c.onpointerup = c.onpointercancel = () => { c.onpointermove = null; commit(false); };
  wrap.append(h('div', { className: 'row2' }, [['m', 'RGB'], ['r', 'R'], ['g', 'G'], ['b', 'B']].map(([k, n]) => btn(n, () => { curveChannel = k; drawPanel(); }, { className: curveChannel === k ? 'on' : '' })),
    btn('Удалить точку', () => { const p = fx.curves[curveChannel]; if (active > 0 && active < p.length - 1) { p.splice(active, 1); active = -1; commit(); } else toast('Сначала коснитесь средней точки'); }),
    btn('Сброс', () => { fx.curves[curveChannel] = [[0, 0], [1, 1]]; commit(); })), c);
  draw();
  return wrap;
}

// ---------- экспорт ----------
const exportForm = (() => {
  const sel_ = (opts, v) => { const s = h('select', {}, opts.map(([a, b]) => h('option', { value: a }, b))); s.value = v; return s; };
  const quality = sel_([[720, '720p'], [1080, '1080p'], [1440, '1440p'], [2160, '4K']], 1080);
  const fps = sel_([[24, '24'], [30, '30'], [60, '60']], 30);
  const mbps = h('input', { type: 'number', min: 1, max: 100, value: 12, style: 'width:90px' });
  quality.onchange = () => mbps.value = { 720: 8, 1080: 12, 1440: 24, 2160: 45 }[quality.value];
  const bar = h('progress', { max: 1, value: 0, hidden: true }), info = h('p', { className: 'note', id: 'exportInfo' });
  let abort = null, last = null;
  const again = btn('Сохранить ещё раз', async () => { try { toast(await saveToGallery(last.blob, last.name)); } catch (e) { toast('Не сохранено: ' + e.message); } }, { hidden: true });
  const cancel = btn('Отмена', () => abort?.abort(), { hidden: true });
  const start = btn('Экспортировать MP4', async () => {
    stop(); await flush();
    abort = new AbortController();
    const opts = { quality: +quality.value, fps: +fps.value, mbps: clamp(+mbps.value || 12, 1, 100) };
    start.disabled = true; bar.hidden = cancel.hidden = false; again.hidden = true; bar.value = 0;
    // блокируем редактирование на время экспорта
    for (const el of [$('header'), $('#tabs'), $('#transport'), $('#stage'), $('#sheetHead')]) el.inert = true;
    try {
      const r = await exportVideo(project, opts, (p, text) => { bar.value = p; info.textContent = text; }, abort.signal);
      last = { blob: r.blob, name: `${project.name.replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'video'}_${Date.now()}` };
      again.hidden = false;
      let message = `Готово: ${r.width}×${r.height}, ${(r.blob.size / 1048576).toFixed(1)} МБ, ${r.videoCodec.toUpperCase()}${r.audioCodec ? ' + ' + r.audioCodec.toUpperCase() : ''}.`;
      if (r.videoCodec !== 'avc' || (r.audioCodec && r.audioCodec !== 'aac')) message += ' Внимание: на этом устройстве нет H.264/AAC, файл может не открыться в некоторых плеерах.';
      try { message += ' ' + await saveToGallery(r.blob, last.name); } catch (e) { message += ' Не удалось сохранить: ' + e.message; }
      info.textContent = message;
    } catch (e) { info.textContent = e.name === 'AbortError' ? e.message : 'Ошибка: ' + e.message; }
    finally {
      start.disabled = false; bar.hidden = cancel.hidden = true;
      for (const el of [$('header'), $('#tabs'), $('#transport'), $('#stage'), $('#sheetHead')]) el.inert = false;
    }
  }, { className: 'primary', id: 'btnRender' });
  return h('div', {}, h('label', { className: 'row2' }, 'Качество', quality), h('label', { className: 'row2' }, 'FPS', fps), h('label', { className: 'row2' }, 'Битрейт, Мбит/с', mbps),
    h('div', { className: 'row2' }, start, cancel, again), bar, info,
    h('p', { className: 'note' }, '1440p и 4K зависят от аппаратного кодировщика телефона. Не сворачивайте приложение во время экспорта.'));
})();

// ---------- кнопки ----------
$('#btnPlay').onclick = () => playing ? stop() : play();
$('#btnStart').onclick = () => { seek(0); $('#timeline').scrollLeft = 0; };
$('#btnUndo').onclick = () => restore(history.undo());
$('#btnRedo').onclick = () => restore(history.redo());
$('#btnSplit').onclick = () => { const b = C.splitLayer(project, selId, time); if (!b) return toast('Поставьте курсор внутрь клипа'); selId = b.id; commit(); };
$('#btnDup').onclick = () => {
  const l = sel(); if (!l) return;
  const b = structuredClone(l); b.id = C.uid(); b.name = l.name + ' копия';
  project.layers.splice(project.layers.indexOf(l) + 1, 0, b); selId = b.id; commit();
};
$('#btnDel').onclick = () => { if (!sel()) return; C.deleteLayer(project, selId, time); selId = null; penMask = null; commit(); };
$('#btnZoomIn').onclick = () => { zoom = Math.min(400, zoom * 1.5); drawTimeline(); requestRender(); };
$('#btnZoomOut').onclick = () => { zoom = Math.max(4, zoom / 1.5); drawTimeline(); requestRender(); };
$('#btnProject').onclick = () => openPanel('project');
$('#btnExport').onclick = () => openPanel('export');
$('#sheetClose').onclick = () => openPanel(null);
for (const b of $('#tabs').children) b.onclick = () => openPanel(tab === b.dataset.tab ? null : b.dataset.tab);
document.addEventListener('keydown', e => {
  if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
  if (e.code === 'Space') { e.preventDefault(); $('#btnPlay').click(); }
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') restore(e.shiftKey ? history.redo() : history.undo());
});

async function open(p) {
  stop(); pool.dispose(); M.frameCache.clear();
  project = p; selId = null; time = 0; penMask = null;
  const missing = await M.loadProjectAssets(project);
  if (missing.length) toast('Не найдены файлы: ' + missing.join(', '));
  history.reset(snapshot());
  fitScreen(); refresh();
}

(async () => {
  let saved;
  try { saved = (await S.listProjects())[0]; } catch { toast('Хранилище недоступно — проекты не сохранятся'); }
  await open(saved || C.makeProject());
  navigator.storage?.persist?.();
  window.__nge = { get project() { return project; }, get time() { return time; }, seek, engine };
})();
