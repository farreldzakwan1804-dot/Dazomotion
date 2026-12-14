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

export const clampZoom = zoom => clamp(zoom, 0.1, 8);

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
  notify();
}

function pushLayer(type, label, content, props = {}) {
  let number = 1;
  while (project.layers.some(layer => layer.name === `${label} ${number}`)) number++;
  const offset = (project.layers.length % 8) * 24;
  const id = `layer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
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
  if (layer?.type !== 'audio') return;
  const { content } = layer;
  if ('start' in changes) content.start = clamp(changes.start, 0, 600);
  if ('volume' in changes) content.volume = clamp(changes.volume, 0, 2);
  if ('muted' in changes) content.muted = changes.muted === true;
  if ('fadeIn' in changes) content.fadeIn = clamp(changes.fadeIn, 0, content.duration - content.fadeOut);
  if ('fadeOut' in changes) content.fadeOut = clamp(changes.fadeOut, 0, content.duration - content.fadeIn);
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

export function removeLayer(id) {
  project.layers = project.layers.filter(layer => layer.id !== id);
  if (selectedId === id) selectedId = null;
  changed();
}

// Indeks 0 = layer paling bawah.
export function moveLayer(id, toIndex) {
  const fromIndex = project.layers.findIndex(layer => layer.id === id);
  if (fromIndex < 0) return;
  const [layer] = project.layers.splice(fromIndex, 1);
  project.layers.splice(toIndex, 0, layer);
  changed();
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
