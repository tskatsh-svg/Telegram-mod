// Пики амплитуды для отрисовки waveform (100 точек в секунду)
onmessage = e => {
  const { id, data, rate } = e.data;
  const step = Math.max(1, Math.floor(rate / 100));
  const peaks = new Float32Array(Math.ceil(data.length / step));
  for (let i = 0; i < peaks.length; i++) {
    let m = 0;
    for (let j = i * step, end = Math.min(data.length, j + step); j < end; j++) m = Math.max(m, Math.abs(data[j]));
    peaks[i] = m;
  }
  postMessage({ id, peaks }, [peaks.buffer]);
};
