import { subscribe, getProject, getTime, isPlaying } from './state.js';

const buffers = new Map();
const peaksCache = new Map();
let context;
let active = [];
let session = 0;
let wasPlaying = false;
let lastTime = 0;

const audioContext = () => context ??= new AudioContext();

// Hasil dekode disimpan per sumber; yang gagal tetap tercatat agar tidak dicoba berulang.
export function loadAudio(src) {
  let promise = buffers.get(src);
  if (!promise) {
    promise = fetch(src).then(response => response.arrayBuffer()).then(data => audioContext().decodeAudioData(data));
    promise.catch(error => console.error('Audio gagal didekode:', error));
    buffers.set(src, promise);
  }
  return promise;
}

// Penguatan pada detik u di dalam klip; fade in dan fade out tidak saling tumpang tindih.
export function gainAt({ volume, fadeIn, fadeOut, duration }, u) {
  const rise = fadeIn > 0 ? u / fadeIn : 1;
  const fall = fadeOut > 0 ? (duration - u) / fadeOut : 1;
  return volume * Math.max(0, Math.min(1, rise, fall));
}

export function getPeaks(src, count) {
  const key = `${count}:${src.length}:${src.slice(-64)}`;
  let promise = peaksCache.get(key);
  if (!promise) {
    promise = loadAudio(src).then(buffer => {
      const data = buffer.getChannelData(0);
      const size = Math.max(1, Math.floor(data.length / count));
      return Float32Array.from({ length: count }, (_, index) => {
        let peak = 0;
        for (let i = index * size; i < Math.min(data.length, (index + 1) * size); i++) {
          peak = Math.max(peak, Math.abs(data[i]));
        }
        return peak;
      });
    });
    peaksCache.set(key, promise);
  }
  return promise;
}

function stopAll() {
  session++;
  for (const { source, gain } of active) {
    try { source.stop(); } catch { /* sudah berhenti */ }
    source.disconnect();
    gain.disconnect();
  }
  active = [];
}

// at = posisi playhead (detik) saat klip dijadwalkan.
function playClip(ctx, buffer, content, at) {
  const length = buffer.duration;
  const offset = at - content.start;
  if (offset >= length) return;
  const from = Math.max(0, offset);
  const when = ctx.currentTime + Math.max(0, -offset);
  const params = { ...content, duration: length };
  const source = ctx.createBufferSource();
  const gain = ctx.createGain();
  source.buffer = buffer;
  gain.gain.setValueAtTime(gainAt(params, from), when);
  for (const u of [content.fadeIn, length - content.fadeOut, length]) {
    if (u > from) gain.gain.linearRampToValueAtTime(gainAt(params, u), when + u - from);
  }
  source.connect(gain).connect(ctx.destination);
  source.start(when, from);
  active.push({ source, gain });
}

function startAll() {
  const mine = ++session;
  const ctx = audioContext();
  // Jadwalkan setelah konteks benar-benar berjalan agar tetap sinkron dengan playhead.
  ctx.resume().then(() => {
    for (const layer of getProject().layers) {
      if (layer.type !== 'audio' || !layer.visible || layer.content.muted) continue;
      loadAudio(layer.content.src).then(buffer => {
        if (mine === session) playClip(ctx, buffer, layer.content, getTime());
      }).catch(() => {});
    }
  });
}

function sync() {
  const playing = isPlaying();
  const time = getTime();
  // Playhead melompat mundur = loop; mulai ulang audio dari awal.
  if (playing && (!wasPlaying || time < lastTime - 0.1)) {
    stopAll();
    startAll();
  } else if (!playing && wasPlaying) {
    stopAll();
  }
  wasPlaying = playing;
  lastTime = time;
}

export function initAudio() {
  subscribe(sync);
}
