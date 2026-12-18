import { valueAt } from './easing.js';
import { clampEffect, getEffectValue, withEffect, isEffect, EFFECTS } from './effects.js';

export const ANIMATABLE = ['x', 'y', 'scaleX', 'scaleY', 'rotation', 'opacity'];

const listeners = new Set();
const changeListeners = new Set();
let project = createProject();
let selectedId = null;
let previewScale = 1;
let currentTime = 0;
let playing = false;
let tool = 'select';
let pointIndex = null;
let angleSnap = false;
let viewport = { zoom: 1, panX: 0, panY: 0 };
let handleLinked = true;

export function createProject(name = 'Proyek Baru') {
  return { version: 1, name, width: 1280, height: 720, fps: 30, duration: 5, background: '#ffffff', layers: [] };
}

function notify() {
  for (const listener of listeners) listener();
}

// kind: 'edit' (perubahan pengguna), 'restore' (undo/redo), 'load' (ganti proyek),
// 'tidy' (perapian internal tanpa langkah undo).
function changed(kind = 'edit') {
  for (const listener of changeListeners) listener(kind);
  notify();
}

export function onProjectChange(listener) {
  changeListeners.add(listener);
}

export function loadProject(data) {
  project = data;
  selectedId = null;
  currentTime = 0;
  playing = false;
  tool = 'select';
  pointIndex = null;
  viewport = { zoom: 1, panX: 0, panY: 0 };
  changed('load');
}

export function restoreProject(data) {
  project = data;
  if (!findLayer(selectedId)) selectedId = null;
  currentTime = snapToFrame(currentTime);
  playing = false;
  const count = findLayer(selectedId)?.content.points?.length ?? 0;
  if (pointIndex !== null) pointIndex = count ? Math.min(pointIndex, count - 1) : null;
  changed('restore');
}

export function setProjectName(name) {
  project.name = name;
  changed();
}

const findLayer = id => project.layers.find(layer => layer.id === id);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const snapToFrame = time => clamp(Math.round(time * project.fps) / project.fps, 0, project.duration);

export function subscribe(listener) {
  listeners.add(listener);
  listener();
  return () => listeners.delete(listener);
}

export function getProject() {
  return project;
}

export function getPreviewScale() {
  return previewScale;
}

export function getSelectedLayer() {
  return findLayer(selectedId) ?? null;
}

export function getTime() {
  return currentTime;
}

export function isPlaying() {
  return playing;
}

// Nilai properti layer pada waktu tertentu (keyframe menimpa nilai dasar).
export function getProps(layer, time = currentTime) {
  const props = { ...layer.props, fill: layer.content.fill };
  if (isPath(layer)) props.path = layer.content.points;
  for (const { type } of EFFECTS) props[type] = getEffectValue(layer, type);
  for (const [key, frames] of Object.entries(layer.keyframes)) {
    if (frames.length) props[key] = valueAt(frames, time);
  }
  // Kurva custom bisa melewati batas; globalAlpha harus 0..1.
  props.opacity = clamp(props.opacity, 0, 1);
  for (const { type } of EFFECTS) props[type] = clampEffect(type, props[type]);
  return props;
}

// Isi path pada waktu tertentu: titik dasar, atau hasil keyframe bentuk jika beranimasi.
export function getPath(layer, time = currentTime) {
  return { ...layer.content, points: getProps(layer, time).path };
}

const copyValue = value => Array.isArray(value) ? value.map(point => ({ ...point })) : value;

export function findKeyframe(layer, key, time = currentTime) {
  const tolerance = 0.5 / project.fps;
  return layer.keyframes[key]?.find(frame => Math.abs(frame.t - time) < tolerance) ?? null;
}

export function setTime(time) {
  const next = snapToFrame(time);
  if (next === currentTime) return;
  currentTime = next;
  notify();
}

export function setPlaying(value) {
  if (value === playing) return;
  if (value) setTool('select');
  playing = value;
  notify();
}

export const clampZoom = zoom => clamp(zoom, 0.1, 30);

// Zoom dan geser kanvas hanya tampilan, bukan data proyek (tidak masuk undo).
export function getViewport() {
  return viewport;
}

export function setViewport(changes) {
  viewport = { ...viewport, ...changes };
  viewport.zoom = clampZoom(viewport.zoom);
  notify();
}

export function resetViewport() {
  setViewport({ zoom: 1, panX: 0, panY: 0 });
}

