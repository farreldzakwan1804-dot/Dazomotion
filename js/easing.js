// Titik kontrol Bezier [x1, y1, x2, y2], sama dengan standar CSS.
export const PRESETS = {
  linear: [0, 0, 1, 1],
  'ease-in': [0.42, 0, 1, 1],
  'ease-out': [0, 0, 0.58, 1],
  'ease-in-out': [0.42, 0, 0.58, 1]
};

const BACK = 1.70158;
const ELASTIC = (2 * Math.PI) / 3;
const ELASTIC_IN_OUT = (2 * Math.PI) / 4.5;

function bounceOut(t) {
  if (t < 1 / 2.75) return 7.5625 * t * t;
  if (t < 2 / 2.75) return 7.5625 * (t -= 1.5 / 2.75) * t + 0.75;
  if (t < 2.5 / 2.75) return 7.5625 * (t -= 2.25 / 2.75) * t + 0.9375;
  return 7.5625 * (t -= 2.625 / 2.75) * t + 0.984375;
}

const backIn = t => (BACK + 1) * t ** 3 - BACK * t * t;
const backOut = t => 1 + (BACK + 1) * (t - 1) ** 3 + BACK * (t - 1) ** 2;
const elasticIn = t => -(2 ** (10 * t - 10)) * Math.sin((t * 10 - 10.75) * ELASTIC);
const elasticOut = t => 2 ** (-10 * t) * Math.sin((t * 10 - 0.75) * ELASTIC) + 1;
const inOut = (easeIn, easeOut) => t => (t < 0.5 ? easeIn(t * 2) / 2 : 0.5 + easeOut(t * 2 - 1) / 2);

// Easing berbentuk fungsi (memantul, melenting, dll.) tidak bisa ditulis sebagai satu kurva Bezier.
const FUNCTION_EASINGS = {
  'bounce-out': bounceOut,
  'bounce-in': t => 1 - bounceOut(1 - t),
  'bounce-in-out': inOut(t => 1 - bounceOut(1 - t), bounceOut),
  'elastic-out': elasticOut,
  'elastic-in': elasticIn,
  'elastic-in-out': t => (t < 0.5
    ? -(2 ** (20 * t - 10) * Math.sin((20 * t - 11.125) * ELASTIC_IN_OUT)) / 2
    : 2 ** (-20 * t + 10) * Math.sin((20 * t - 11.125) * ELASTIC_IN_OUT) / 2 + 1),
  'back-out': backOut,
  'back-in': backIn,
  'back-in-out': inOut(backIn, backOut),
  hold: () => 0
};

export const EASE_NAMES = [...Object.keys(PRESETS), ...Object.keys(FUNCTION_EASINGS)];
export const isFunctionEase = ease => ease in FUNCTION_EASINGS;

export function curveOf(frame) {
  return (frame.ease === 'custom' ? frame.curve : PRESETS[frame.ease]) ?? PRESETS.linear;
}

const bezier = (s, a, b) => 3 * (1 - s) ** 2 * s * a + 3 * (1 - s) * s ** 2 * b + s ** 3;

function applyCurve([x1, y1, x2, y2], progress) {
  if (progress <= 0 || progress >= 1) return progress;
  // Cari parameter kurva yang posisi x-nya sama dengan progress.
  let low = 0;
  let high = 1;
  for (let i = 0; i < 24; i++) {
    const middle = (low + high) / 2;
    if (bezier(middle, x1, x2) < progress) low = middle;
    else high = middle;
  }
  return bezier((low + high) / 2, y1, y2);
}

function mix(from, to, amount) {
  // Bentuk path: daftar titik; jumlah titik berbeda = tahan nilai awal.
  if (Array.isArray(from)) {
    if (!Array.isArray(to) || to.length !== from.length) return from;
    return from.map((point, index) => Object.fromEntries(Object.entries(point).map(([key, value]) =>
      [key, typeof value === 'number' ? value + (to[index][key] - value) * amount : value])));
  }
  if (typeof from !== 'string') return from + (to - from) * amount;
  // Warna '#rrggbb' dicampur per kanal.
  const channels = [1, 3, 5].map(start => {
    const a = parseInt(from.slice(start, start + 2), 16);
    const b = parseInt(to.slice(start, start + 2), 16);
    const value = Math.round(a + (b - a) * amount);
    return Math.min(255, Math.max(0, value)).toString(16).padStart(2, '0');
  });
  return `#${channels.join('')}`;
}

// Kemajuan 0..1 setelah easing; bisa keluar dari 0..1 (memantul/melenting).
export function easeProgress(frame, progress) {
  if (progress <= 0) return 0;
  if (progress >= 1) return 1;
  return isFunctionEase(frame.ease)
    ? FUNCTION_EASINGS[frame.ease](progress)
    : applyCurve(curveOf(frame), progress);
}

// frames: [{t, v, ease, curve?}] terurut menurut t. ease berlaku untuk segmen setelah keyframe itu.
export function valueAt(frames, time) {
  const nextIndex = frames.findIndex(frame => frame.t > time);
  if (nextIndex === 0) return frames[0].v;
  if (nextIndex < 0) return frames.at(-1).v;
  const from = frames[nextIndex - 1];
  const to = frames[nextIndex];
  return mix(from.v, to.v, easeProgress(from, (time - from.t) / (to.t - from.t)));
}
