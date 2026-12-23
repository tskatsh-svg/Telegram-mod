// Модель проекта, keyframes, кривые, трансформации, история. Без DOM.
export const uid = () => Math.random().toString(36).slice(2, 10);
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const P = v => ({ v, k: [] });
export const LINEAR = [0, 0, 1, 1];

export const PROP_INFO = {
  x: ['X', -2000, 2000, 1], y: ['Y', -2000, 2000, 1], scale: ['Масштаб %', 0, 500, 1],
  rotation: ['Поворот °', -720, 720, 1], opacity: ['Прозрачность %', 0, 100, 1],
  anchorX: ['Опорная X', -2000, 2000, 1], anchorY: ['Опорная Y', -2000, 2000, 1],
  speed: ['Скорость ×', 0.1, 4, 0.05], volume: ['Громкость %', 0, 200, 1], reveal: ['Печать текста %', 0, 100, 1],
};

export const EFFECTS = {
  blur: { name: 'Blur', params: { radius: ['Радиус', 0, 100, 1, 12] } },
  glow: { name: 'Glow', params: { radius: ['Радиус', 1, 100, 1, 24], threshold: ['Порог', 0, 1, 0.01, 0.55], intensity: ['Сила', 0, 3, 0.05, 1.2] } },
  rgbsplit: { name: 'RGB Split', params: { amount: ['Смещение', 0, 100, 1, 12], angle: ['Угол °', 0, 360, 1, 0] } },
  chroma_ab: { name: 'Chromatic Aberration', params: { amount: ['Сила', 0, 100, 1, 25] } },
  color: { name: 'Color Correction', params: {
    exposure: ['Экспозиция', -2, 2, 0.05, 0], brightness: ['Яркость', -1, 1, 0.01, 0], contrast: ['Контраст', 0, 2, 0.01, 1],
    saturation: ['Насыщенность', 0, 2, 0.01, 1], temperature: ['Температура', -1, 1, 0.01, 0], tint: ['Оттенок G/M', -1, 1, 0.01, 0], hue: ['Тон °', -180, 180, 1, 0] } },
  curves: { name: 'Curves', params: { mix: ['Сила', 0, 1, 0.01, 1] } },
  chromakey: { name: 'Chroma Key', params: { similarity: ['Допуск', 0, 1, 0.01, 0.25], smoothness: ['Мягкость', 0.01, 0.5, 0.01, 0.1], spill: ['Подавление цвета', 0, 1, 0.01, 0.5] } },
};

export function makeEffect(type) {
  const fx = { id: uid(), type, on: true, params: {} };
  for (const [k, d] of Object.entries(EFFECTS[type].params)) fx.params[k] = P(d[4]);
  if (type === 'chromakey') fx.color = '#00ff00';
  if (type === 'curves') fx.curves = { m: [[0, 0], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] };
  return fx;
}

export function makeLayer(type, o = {}) {
  const l = {
    id: uid(), type, name: o.name || type, start: 0, duration: 5, inPoint: 0, parent: null,
    hidden: false, muted: false, motionBlur: false, blend: 'normal', effects: [], masks: [],
    props: { x: P(0), y: P(0), scale: P(100), rotation: P(0), opacity: P(100), anchorX: P(0), anchorY: P(0) },
  };
  if (type === 'video' || type === 'audio') { l.props.speed = P(1); l.props.volume = P(100); }
  if (type === 'text') { l.text = { content: 'Текст', font: 'sans-serif', size: 120, color: '#ffffff', bold: true, stroke: '#000000', strokeWidth: 0, align: 'center' }; l.props.reveal = P(100); }
  if (type === 'shape') l.shape = { kind: 'rect', w: 500, h: 500, radius: 40, color: '#6c5cff', stroke: '#ffffff', strokeWidth: 0 };
  const { props, ...rest } = o;
  return Object.assign(l, rest);
}

export function makeProject(name = 'Новый проект', width = 1080, height = 1920) {
  return { id: uid(), name, width, height, fps: 30, bg: '#000000', layers: [], assets: {}, updated: Date.now() };
}

export const duration = p => p.layers.reduce((m, l) => Math.max(m, l.start + l.duration), 0);