export function setProjectSettings({
  fps = project.fps, duration = project.duration,
  width = project.width, height = project.height, background = project.background
}) {
  const resized = width !== project.width || height !== project.height;
  project.fps = clamp(Math.round(fps), 1, 60);
  project.duration = clamp(duration, 0.5, 600);
  project.width = clamp(Math.round(width), 16, 4096);
  project.height = clamp(Math.round(height), 16, 4096);
  if (/^#[0-9a-f]{6}$/i.test(background)) project.background = background;
  if (resized) viewport = { zoom: 1, panX: 0, panY: 0 };
  currentTime = snapToFrame(currentTime);
  changed();
}

export function setPreviewScale(scale) {
  previewScale = scale;
  notify();
}

export function selectLayer(id) {
  if (id === selectedId) return;
  setTool('select');
  selectedId = id;
  pointIndex = null;
  notify();
}

const newId = () => `layer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

function pushLayer(type, label, content, props = {}) {
  let number = 1;
  while (project.layers.some(layer => layer.name === `${label} ${number}`)) number++;
  const offset = (project.layers.length % 8) * 24;
  const id = newId();
  project.layers.push({
    id, type, name: `${label} ${number}`, parentId: null, visible: true, locked: false,
    props: {
      x: project.width / 2 + offset, y: project.height / 2 + offset,
      scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, ...props
    },
    content, effects: [], keyframes: {}
  });
  return id;
}

export function addLayer(type, label, content, props = {}) {
  setTool('select');
  selectedId = pushLayer(type, label, content, props);
  changed();
}

// Layer path dari SVG: seluruh gambar dipas ke 70% kanvas dan dipusatkan; satu langkah undo.
export function addPathLayers(shapes, label) {
  setTool('select');
  const items = shapes.map(shape => ({ shape, bounds: pathBounds(shape) }));
  const left = Math.min(...items.map(({ bounds }) => bounds.x - bounds.width / 2));
  const right = Math.max(...items.map(({ bounds }) => bounds.x + bounds.width / 2));
  const top = Math.min(...items.map(({ bounds }) => bounds.y - bounds.height / 2));
  const bottom = Math.max(...items.map(({ bounds }) => bounds.y + bounds.height / 2));
  const fits = [[right - left, project.width], [bottom - top, project.height]]
    .filter(([size]) => size > 0).map(([size, canvas]) => canvas * 0.7 / size);
  const scale = fits.length ? Math.min(50, ...fits) : 1;
  const center = { x: (left + right) / 2, y: (top + bottom) / 2 };
  let lastId = null;
  for (const { shape, bounds } of items) {
    const { opacity, ...style } = shape;
    const scaled = value => value * scale;
    lastId = pushLayer('shape', label, {
      shape: 'path',
      ...style,
      points: shape.points.map(point => ({
        x: scaled(point.x - bounds.x), y: scaled(point.y - bounds.y),
        inX: scaled(point.inX), inY: scaled(point.inY),
        outX: scaled(point.outX), outY: scaled(point.outY), smooth: false
      })),
      strokeWidth: Math.min(500, scaled(shape.strokeWidth)),
      dash: Math.min(500, scaled(shape.dash)),
      gap: Math.min(500, scaled(shape.gap))
    }, {
      x: project.width / 2 + scaled(bounds.x - center.x),
      y: project.height / 2 + scaled(bounds.y - center.y),
      opacity: Number.isFinite(opacity) ? opacity : 1
    });
  }
  selectedId = lastId;
  changed();
}

function writeKeyframe(layer, key, value) {
  const frames = layer.keyframes[key] ??= [];
  const existing = findKeyframe(layer, key);
  if (existing) {
    existing.v = copyValue(value);
    return;
  }
  frames.push({ t: currentTime, v: copyValue(value), ease: 'linear' });
  frames.sort((a, b) => a.t - b.t);
}

function deleteKeyframe(layer, key) {
  const frame = findKeyframe(layer, key);
  if (!frame) return;
  const frames = layer.keyframes[key];
  frames.splice(frames.indexOf(frame), 1);
  if (!frames.length) {
    // Keyframe terakhir: pertahankan nilainya agar objek tidak melompat.
    // Warna di content, efek di effects, properti lain di props.
    if (key === 'fill') layer.content.fill = frame.v;
    else if (key === 'path') layer.content.points = copyValue(frame.v);
    else if (isEffect(key)) layer.effects = withEffect(layer.effects, key, frame.v);
    else layer.props[key] = frame.v;
    delete layer.keyframes[key];
  }
}

// Properti yang sudah punya keyframe diubah lewat keyframe di waktu sekarang.
export function updateProps(id, changes) {
  const layer = findLayer(id);
  if (!layer) return;
  for (const [key, value] of Object.entries(changes)) {
    if (layer.keyframes[key]) writeKeyframe(layer, key, value);
    else layer.props[key] = value;
  }
  changed();
}

// Jika semua kunci sudah punya keyframe di waktu ini: hapus. Jika belum: tambah.
// Waktu semua keyframe layer (unik, terurut) di dalam durasi proyek.
export function getKeyframeTimes(layer) {
  const times = Object.values(layer.keyframes).flatMap(frames => frames.map(frame => frame.t));
  return [...new Set(times)].filter(time => time <= project.duration).sort((a, b) => a - b);
}

// Hapus keyframe semua properti di waktu sekarang.
export function deleteKeyframesAt(id) {
  const layer = findLayer(id);
  if (!layer) return;
  for (const key of Object.keys(layer.keyframes)) {
    if (findKeyframe(layer, key)) deleteKeyframe(layer, key);
  }
  changed();
}

// Hapus semua keyframe; nilai pada waktu sekarang menjadi nilai tetap.
export function clearKeyframes(id) {
  const layer = findLayer(id);
  if (!layer) return;
  const props = getProps(layer);
  for (const key of Object.keys(layer.keyframes)) {
    if (key === 'fill') layer.content.fill = props.fill;
    else if (key === 'path') layer.content.points = copyValue(props.path);
    else if (isEffect(key)) layer.effects = withEffect(layer.effects, key, props[key]);
    else layer.props[key] = props[key];
  }
  layer.keyframes = {};
  changed();
}

export function toggleKeyframes(id, keys) {
  const layer = findLayer(id);
  if (!layer) return;
  if (keys.every(key => findKeyframe(layer, key))) {
    for (const key of keys) deleteKeyframe(layer, key);
  } else {
    const props = getProps(layer);
    for (const key of keys) writeKeyframe(layer, key, props[key]);
  }
  changed();
}

export function updateContent(id, changes) {
  const layer = findLayer(id);
  if (!layer) return;
  for (const [key, value] of Object.entries(changes)) {
    if (layer.keyframes[key]) writeKeyframe(layer, key, value);
    else layer.content[key] = value;
  }
  changed();
}

export function setEffect(id, type, value) {
  const layer = findLayer(id);
  if (!layer) return;
  if (layer.keyframes[type]) writeKeyframe(layer, type, clampEffect(type, value));
  else layer.effects = withEffect(layer.effects, type, value);
  changed();
}

export function resetEffects(id) {
  const layer = findLayer(id);
  if (!layer) return;
  layer.effects = [];
  for (const { type } of EFFECTS) delete layer.keyframes[type];
  changed();
}

export function updateAudio(id, changes) {
  const layer = findLayer(id);
  if (!isMedia(layer)) return;
  const { content } = layer;
  const { start, end } = getSpan(layer);
  if ('volume' in changes) content.volume = clamp(changes.volume, 0, 2);
  if ('muted' in changes) content.muted = changes.muted === true;
  if ('fadeIn' in changes) content.fadeIn = clamp(changes.fadeIn, 0, end - start - content.fadeOut);
  if ('fadeOut' in changes) content.fadeOut = clamp(changes.fadeOut, 0, end - start - content.fadeIn);
  changed();
}

// Segmen easing aktif: keyframe terakhir (sebelum/di waktu sekarang) yang punya lanjutan.
export function getSegment(layer) {
  const tolerance = 0.5 / project.fps;
  let segment = null;
  for (const frames of Object.values(layer.keyframes)) {
    for (let i = 0; i < frames.length - 1; i++) {
      const frame = frames[i];
      if (frame.t > currentTime + tolerance) break;
      const end = frames[i + 1].t;
      if (!segment || frame.t > segment.start) segment = { start: frame.t, end, frame };
      else if (frame.t === segment.start) segment.end = Math.min(segment.end, end);
    }
  }
  return segment;
}

// Berlaku untuk semua properti yang punya keyframe di waktu tersebut.
export function setEase(id, time, ease, curve) {
  const layer = findLayer(id);
  if (!layer) return;
  for (const frames of Object.values(layer.keyframes)) {
    for (const frame of frames) {
      if (Math.abs(frame.t - time) >= 0.5 / project.fps) continue;
      frame.ease = ease;
      if (curve) frame.curve = [...curve];
      else delete frame.curve;
    }
  }
  changed();
}

// Pindahkan semua keyframe layer di fromTime ke toTime; keyframe lain di waktu tujuan tergantikan.
export function moveKeyframes(id, fromTime, toTime) {
  const layer = findLayer(id);
  if (!layer) return;
  const tolerance = 0.5 / project.fps;
  const target = snapToFrame(toTime);
  if (Math.abs(target - fromTime) < tolerance) return;
  for (const [key, frames] of Object.entries(layer.keyframes)) {
    const moving = frames.filter(frame => Math.abs(frame.t - fromTime) < tolerance);
    if (!moving.length) continue;
    const kept = frames.filter(frame => !moving.includes(frame) && Math.abs(frame.t - target) >= tolerance);
    for (const frame of moving) frame.t = target;
    layer.keyframes[key] = [...kept, ...moving].sort((a, b) => a.t - b.t);
  }
  changed();
}

// Menghapus grup ikut menghapus semua isinya.
export function removeLayer(id) {
  const doomed = new Set([id]);
  let size;
  do {
    size = doomed.size;
    for (const layer of project.layers) {
      if (doomed.has(layer.parentId)) doomed.add(layer.id);
    }
  } while (doomed.size !== size);
  project.layers = project.layers.filter(layer => !doomed.has(layer.id));
  if (doomed.has(selectedId)) selectedId = null;
  changed();
}

/* Batang waktu: kapan layer muncul dan hilang (detik di timeline). Tanpa `span` layer tampil penuh;
   audio/video memakai content.start dan panjang sumbernya. */

export const isMedia = layer => layer?.type === 'audio' || layer?.type === 'video';
const MIN_SPAN = 0.05;

export function getSpan(layer) {
  const media = isMedia(layer);
  const offset = media ? layer.content.offset ?? 0 : 0;
  const start = layer.span?.start ?? (media ? layer.content.start : 0);
  const natural = media ? layer.content.duration - offset : Infinity;
  return { start, end: layer.span?.end ?? Math.min(project.duration, start + natural) };
}

export function isActive(layer, time = currentTime) {
  const { start, end } = getSpan(layer);
  return time >= start - 1e-9 && (time < end - 1e-9 || end >= project.duration - 1e-9);
}

// Aktif hanya bila semua induknya juga aktif.
export function isLive(layer, time = currentTime) {
  for (let current = layer; current; current = parentOf(current)) {
    if (!isActive(current, time)) return false;
  }
  return true;
}

// Batang baru dari tarikan: 'move' (time = awal baru), 'start' (awal baru), 'end' (akhir baru), sudah dibatasi.
// Untuk audio/video, memotong sisi kiri menggeser offset sumber supaya isi tetap selaras dengan waktunya.
export function computeSpan(layer, mode, time) {
  const { start, end } = getSpan(layer);
  const media = isMedia(layer);
  const offset = media ? layer.content.offset ?? 0 : 0;
  const value = snapToFrame(time);
  const next = { start, end };
  if (mode === 'move') {
    next.start = clamp(value, 0, Math.max(0, project.duration - (end - start)));
    next.end = next.start + end - start;
  } else if (mode === 'start') {
    next.start = clamp(value, media ? Math.max(0, start - offset) : 0, end - MIN_SPAN);
  } else {
    const natural = media ? start + layer.content.duration - offset : project.duration;
    next.end = clamp(value, start + MIN_SPAN, Math.min(project.duration, natural));
  }
  return { ...next, offset: offset + (media && mode === 'start' ? next.start - start : 0) };
}

export function applySpan(id, mode, time) {
  const layer = findLayer(id);
  if (!layer) return;
  const { start, end, offset } = computeSpan(layer, mode, time);
  const media = isMedia(layer);
  // Layer biasa yang berakhir tepat di akhir proyek tetap mengikuti durasi proyek (end: null).
  layer.span = { start, end: !media && end >= project.duration - 1e-6 ? null : end };
  if (media) {
    const { content } = layer;
    const length = end - start;
    content.offset = offset;
    content.fadeIn = Math.min(content.fadeIn, length);
    content.fadeOut = Math.min(content.fadeOut, length - content.fadeIn);
  }
  changed();
}

// Potong di playhead: layer jadi dua batang yang bersambung. Mengembalikan galat atau ''.
export function splitLayer(id) {
  const layer = findLayer(id);
  if (!layer) return '';
  if (layer.type === 'group') return 'Grup tidak bisa dipotong; potong layer di dalamnya.';
  const { start, end } = getSpan(layer);
  const at = snapToFrame(currentTime);
  if (at <= start + MIN_SPAN || at >= end - MIN_SPAN) return 'Taruh playhead di dalam batang layer dulu.';
  const media = isMedia(layer);
  const right = structuredClone(layer);
  right.id = newId();
  let number = 2;
  while (project.layers.some(item => item.name === `${layer.name} (${number})`)) number++;
  right.name = `${layer.name} (${number})`;
  right.span = { start: at, end: media ? end : layer.span?.end ?? null };
  layer.span = { start, end: at };
  if (media) {
    right.content.offset = (layer.content.offset ?? 0) + at - start;
    layer.content.fadeOut = 0;
    right.content.fadeIn = 0;
  }
  project.layers.splice(project.layers.indexOf(layer) + 1, 0, right);
  selectedId = right.id;
  changed();
  return '';
}

/* Grup dan parenting: transform anak ada di ruang lokal induknya. */

export const IDENTITY = [1, 0, 0, 1, 0, 0];

export const multiply = (m, n) => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]
];

function invert([a, b, c, d, e, f]) {
  const det = a * d - b * c || 1e-9;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

const matrixOf = ({ x, y, scaleX, scaleY, rotation }) => {
  const angle = rotation * Math.PI / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return [cos * scaleX, sin * scaleX, -sin * scaleY, cos * scaleY, x, y];
};

// Uraikan matriks jadi props; `reference` menjaga tanda skala dan putaran tetap dekat nilai sekarang.
function decompose([a, b, c, d, e, f], reference) {
  const scaleX = Math.hypot(a, b);
  let result = {
    x: e, y: f, scaleX,
    scaleY: scaleX ? (a * d - b * c) / scaleX : Math.hypot(c, d),
    rotation: Math.atan2(b, a) * 180 / Math.PI
  };
  if (reference) {
    if (reference.scaleX < 0) {
      result = { ...result, scaleX: -result.scaleX, scaleY: -result.scaleY, rotation: result.rotation + 180 };
    }
    const turn = (result.rotation - reference.rotation) * Math.PI / 180;
    result.rotation = reference.rotation + Math.atan2(Math.sin(turn), Math.cos(turn)) * 180 / Math.PI;
  }
  return result;
}

export const getChildren = parentId => project.layers.filter(layer => layer.parentId === parentId);

const parentOf = layer => layer?.parentId ? findLayer(layer.parentId) : null;

export function getRootLayer(layer) {
  let root = layer;
  while (parentOf(root)) root = parentOf(root);
  return root;
}

// Layer hanya tampil dan bisa disentuh jika semua induknya juga tampil dan tidak terkunci.
export function isInteractive(layer) {
  for (let current = layer; current; current = parentOf(current)) {
    if (!current.visible || current.locked || !isActive(current)) return false;
  }
  return true;
}

function ancestorMatrix(group, time) {
  const chain = [];
  for (let current = group; current; current = parentOf(current)) chain.unshift(current);
  return chain.reduce((matrix, item) => multiply(matrix, matrixOf(getProps(item, time))), IDENTITY);
}

const parentMatrix = (layer, time) => ancestorMatrix(parentOf(layer), time);

function chainOpacity(group, time) {
  let opacity = 1;
  for (let current = group; current; current = parentOf(current)) opacity *= getProps(current, time).opacity;
  return opacity;
}

// Props dalam koordinat proyek (induk sudah diperhitungkan); sama dengan getProps untuk layer tanpa induk.
export function getWorldProps(layer, time = currentTime) {
  const props = getProps(layer, time);
  if (!layer.parentId) return props;
  const world = decompose(multiply(parentMatrix(layer, time), matrixOf(props)));
  return { ...props, ...world, opacity: props.opacity * chainOpacity(parentOf(layer), time) };
}

// Ubah perubahan dalam koordinat proyek (x, y, rotation, scaleX/Y) menjadi perubahan props lokal.
export function worldToLocalProps(layer, changes) {
  if (!layer.parentId) return changes;
  const world = { ...getWorldProps(layer), ...changes };
  const local = decompose(multiply(invert(parentMatrix(layer, currentTime)), matrixOf(world)), getProps(layer));
  const output = {};
  if ('x' in changes || 'y' in changes) Object.assign(output, { x: local.x, y: local.y });
  if ('rotation' in changes) output.rotation = local.rotation;
  if ('scaleX' in changes || 'scaleY' in changes) Object.assign(output, { scaleX: local.scaleX, scaleY: local.scaleY });
  return output;
}

// Pindahkan layer ke induk baru tanpa mengubah tampilan (pada waktu sekarang). Mengembalikan pesan galat atau ''.
function moveToParent(layer, parentId) {
  const target = parentId ? findLayer(parentId) : null;
  if (layer.type === 'audio' || (parentId && target?.type !== 'group')) return 'Induk harus berupa grup.';
  for (let up = target; up; up = parentOf(up)) {
    if (up === layer) return 'Grup tidak bisa dimasukkan ke dalam dirinya sendiri.';
  }
  if ((layer.parentId ?? null) === (parentId ?? null)) return '';

  const time = currentTime;
  const transform = multiply(invert(ancestorMatrix(target, time)), parentMatrix(layer, time));
  const [a, b, c, d, e, f] = transform;
  const turn = Math.atan2(b, a) * 180 / Math.PI;
  const animated = key => layer.keyframes[key]?.length;
  if (Math.abs(a * d - b * c) < 1e-6) return 'Skala grup nol; tidak bisa memindahkan layer.';
  if ((animated('x') || animated('y')) && Math.abs(turn) > 0.01) {
    return 'Layer punya keyframe posisi dan grup tujuan berputar; hapus keyframe posisi dulu.';
  }

  const factor = chainOpacity(parentOf(layer), time) / chainOpacity(target, time);
  Object.assign(layer.props, decompose(multiply(transform, matrixOf(layer.props)), layer.props));
  layer.props.opacity = clamp(layer.props.opacity * factor, 0, 1);
  const scaleX = Math.hypot(a, b);
  const scaleY = (a * d - b * c) / scaleX;
  const convert = {
    x: v => a * v + e, y: v => d * v + f, scaleX: v => v * scaleX, scaleY: v => v * scaleY,
    rotation: v => v + turn, opacity: v => clamp(v * factor, 0, 1)
  };
  for (const [key, apply] of Object.entries(convert)) {
    for (const frame of layer.keyframes[key] ?? []) frame.v = apply(frame.v);
  }
  layer.parentId = parentId ?? null;
  return '';
}

export function setParent(id, parentId) {
  const layer = findLayer(id);
  if (!layer) return '';
  const error = moveToParent(layer, parentId);
  if (!error) changed();
  return error;
}

// Memasukkan layer terpilih ke grup baru (urutan tampil tetap); tanpa pilihan: grup kosong.
export function addGroup() {
  setTool('select');
  const layer = getSelectedLayer();
  if (!layer || layer.type === 'audio') {
    selectedId = pushLayer('group', 'Grup', {});
    changed();
    return;
  }
  const { x, y } = layer.props;
  const group = findLayer(pushLayer('group', 'Grup', {}, { x, y }));
  project.layers.pop();
  project.layers.splice(project.layers.indexOf(layer), 0, group);
  group.parentId = layer.parentId;
  layer.parentId = group.id;
  layer.props.x = 0;
  layer.props.y = 0;
  for (const frame of layer.keyframes.x ?? []) frame.v -= x;
  for (const frame of layer.keyframes.y ?? []) frame.v -= y;
  selectedId = group.id;
  changed();
}

// Isi grup dikeluarkan pada posisi dan transform saat ini, lalu grupnya dihapus. Mengembalikan galat atau ''.
export function ungroup(id) {
  const group = findLayer(id);
  if (group?.type !== 'group') return '';
  const backup = structuredClone(project.layers);
  for (const child of getChildren(id)) {
    const error = moveToParent(child, group.parentId);
    if (error) {
      project.layers = backup;
      return error;
    }
  }
  project.layers = project.layers.filter(layer => layer.id !== id);
  selectedId = null;
  changed();
  return '';
}

// Indeks 0 = layer paling bawah.
// Urutan tampilan daftar layer: teratas dulu, isi grup tepat di bawah grupnya.
export function getLayerTree() {
  const ids = new Set(project.layers.map(layer => layer.id));
  const rows = [];
  const walk = (belongs, depth) => {
    for (const layer of project.layers.filter(belongs).reverse()) {
      rows.push({ layer, depth });
      if (layer.type === 'group' && depth < 50) walk(item => item.parentId === layer.id, depth + 1);
    }
  };
  walk(layer => !layer.parentId || !ids.has(layer.parentId), 0);
  return rows;
}

// Seret-lepas di daftar layer: 'above'/'below' = jadi saudara target (tampil di atas/bawahnya),
// 'into' = masuk ke grup target. Tampilan tidak berubah. Mengembalikan galat atau ''.
export function moveLayerTo(id, targetId, where) {
  const layer = findLayer(id);
  const target = findLayer(targetId);
  if (!layer || !target || layer === target) return '';
  const error = moveToParent(layer, where === 'into' ? target.id : target.parentId ?? null);
  if (error) return error;
  project.layers.splice(project.layers.indexOf(layer), 1);
  if (where === 'into') project.layers.push(layer);
  else project.layers.splice(project.layers.indexOf(target) + (where === 'above' ? 1 : 0), 0, layer);
  changed();
  return '';
}

/* Pen tool */

export const isPath = layer => layer?.content.shape === 'path';

export function getTool() {
  return tool;
}

export function getPointIndex() {
  return pointIndex;
}

export function getAngleSnap() {
  return angleSnap;
}

export function toggleAngleSnap() {
  angleSnap = !angleSnap;
  notify();
}

export function setTool(next) {
  if (next === tool) return;
  if (tool === 'pen') finishPath();
  tool = next;
  pointIndex = null;
  if (next === 'pen') {
    playing = false;
    if (!isPath(findLayer(selectedId))) selectedId = null;
  }
  notify();
}

// Gagang kurva: barengan (satu sisi ikut bergerak, titik halus) atau terpisah (tiap sisi bebas).
// Pilihan ini jadi bawaan untuk titik baru dan berlaku ke titik yang sedang dipilih.
export const getHandleLinked = () => handleLinked;

export function setHandleLinked(value) {
  handleLinked = value;
  notify();
}

export function selectPoint(index) {
  pointIndex = index;
  notify();
}

const newPoint = (x, y) => ({ x, y, inX: 0, inY: 0, outX: 0, outY: 0, smooth: false });
const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const hasHandles = (from, to) => Boolean(from.outX || from.outY || to.inX || to.inY);

export function pathSegments({ points, closed }) {
  const segments = points.slice(1).map((point, index) => [points[index], point]);
  if (closed && points.length > 1) segments.push([points.at(-1), points[0]]);
  return segments;
}

export function bezierPoint(from, to, t) {
  const u = 1 - t;
  const weights = [u ** 3, 3 * u * u * t, 3 * u * t * t, t ** 3];
  const sum = (a, b, c, d) => a * weights[0] + b * weights[1] + c * weights[2] + d * weights[3];
  return {
    x: sum(from.x, from.x + from.outX, to.x + to.inX, to.x),
    y: sum(from.y, from.y + from.outY, to.y + to.inY, to.y)
  };
}

export function pathBounds(content) {
  const samples = [...content.points];
  for (const [from, to] of pathSegments(content)) {
    for (let step = 1; step < 24; step++) samples.push(bezierPoint(from, to, step / 24));
  }
  if (!samples.length) return { x: 0, y: 0, width: 0, height: 0 };
  const xs = samples.map(point => point.x);
  const ys = samples.map(point => point.y);
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return { x: (left + right) / 2, y: (top + bottom) / 2, width: right - left, height: bottom - top };
}

// Buang path yang belum jadi, lalu kembalikan titik pivot ke tengah bentuk.
function finishPath() {
  const layer = findLayer(selectedId);
  if (!isPath(layer)) return;
  if (layer.content.points.length < 2) {
    removeLayer(layer.id);
    return;
  }
  // Jika transformasi dianimasikan, pivot dibiarkan agar animasi tidak bergeser.
  if (['x', 'y', 'scaleX', 'scaleY', 'rotation', 'path'].some(key => layer.keyframes[key])) return;
  const center = pathBounds(layer.content);
  if (Math.hypot(center.x, center.y) < 0.5) return;
  const { props } = layer;
  const angle = props.rotation * Math.PI / 180;
  const dx = center.x * props.scaleX;
  const dy = center.y * props.scaleY;
  props.x += dx * Math.cos(angle) - dy * Math.sin(angle);
  props.y += dx * Math.sin(angle) + dy * Math.cos(angle);
  for (const point of layer.content.points) {
    point.x -= center.x;
    point.y -= center.y;
  }
  // Tampilan tidak berubah, jadi disimpan tanpa menambah langkah undo.
  changed('tidy');
}

// x, y dalam koordinat proyek.
export function startPath(x, y) {
  finishPath();
  tool = 'select';
  addLayer('shape', 'Path', {
    shape: 'path', points: [newPoint(0, 0)], closed: false,
    fill: '#4f8cff', fillOn: false, stroke: '#17181c', strokeWidth: 6,
    cap: 'round', join: 'round', dash: 0, gap: 12
  }, { x, y });
  tool = 'pen';
  pointIndex = 0;
  notify();
}

// Ubah nilai titik pada waktu sekarang; jika path beranimasi, hasilnya ditulis sebagai keyframe.
function editPoints(layer, edit) {
  if (layer.keyframes.path?.length) {
    const points = copyValue(getProps(layer).path);
    edit(points);
    writeKeyframe(layer, 'path', points);
  } else {
    edit(layer.content.points);
  }
}

// Ubah jumlah/urutan titik: diterapkan ke titik dasar dan semua keyframe bentuk agar tetap sinkron.
function editStructure(layer, edit) {
  layer.content.points = edit(layer.content.points);
  for (const frame of layer.keyframes.path ?? []) frame.v = edit(frame.v);
}

const pathLayer = id => {
  const layer = findLayer(id);
  return isPath(layer) ? layer : null;
};

export function appendPoint(id, x, y) {
  const layer = pathLayer(id);
  if (!layer) return;
  editStructure(layer, points => [...points, newPoint(x, y)]);
  pointIndex = layer.content.points.length - 1;
  changed();
}

export function setPoint(id, index, changes) {
  const layer = pathLayer(id);
  if (!layer) return;
  editPoints(layer, points => Object.assign(points[index], changes));
  changed();
}

// Membelah segmen tanpa mengubah bentuknya (de Casteljau).
function splitSegment(source, closed, segmentIndex, t) {
  const points = copyValue(source);
  const [from, to] = pathSegments({ points, closed })[segmentIndex];
  let point;
  if (hasHandles(from, to)) {
    const p1 = { x: from.x + from.outX, y: from.y + from.outY };
    const p2 = { x: to.x + to.inX, y: to.y + to.inY };
    const q0 = lerp(from, p1, t);
    const q1 = lerp(p1, p2, t);
    const q2 = lerp(p2, to, t);
    const r0 = lerp(q0, q1, t);
    const r1 = lerp(q1, q2, t);
    const middle = lerp(r0, r1, t);
    point = {
      x: middle.x, y: middle.y, inX: r0.x - middle.x, inY: r0.y - middle.y,
      outX: r1.x - middle.x, outY: r1.y - middle.y, smooth: true
    };
    Object.assign(from, { outX: q0.x - from.x, outY: q0.y - from.y });
    Object.assign(to, { inX: q2.x - to.x, inY: q2.y - to.y });
  } else {
    const middle = lerp(from, to, t);
    point = newPoint(middle.x, middle.y);
  }
  points.splice(segmentIndex + 1, 0, point);
  return points;
}

export function insertPoint(id, segmentIndex, t) {
  const layer = pathLayer(id);
  if (!layer) return;
  editStructure(layer, points => splitSegment(points, layer.content.closed, segmentIndex, t));
  pointIndex = segmentIndex + 1;
  changed();
}

export function deletePoint(id) {
  const layer = pathLayer(id);
  if (!layer || pointIndex === null) return;
  const removed = pointIndex;
  editStructure(layer, points => points.filter((_, index) => index !== removed));
  const { content } = layer;
  if (!content.points.length) {
    pointIndex = null;
    removeLayer(id);
    return;
  }
  if (content.points.length < 2) content.closed = false;
  pointIndex = Math.max(0, pointIndex - 1);
  changed();
}

// Klik dua kali pada titik: tanpa gagang -> gagang barengan (titik bulat) -> gagang terpisah (titik kotak) -> tanpa gagang.
export function cyclePointType(id) {
  const layer = pathLayer(id);
  if (!layer || pointIndex === null) return;
  const point = getPath(layer).points[pointIndex];
  if (!point) return;
  const hasHandles = Boolean(point.inX || point.inY || point.outX || point.outY);
  setPointType(id, !hasHandles ? 'smooth' : (point.smooth ? 'split' : 'corner'));
}

export function setClosed(id, closed) {
  const layer = pathLayer(id);
  if (!layer) return;
  // Saat pertama ditutup, isi warna dinyalakan.
  if (closed && !layer.content.closed) layer.content.fillOn = true;
  layer.content.closed = closed;
  changed();
}

export function reversePath(id) {
  const layer = pathLayer(id);
  if (!layer) return;
  editStructure(layer, points => copyValue(points).reverse().map(point => ({
    ...point, inX: point.outX, outX: point.inX, inY: point.outY, outY: point.inY
  })));
  if (pointIndex !== null) pointIndex = layer.content.points.length - 1 - pointIndex;
  changed();
}

// type: 'smooth' (gagang segaris), 'corner' (tanpa gagang), 'split' (gagang bebas).
export function setPointType(id, type) {
  const layer = pathLayer(id);
  if (!layer) return;
  editPoints(layer, points => {
    const point = points[pointIndex];
    if (!point) return;
    point.smooth = type === 'smooth';
    if (type === 'corner') Object.assign(point, { inX: 0, inY: 0, outX: 0, outY: 0 });
    if (type !== 'smooth') return;

    const { closed } = layer.content;
    const previous = points[pointIndex - 1] ?? (closed ? points.at(-1) : point);
    const next = points[pointIndex + 1] ?? (closed ? points[0] : point);
    let dirX = point.outX - point.inX;
    let dirY = point.outY - point.inY;
    if (!dirX && !dirY) {
      dirX = next.x - previous.x;
      dirY = next.y - previous.y;
    }
    const length = Math.hypot(dirX, dirY) || 1;
    const reach = (handleX, handleY, neighbor) =>
      Math.hypot(handleX, handleY) || Math.hypot(neighbor.x - point.x, neighbor.y - point.y) / 3;
    const inLength = reach(point.inX, point.inY, previous);
    const outLength = reach(point.outX, point.outY, next);
    Object.assign(point, {
      inX: -dirX / length * inLength, inY: -dirY / length * inLength,
      outX: dirX / length * outLength, outY: dirY / length * outLength
    });
  });
  changed();
}
