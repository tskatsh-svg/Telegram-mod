// Загрузка медиа, кадры видео, кэш кадров, Web Audio
import { uid, evalProp, sourceTime, clamp } from './core.js';
import { getAsset, putAsset } from './storage.js';

export const assets = new Map();           // id -> {blob,url,bitmap,buffer,peaks,meta}
let actx;
export const audioCtx = () => actx ||= new AudioContext({ sampleRate: 48000 });
const worker = new Worker(new URL('./waveform.worker.js', import.meta.url));
export let onPeaks = () => {};
export const setOnPeaks = f => onPeaks = f;
worker.onmessage = e => { const a = assets.get(e.data.id); if (a) { a.peaks = e.data.peaks; onPeaks(); } };

const once = (el, ev, ms = 10000) => new Promise((res, rej) => {
  const done = ok => { clearTimeout(to); el.removeEventListener(ev, good); el.removeEventListener('error', bad); ok ? res() : rej(new Error('Не удалось прочитать файл')); };
  const good = () => done(true), bad = () => done(false);
  const to = setTimeout(bad, ms);
  el.addEventListener(ev, good); el.addEventListener('error', bad);
});

function newVideo(url) {
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
  return v;
}

async function decodeAudio(id, a) {
  try {
    a.buffer = await audioCtx().decodeAudioData(await a.blob.arrayBuffer());
    const data = a.buffer.getChannelData(0).slice();
    worker.postMessage({ id, data, rate: a.buffer.sampleRate }, [data.buffer]);
  } catch { a.buffer = null; } // видео без звуковой дорожки
}

async function prepare(id, meta, blob) {
  const a = { meta, blob, url: URL.createObjectURL(blob) };
  if (meta.type === 'image') a.bitmap = await createImageBitmap(blob);
  if (meta.type === 'font') { const f = new FontFace(meta.family, await blob.arrayBuffer()); await f.load(); document.fonts.add(f); }
  if (meta.type === 'video') {
    const v = newVideo(a.url);
    await once(v, 'loadeddata');
    let dur = v.duration;
    if (!isFinite(dur)) { v.currentTime = 1e7; await once(v, 'seeked'); dur = v.currentTime; }
    Object.assign(meta, { w: v.videoWidth, h: v.videoHeight, duration: dur });
    v.removeAttribute('src'); v.load();
  }
  if (meta.type === 'image') Object.assign(meta, { w: a.bitmap.width, h: a.bitmap.height });
  assets.set(id, a);
  if (meta.type === 'video' || meta.type === 'audio') {
    await decodeAudio(id, a);
    if (meta.type === 'audio') {
      if (!a.buffer) { assets.delete(id); throw new Error('Аудиоформат не поддерживается'); }
      meta.duration = a.buffer.duration;
    }
  }
  return a;
}

export async function importFile(file) {
  const type = /\.(ttf|otf|woff2?)$/i.test(file.name) ? 'font' : file.type.split('/')[0];
  if (!['video', 'image', 'audio', 'font'].includes(type)) throw new Error('Неподдерживаемый файл: ' + file.name);
  const id = uid(), meta = { id, name: file.name, type };
  if (type === 'font') meta.family = 'f_' + id;
  await prepare(id, meta, file);
  await putAsset(id, file);
  return meta;
}

export async function loadProjectAssets(project) {
  const missing = [];
  for (const meta of Object.values(project.assets)) {
    if (assets.has(meta.id)) continue;
    try { await prepare(meta.id, meta, await getAsset(meta.id)); }
    catch { missing.push(meta.name); }
  }
  return missing;
}

// Пул <video>: по одному элементу на слой
export class VideoPool {
  constructor() { this.map = new Map(); }
  get(layer) {
    let v = this.map.get(layer.id);
    if (!v) {
      const a = assets.get(layer.asset);
      if (!a) return null;
      v = newVideo(a.url);
      this.map.set(layer.id, v);
    }
    return v;
  }
  pauseAll() { for (const v of this.map.values()) v.pause(); }
  dispose() { for (const v of this.map.values()) { v.pause(); v.removeAttribute('src'); v.load(); } this.map.clear(); }
}

export const videoTime = (layer, t, v) => clamp(sourceTime(layer, t - layer.start), 0, Math.max(0, (assets.get(layer.asset)?.meta.duration || v.duration) - 0.02));

export async function seekExact(v, time) {
  if (v.readyState < 2) await once(v, 'loadeddata');
  if (Math.abs(v.currentTime - time) < 0.0005 && !v.seeking) return;
  const p = once(v, 'seeked');
  v.currentTime = time;
  await p;
}

// LRU-кэш уменьшенных кадров для быстрой прокрутки, с ограничением по памяти
export const frameCache = {
  map: new Map(), bytes: 0, limit: 96 * 1024 * 1024,
  get(k) { const v = this.map.get(k); if (v) { this.map.delete(k); this.map.set(k, v); } return v; },
  async put(k, video) {
    if (this.map.has(k) || !video.videoWidth) return;
    const s = Math.min(1, 960 / Math.max(video.videoWidth, video.videoHeight));
    const b = await createImageBitmap(video, { resizeWidth: Math.round(video.videoWidth * s), resizeHeight: Math.round(video.videoHeight * s) });
    if (this.map.has(k)) return b.close();
    this.map.set(k, b); this.bytes += b.width * b.height * 4;
    for (const [key, val] of this.map) {
      if (this.bytes <= this.limit) break;
      this.bytes -= val.width * val.height * 4; val.close(); this.map.delete(key);
    }
  },
  clear() { for (const b of this.map.values()) b.close(); this.map.clear(); this.bytes = 0; },
};

// Планирование всего звука проекта в realtime- или offline-контексте, начиная с from
export function scheduleAudio(ctx, project, from, when0) {
  const nodes = [];
  for (const l of project.layers) {
    if ((l.type !== 'video' && l.type !== 'audio') || l.muted || l.hidden) continue;
    const buf = assets.get(l.asset)?.buffer;
    const o = Math.max(0, from - l.start), len = l.duration - o;
    if (!buf || len <= 0.01) continue;
    const offset = sourceTime(l, o);
    if (offset >= buf.duration) continue;
    const src = ctx.createBufferSource(), gain = ctx.createGain();
    src.buffer = buf;
    const when = when0 + Math.max(0, l.start - from);
    const curve = (param, prop, k) => {
      if (!prop.k.length) return param.setValueAtTime(prop.v * k, when);
      const n = Math.max(2, Math.ceil(len * 30));
      param.setValueCurveAtTime(Float32Array.from({ length: n }, (_, i) => evalProp(prop, o + len * i / (n - 1)) * k), when, len);
    };
    curve(src.playbackRate, l.props.speed, 1);
    curve(gain.gain, l.props.volume, 0.01);
    src.connect(gain).connect(ctx.destination);
    src.start(when, offset); src.stop(when + len);
    nodes.push(src);
  }
  return nodes;
}