// Кубическая Bezier (как CSS cubic-bezier): по x найти y
export function bezier([x1, y1, x2, y2], x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const f = (a, b, u) => 3 * a * u * (1 - u) * (1 - u) + 3 * b * u * u * (1 - u) + u * u * u;
  let lo = 0, hi = 1, u = x;
  for (let i = 0; i < 30; i++) {
    u = (lo + hi) / 2;
    if (f(x1, x2, u) < x) lo = u; else hi = u;
  }
  return f(y1, y2, u);
}

export function evalProp(prop, t) {
  const k = prop.k;
  if (!k.length) return prop.v;
  if (t <= k[0].t) return k[0].v;
  if (t >= k[k.length - 1].t) return k[k.length - 1].v;
  let i = 0;
  while (k[i + 1].t <= t) i++;
  const a = k[i], b = k[i + 1];
  if (a.e === 'hold') return a.v;
  return a.v + (b.v - a.v) * bezier(a.e || LINEAR, (t - a.t) / (b.t - a.t));
}

export const keyAt = (prop, t, eps = 0.02) => prop.k.findIndex(k => Math.abs(k.t - t) < eps);
export function addKey(prop, t, v, e = LINEAR) {
  const i = keyAt(prop, t);
  if (i >= 0) prop.k[i].v = v;
  else { prop.k.push({ t, v, e: [...e] }); prop.k.sort((a, b) => a.t - b.t); }
}
export function setValue(prop, t, v) { if (prop.k.length) addKey(prop, t, v); else prop.v = v; }
export function toggleKey(prop, t) {
  const i = keyAt(prop, t);
  if (i < 0) return addKey(prop, t, evalProp(prop, t));
  prop.v = prop.k[i].v; prop.k.splice(i, 1);
}

export function allProps(l) {
  const out = Object.values(l.props);
  for (const fx of l.effects) out.push(...Object.values(fx.params));
  for (const m of l.masks) out.push(...Object.values(m.props));
  return out;
}

// Время источника через интеграл скорости (speed ramp)
export function sourceTime(l, local) {
  const s = l.props.speed;
  if (!s) return local;
  if (!s.k.length) return l.inPoint + local * s.v;
  const n = Math.max(1, Math.ceil(Math.abs(local) * 60)), dt = local / n;
  let acc = l.inPoint;
  for (let i = 0; i < n; i++) acc += evalProp(s, (i + 0.5) * dt) * dt;
  return acc;
}

// Аффинная матрица [a,b,c,d,e,f] как в canvas
export const mul = (m, n) => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
export function invert([a, b, c, d, e, f]) {
  const det = a * d - b * c || 1e-9;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}
export const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
export function trs(x, y, deg, s) {
  const r = deg * Math.PI / 180, c = Math.cos(r) * s, n = Math.sin(r) * s;
  return [c, n, -n, c, x, y];
}
// Мировая матрица слоя в координатах проекта (начало — центр кадра) с учётом родителей
export function worldMatrix(project, layer, time, seen = new Set()) {
  const t = time - layer.start, p = layer.props;
  let m = trs(evalProp(p.x, t), evalProp(p.y, t), evalProp(p.rotation, t), Math.max(1e-4, evalProp(p.scale, t) / 100));
  seen.add(layer.id);
  const par = layer.parent && project.layers.find(l => l.id === layer.parent);
  if (par && !seen.has(par.id)) m = mul(worldMatrix(project, par, time, seen), m);
  return m;
}
export const fullMatrix = (project, layer, time) => mul(worldMatrix(project, layer, time),
  [1, 0, 0, 1, -evalProp(layer.props.anchorX, time - layer.start), -evalProp(layer.props.anchorY, time - layer.start)]);

export function isDescendant(project, id, ancestorId) {
  let l = project.layers.find(x => x.id === id);
  for (let i = 0; l && i < 100; i++) {
    if (l.parent === ancestorId) return true;
    l = project.layers.find(x => x.id === l.parent);
  }
  return false;
}

// Смена родителя без скачка картинки в момент time
export function setParent(project, layer, parentId, time) {
  if (parentId && (parentId === layer.id || isDescendant(project, parentId, layer.id))) return false;
  const t = time - layer.start, before = worldMatrix(project, layer, time);
  layer.parent = parentId || null;
  const par = parentId && project.layers.find(l => l.id === parentId);
  const local = par ? mul(invert(worldMatrix(project, par, time)), before) : before;
  const nx = local[4], ny = local[5];
  const ns = Math.hypot(local[0], local[1]) * 100, nr = Math.atan2(local[1], local[0]) * 180 / Math.PI;
  const shift = (prop, to, factor) => {
    const cur = evalProp(prop, t);
    const f = v => factor ? v * (cur ? to / cur : 1) : v + (to - cur);
    prop.v = prop.k.length ? f(prop.v) : to;
    for (const k of prop.k) k.v = f(k.v);
  };
  shift(layer.props.x, nx); shift(layer.props.y, ny); shift(layer.props.scale, ns, true); shift(layer.props.rotation, nr);
  return true;
}

