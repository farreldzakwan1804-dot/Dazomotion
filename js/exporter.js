import { getProject, getTime, setTime, setPlaying, isPlaying, subscribe, isMedia } from './state.js';
import { renderFrame, setStageEnabled, preloadMedia } from './renderer.js';
import { loadAudio, startCapture, stopCapture } from './audio.js';

// Pustaka kecil (MIT) untuk menulis durasi ke file WebM hasil MediaRecorder; dimuat hanya saat ekspor.
const FIXER_URL = 'https://cdn.jsdelivr.net/npm/fix-webm-duration@1.0.6/fix-webm-duration.js';
const MIME_TYPES = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];

export const RATIOS = [['9:16', 9, 16], ['3:4', 3, 4], ['1:1', 1, 1], ['16:9', 16, 9]];
export const RESOLUTIONS = [480, 720, 1080];

// Sisi terpendek = resolusi (1080p di 16:9 = 1920×1080); dibulatkan genap agar aman untuk video.
export function sizeFor(ratioWidth, ratioHeight, side) {
  const even = value => Math.max(16, Math.round(value / 2) * 2);
  return ratioWidth >= ratioHeight
    ? { width: even(side * ratioWidth / ratioHeight), height: side }
    : { width: side, height: even(side * ratioHeight / ratioWidth) };
}

export function getSupportedMimeType() {
  if (typeof MediaRecorder === 'undefined') return null;
  return MIME_TYPES.find(type => MediaRecorder.isTypeSupported(type)) ?? null;
}

function loadFixer() {
  if (window.ysFixWebmDuration) return Promise.resolve(window.ysFixWebmDuration);
  return new Promise(resolve => {
    const script = document.createElement('script');
    script.src = FIXER_URL;
    script.onload = () => resolve(window.ysFixWebmDuration ?? null);
    script.onerror = () => resolve(null);
    setTimeout(() => resolve(null), 8000);
    document.head.append(script);
  });
}

let stopSession = null;

// Batalkan ekspor yang sedang berjalan (hasilnya dibuang).
export function cancelExport() {
  stopSession?.(false);
}

// Merekam proyek secara real-time (waktu nyata) ke WebM: kanvas khusus ekspor + suara dari audio/video.
// Mengembalikan { blob, fixed } atau null bila dibatalkan; `fixed` = durasi berhasil ditulis ke metadata.
export async function exportWebm({ width, height, onProgress }) {
  const mimeType = getSupportedMimeType();
  if (!mimeType) throw new Error('Browser ini belum mendukung ekspor WebM. Coba Chrome, Edge, atau Firefox.');
  const { fps, duration, layers } = getProject();
  const previousTime = getTime();
  setPlaying(false);

  const withSound = layers.filter(layer => isMedia(layer) && layer.visible && !layer.content.muted);
  await Promise.all([preloadMedia(), ...withSound.map(layer => loadAudio(layer.content.src).catch(() => null))]);

  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  const context = canvas.getContext('2d');
  setStageEnabled(false);
  setTime(0);
  renderFrame(context, width, height);

  const stream = canvas.captureStream(fps);
  if (withSound.length) startCapture().getAudioTracks().forEach(track => stream.addTrack(track));
  const bitrate = Math.round(Math.min(16e6, Math.max(2e6, width * height * fps * 0.1)));
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: bitrate });
  const chunks = [];
  recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
  const stopped = new Promise(resolve => { recorder.onstop = resolve; });

  let finishing = false;
  let keep = true;
  let lastTime = 0;
  let finish;
  const done = new Promise(resolve => { finish = resolve; });
  stopSession = save => {
    if (finishing) return;
    finishing = true;
    keep = save;
    finish();
  };

  // Setiap perubahan waktu = satu frame; playhead melompat ke awal berarti loop = selesai.
  const unsubscribe = subscribe(() => {
    if (finishing) return;
    const time = getTime();
    if (time < lastTime - 0.1 || !isPlaying()) {
      stopSession(true);
      return;
    }
    lastTime = time;
    renderFrame(context, width, height);
    onProgress(Math.min(1, time / duration));
  });

  try {
    recorder.start(250);
    setPlaying(true);
    await done;
    // Pertahankan frame terakhir satu frame lagi agar durasi pas.
    if (keep) await new Promise(resolve => setTimeout(resolve, 1000 / fps));
    recorder.stop();
    await stopped;
  } finally {
    unsubscribe();
    stopSession = null;
    setPlaying(false);
    stopCapture();
    stream.getTracks().forEach(track => track.stop());
    setTime(previousTime);
    setStageEnabled(true);
  }
  if (!keep) return null;

  const raw = new Blob(chunks, { type: 'video/webm' });
  const fixer = await loadFixer();
  if (!fixer) return { blob: raw, fixed: false };
  return { blob: await fixer(raw, duration * 1000, { logger: false }), fixed: true };
}
