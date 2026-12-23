// Экспорт: WebCodecs (H.264 + AAC) -> MP4. Кадры рендерятся тем же движком, что и превью.
import { Muxer, ArrayBufferTarget } from '../vendor/mp4-muxer.js';
import { duration } from './core.js';
import { Engine } from './engine.js';
import { VideoPool, assets, videoTime, seekExact, scheduleAudio } from './media.js';

export function exportSize(project, quality) {
  const k = quality / Math.min(project.width, project.height), even = v => Math.round(v * k / 2) * 2;
  return [even(project.width), even(project.height)];
}

async function pickVideoConfig(width, height, fps, bitrate) {
  const list = [
    ...['640028', '64002a', '640032', '640033', '640034', '4d0028', '4d0033', '42001f', '420028', '420033'].map(x => ['avc', 'avc1.' + x]),
    ['vp9', 'vp09.00.51.08'], ['av1', 'av01.0.12M.08'],
  ];
  for (const [mux, codec] of list) {
    const config = { codec, width, height, bitrate, framerate: fps, ...(mux === 'avc' ? { avc: { format: 'avc' } } : {}) };
    try { if ((await VideoEncoder.isConfigSupported(config)).supported) return { mux, config }; } catch { /* пробуем следующий */ }
  }
  throw new Error(`Кодировщик устройства не поддерживает ${width}×${height} @ ${fps} FPS. Выберите качество ниже.`);
}

async function renderAudio(project, total) {
  const audible = project.layers.some(l => (l.type === 'video' || l.type === 'audio') && !l.muted && !l.hidden && assets.get(l.asset)?.buffer);
  if (!audible) return null;
  const ctx = new OfflineAudioContext(2, Math.ceil(total * 48000), 48000);
  scheduleAudio(ctx, project, 0, 0);
  return ctx.startRendering();
}

async function pickAudioConfig() {
  for (const [mux, codec] of [['aac', 'mp4a.40.2'], ['opus', 'opus']]) {
    const config = { codec, sampleRate: 48000, numberOfChannels: 2, bitrate: 160000 };
    try { if ((await AudioEncoder.isConfigSupported(config)).supported) return { mux, config }; } catch { /* следующий */ }
  }
  return null;
}

export async function exportVideo(project, { quality, fps, mbps }, onProgress, signal) {
  if (!('VideoEncoder' in window)) throw new Error('Нет WebCodecs: обновите Android System WebView / Chrome (нужна версия 94+).');
  const total = duration(project);
  if (total <= 0) throw new Error('Проект пуст — добавьте слой.');
  const [width, height] = exportSize(project, quality);
  const video = await pickVideoConfig(width, height, fps, mbps * 1e6);
  const audioData = await renderAudio(project, total);
  const audio = audioData && await pickAudioConfig();
  if (audioData && !audio) throw new Error('Устройство не умеет кодировать звук. Отключите звук слоёв и повторите.');

  const muxer = new Muxer({
    target: new ArrayBufferTarget(), fastStart: 'in-memory', firstTimestampBehavior: 'offset',
    video: { codec: video.mux, width, height, frameRate: fps },
    ...(audio ? { audio: { codec: audio.mux, sampleRate: 48000, numberOfChannels: 2 } } : {}),
  });
  let failure;
  const venc = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: e => failure = e });
  venc.configure(video.config);
  const canvas = document.createElement('canvas');
  const engine = new Engine(canvas), pool = new VideoPool();
  const snapshot = { ...structuredClone(project), fps };
  try {
    engine.resize(width, height);
    const frames = Math.max(1, Math.round(total * fps));
    for (let i = 0; i < frames; i++) {
      if (signal.aborted) throw new DOMException('Экспорт отменён', 'AbortError');
      if (failure) throw failure;
      const t = i / fps, ready = new Map();
      for (const l of snapshot.layers) {
        if (!engine.visible(l, t)) continue;
        if (l.type === 'image') { const a = assets.get(l.asset); if (a) ready.set(l.id, { el: a.bitmap, version: l.asset }); }
        if (l.type === 'video') {
          const v = pool.get(l);
          if (!v) throw new Error('Нет исходного файла для «' + l.name + '»');
          const st = videoTime(l, t, v);
          await seekExact(v, st);
          ready.set(l.id, { el: v, version: st });
        }
      }
      engine.render(snapshot, t, l => ready.get(l.id));
      if (engine.lost) throw new Error('GPU не хватило памяти. Выберите качество ниже.');
      const frame = new VideoFrame(canvas, { timestamp: Math.round(i * 1e6 / fps), duration: Math.round(1e6 / fps) });
      venc.encode(frame, { keyFrame: i % (fps * 2) === 0 });
      frame.close();
      while (venc.encodeQueueSize > 4 && !failure) await new Promise(r => setTimeout(r, 4));
      onProgress((i + 1) / frames * (audio ? 0.92 : 1), `Кадр ${i + 1} из ${frames}`);
      if (i % 3 === 0) await new Promise(r => setTimeout(r));
    }
    await venc.flush();
    if (audio) {
      onProgress(0.94, 'Кодирование звука');
      const aenc = new AudioEncoder({ output: (c, m) => muxer.addAudioChunk(c, m), error: e => failure = e });
      aenc.configure(audio.config);
      const L = audioData.getChannelData(0), R = audioData.getChannelData(1), block = 4800;
      for (let p = 0; p < audioData.length; p += block) {
        const n = Math.min(block, audioData.length - p), data = new Float32Array(n * 2);
        data.set(L.subarray(p, p + n), 0); data.set(R.subarray(p, p + n), n);
        const ad = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round(p / 48000 * 1e6), data });
        aenc.encode(ad); ad.close();
      }
      await aenc.flush(); aenc.close();
    }
    if (failure) throw failure;
    muxer.finalize();
    onProgress(1, 'Готово');
    return { blob: new Blob([muxer.target.buffer], { type: 'video/mp4' }), width, height, videoCodec: video.mux, audioCodec: audio?.mux || null };
  } finally {
    if (venc.state !== 'closed') venc.close();
    pool.dispose(); engine.dispose();
  }
}

// Сохранение: в Android (Capacitor) — в галерею, в браузере — скачивание
export async function saveToGallery(blob, name) {
  const cap = window.Capacitor;
  if (cap?.isNativePlatform?.()) {
    const { Filesystem, Media } = cap.Plugins;
    const path = name + '.mp4', CHUNK = 3 * 256 * 1024; // кратно 3 — корректный base64
    for (let p = 0; p < blob.size || p === 0; p += CHUNK) {
      const data = await new Promise((res, rej) => {
        const r = new FileReader(); r.onload = () => res(r.result.split(',')[1]); r.onerror = () => rej(r.error);
        r.readAsDataURL(blob.slice(p, p + CHUNK));
      });
      await Filesystem[p ? 'appendFile' : 'writeFile']({ path, data, directory: 'CACHE' });
    }
    const { uri } = await Filesystem.getUri({ path, directory: 'CACHE' });
    const find = async () => (await Media.getAlbums()).albums.find(a => a.name === 'NextGen Editor');
    let album = await find();
    if (!album) { await Media.createAlbum({ name: 'NextGen Editor' }); album = await find(); }
    await Media.saveVideo({ path: uri, albumIdentifier: album.identifier, fileName: name });
    await Filesystem.deleteFile({ path, directory: 'CACHE' });
    return 'Сохранено в галерею, альбом «NextGen Editor»';
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name + '.mp4'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  return 'Файл скачан';
}