export function splitLayer(project, id, time) {
  const i = project.layers.findIndex(l => l.id === id), l = project.layers[i];
  if (!l) return null;
  const local = time - l.start;
  if (local < 0.05 || local > l.duration - 0.05) return null;
  const b = structuredClone(l);
  b.id = uid(); b.start = time; b.duration = l.duration - local; b.splitFrom = l.id;
  if (l.props.speed) b.inPoint = sourceTime(l, local);
  for (const prop of allProps(b)) for (const k of prop.k) k.t -= local;
  l.duration = local;
  project.layers.splice(i + 1, 0, b);
  return b;
}

// Склеить соседние части одного разрезанного клипа
export function joinLayer(project, id) {
  const a = project.layers.find(l => l.id === id);
  if (!a) return false;
  const b = project.layers.find(l => l !== a && l.type === a.type && l.asset === a.asset &&
    Math.abs(l.start - (a.start + a.duration)) < 0.05 &&
    (l.props.speed ? Math.abs(l.inPoint - sourceTime(a, a.duration)) < 0.08 : l.splitFrom === a.id));
  if (!b) return false;
  const offset = b.start - a.start;
  const pa = allProps(a), pb = allProps(b);
  if (pa.length === pb.length) pa.forEach((prop, i) => {
    for (const k of pb[i].k) if (keyAt(prop, k.t + offset) < 0) prop.k.push({ ...k, t: k.t + offset });
    prop.k.sort((x, y) => x.t - y.t);
  });
  a.duration = offset + b.duration;
  for (const l of project.layers) if (l.parent === b.id) l.parent = a.id;
  project.layers.splice(project.layers.indexOf(b), 1);
  return true;
}

export function deleteLayer(project, id, time) {
  for (const c of project.layers.filter(l => l.parent === id)) setParent(project, c, null, time);
  project.layers = project.layers.filter(l => l.id !== id);
}

export function applyPreset(layer, name) {
  const p = layer.props, d = Math.min(0.6, layer.duration / 2), end = layer.duration, E = [0.2, 0.8, 0.2, 1], BACK = [0.3, 1.6, 0.6, 1];
  const anim = (prop, t0, v0, t1, v1, e) => { const i = keyAt(prop, t0); if (i >= 0) prop.k.splice(i, 1); addKey(prop, t0, v0, e); addKey(prop, t1, v1); };
  const x = evalProp(p.x, 0), y = evalProp(p.y, 0), s = evalProp(p.scale, 0), r = evalProp(p.rotation, 0);
  const o = evalProp(p.opacity, d) || 100;
  if (name === 'fadeIn') anim(p.opacity, 0, 0, d, o, E);
  if (name === 'fadeOut') anim(p.opacity, end - d, o, end, 0, E);
  if (name === 'slideUp') { anim(p.y, 0, y + 400, d, y, E); anim(p.opacity, 0, 0, d, o, E); }
  if (name === 'slideLeft') anim(p.x, 0, x + 1200, d, x, E);
  if (name === 'pop') anim(p.scale, 0, 0, d, s, BACK);
  if (name === 'zoom') anim(p.scale, 0, s, end, s * 1.25, LINEAR);
  if (name === 'spin') anim(p.rotation, 0, r - 360, d, r, E);
  if (name === 'type' && p.reveal) anim(p.reveal, 0, 0, Math.min(2, end), 100, LINEAR);
}

export class History {
  constructor(limit = 100) { this.limit = limit; this.reset(''); }
  reset(state) { this.stack = [state]; this.i = 0; }
  push(state) {
    if (state === this.stack[this.i]) return false;
    this.stack.length = this.i + 1;
    this.stack.push(state);
    if (this.stack.length > this.limit) this.stack.shift();
    this.i = this.stack.length - 1;
    return true;
  }
  undo() { return this.i > 0 ? this.stack[--this.i] : null; }
  redo() { return this.i < this.stack.length - 1 ? this.stack[++this.i] : null; }
}
