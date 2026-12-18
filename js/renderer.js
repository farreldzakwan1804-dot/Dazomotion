import {
  subscribe, getProject, getSelectedLayer, getPreviewScale, getProps,
  getTool, getPointIndex, isPath, pathSegments, pathBounds, bezierPoint, getViewport, getPath, getWorldProps, getChildren, getTime, isPlaying,
  getSpan, isActive, isLive
} from './state.js';
import { filterOf } from './effects.js';

const MARGIN = 12;
const ROTATE_HANDLE_DISTANCE = 36;
const LINE_HEIGHT = 1.2;
const images = new Map();
const videos = new Map();
let stageEnabled = true;
const measureContext = document.createElement('canvas').getContext('2d');
let view = { x: 0, y: 0, fit: 1 };
let requestDraw = () => {};
let hover = null;
let computeViewImpl = () => false;

// Hitung ulang view sekarang (dipakai zoom agar tidak memakai view usang).
export function refreshView() {
  return computeViewImpl();
}

// Pemetaan koordinat proyek ke piksel CSS di dalam #stage.
export function getView() {
  return view;
}

function textFont(content) {
  return `${content.fontSize}px system-ui, sans-serif`;
}

// Posisi kursor untuk pratinjau segmen berikutnya (hanya mouse).
export function setHover(point) {
  hover = point;
  requestDraw();
}

// Kotak pembatas grup = gabungan kotak anak, dalam koordinat lokal grup.
function groupBox(group) {
  const xs = [];
  const ys = [];
  for (const child of getChildren(group.id)) {
    if (!child.visible || child.type === 'audio' || !isActive(child)) continue;
    const box = getLayerBox(child);
    const { x, y, scaleX, scaleY, rotation } = getProps(child);
    const angle = rotation * Math.PI / 180;
    for (const [dirX, dirY] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const localX = (box.x + dirX * box.width / 2) * scaleX;
      const localY = (box.y + dirY * box.height / 2) * scaleY;
      xs.push(x + localX * Math.cos(angle) - localY * Math.sin(angle));
      ys.push(y + localX * Math.sin(angle) + localY * Math.cos(angle));
    }
  }
  if (!xs.length) return { x: 0, y: 0, width: 0, height: 0 };
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return { x: (left + right) / 2, y: (top + bottom) / 2, width: right - left, height: bottom - top };
}

// Kotak pembatas dalam koordinat lokal layer; x, y = pusatnya.
export function getLayerBox(layer) {
  if (layer.type === 'group') return groupBox(layer);
  const { content } = layer;
  if (isPath(layer)) return pathBounds(getPath(layer));
  if (layer.type !== 'text') return { x: 0, y: 0, width: content.width, height: content.height };
  measureContext.font = textFont(content);
  const lines = content.text.split('\n');
  return {
    x: 0,
    y: 0,
    width: Math.max(content.fontSize, ...lines.map(line => measureContext.measureText(line).width)),
    height: lines.length * content.fontSize * LINE_HEIGHT
  };
}

export function localToStage(layer, localX, localY) {
  const { x, y, scaleX, scaleY, rotation } = getWorldProps(layer);
  const angle = rotation * Math.PI / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return {
    x: view.x + (x + localX * scaleX * cos - localY * scaleY * sin) * view.fit,
    y: view.y + (y + localX * scaleX * sin + localY * scaleY * cos) * view.fit
  };
}

export function stageToLocal(layer, point) {
  const { x, y, scaleX, scaleY, rotation } = getWorldProps(layer);
  const angle = rotation * Math.PI / 180;
  const dx = (point.x - view.x) / view.fit - x;
  const dy = (point.y - view.y) / view.fit - y;
  return {
    x: (dx * Math.cos(angle) + dy * Math.sin(angle)) / (scaleX || 0.01),
    y: (dy * Math.cos(angle) - dx * Math.sin(angle)) / (scaleY || 0.01)
  };
}

export function getHandles(layer) {
  const { scaleY, rotation } = getWorldProps(layer);
  const box = getLayerBox(layer);
  const toStage = (dirX, dirY) =>
    localToStage(layer, box.x + dirX * box.width / 2, box.y + dirY * box.height / 2);
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([dirX, dirY]) => toStage(dirX, dirY));
  const top = toStage(0, -1);
  const angle = rotation * Math.PI / 180;
  const distance = ROTATE_HANDLE_DISTANCE * (Math.sign(scaleY) || 1);
  const rotate = { x: top.x + Math.sin(angle) * distance, y: top.y - Math.cos(angle) * distance };
  return { corners, top, rotate, center: toStage(0, 0) };
}

function buildPath(content) {
  const path = new Path2D();
  const [first] = content.points;
  if (!first) return path;
  path.moveTo(first.x, first.y);
  for (const [from, to] of pathSegments(content)) {
    path.bezierCurveTo(from.x + from.outX, from.y + from.outY, to.x + to.inX, to.y + to.inY, to.x, to.y);
  }
  if (content.closed) path.closePath();
  return path;
}

// Apakah titik lokal mengenai isi atau garis path (tolerance dalam satuan lokal).
export function hitPath(layer, local, tolerance) {
  const content = getPath(layer);
  const path = buildPath(content);
  measureContext.lineWidth = Math.max(content.strokeWidth, tolerance * 2);
  return (content.fillOn && measureContext.isPointInPath(path, local.x, local.y))
    || measureContext.isPointInStroke(path, local.x, local.y);
}

// Titik terdekat pada path, diukur dalam piksel layar.
export function nearestOnPath(layer, point) {
  let best = { distance: Infinity };
  pathSegments(getPath(layer)).forEach(([from, to], index) => {
    for (let step = 1; step < 48; step++) {
      const local = bezierPoint(from, to, step / 48);
      const stage = localToStage(layer, local.x, local.y);
      const distance = Math.hypot(stage.x - point.x, stage.y - point.y);
      if (distance < best.distance) best = { distance, index, t: step / 48 };
    }
  });
  return best;
}

function getImage(src) {
  let image = images.get(src);
  if (!image) {
    image = new Image();
    image.onload = () => requestDraw();
    image.src = src;
    images.set(src, image);
  }
  return image;
}

// Satu elemen <video> per layer; suara diputar lewat audio.js, jadi elemen ini dibisukan.
function videoFor(layer) {
  const { src } = layer.content;
  let entry = videos.get(layer.id);
  if (entry?.src !== src) {
    if (entry) releaseVideo(layer.id);
    const element = document.createElement('video');
    element.muted = true;
    element.playsInline = true;
    element.preload = 'auto';
    for (const name of ['loadeddata', 'seeked']) element.addEventListener(name, () => requestDraw());
    entry = { element, src, url: null };
    videos.set(layer.id, entry);
    fetch(src).then(response => response.blob()).then(blob => {
      if (videos.get(layer.id) !== entry) return;
      entry.url = URL.createObjectURL(blob);
      element.src = entry.url;
    });
  }
  return entry;
}

function releaseVideo(id) {
  const entry = videos.get(id);
  entry.element.pause();
  if (entry.url) URL.revokeObjectURL(entry.url);
  videos.delete(id);
}

// Detik di dalam file video untuk waktu proyek `time`, atau null bila layer tidak tampil saat itu.
function videoTime(layer, time) {
  if (!layer.visible || !isLive(layer, time)) return null;
  return time - getSpan(layer).start + (layer.content.offset ?? 0);
}

// Video terpisah dari penghitung waktu proyek: putar saat Play, lompat ke frame saat scrub.
function syncVideos() {
  const layers = getProject().layers.filter(layer => layer.type === 'video');
  for (const id of [...videos.keys()]) {
    if (!layers.some(layer => layer.id === id)) releaseVideo(id);
  }
  const time = getTime();
  const playing = isPlaying();
  for (const layer of layers) {
    const entry = videoFor(layer);
    const { element } = entry;
    if (!element.src) continue;
    // Lompat hanya bila target baru; currentTime sebenarnya dibulatkan ke frame, jadi tidak dipakai sebagai pembanding.
    const seek = target => {
      if (Math.abs(target - (entry.target ?? -1)) <= 0.001) return;
      element.currentTime = target;
      entry.target = target;
    };
    const local = videoTime(layer, time);
    if (local === null) {
      if (!element.paused) element.pause();
      continue;
    }
    if (playing) {
      if (Math.abs(element.currentTime - local) > 0.2) {
        element.currentTime = local;
        entry.target = local;
      }
      if (element.paused) element.play().catch(() => {});
    } else {
      if (!element.paused) element.pause();
      seek(local);
    }
  }
}

// Frame video yang sedang tampil, atau null bila di luar klip atau belum siap.
function videoFrame(layer) {
  const element = videos.get(layer.id)?.element;
  return element && element.readyState >= 2 && videoTime(layer, getTime()) !== null ? element : null;
}

function paintProject(context, project) {
  context.fillStyle = project.background ?? '#ffffff';
  context.fillRect(0, 0, project.width, project.height);
  drawLayers(context, null);
}

// Gambar satu frame proyek ke kanvas lain (ekspor); proyek dipas ke tengah, sisa diisi warna latar.
export function renderFrame(context, width, height) {
  const project = getProject();
  syncVideos();
  const scale = Math.min(width / project.width, height / project.height);
  context.save();
  context.fillStyle = project.background ?? '#ffffff';
  context.fillRect(0, 0, width, height);
  context.translate((width - project.width * scale) / 2, (height - project.height * scale) / 2);
  context.scale(scale, scale);
  context.beginPath();
  context.rect(0, 0, project.width, project.height);
  context.clip();
  paintProject(context, project);
  context.restore();
}

// Kanvas panggung dimatikan selama ekspor agar tidak menggambar dua kali.
export function setStageEnabled(enabled) {
  stageEnabled = enabled;
  requestDraw();
}

// Tunggu gambar dan video siap sebelum merekam.
export function preloadMedia() {
  const { layers } = getProject();
  const waits = layers.flatMap(layer => {
    if (layer.type === 'image') {
      const image = getImage(layer.content.src);
      return image.complete ? [] : [new Promise(resolve => {
        image.addEventListener('load', resolve, { once: true });
        image.addEventListener('error', resolve, { once: true });
      })];
    }
    if (layer.type === 'video') {
      const { element } = videoFor(layer);
      return element.readyState >= 2 ? [] : [new Promise(resolve => {
        element.addEventListener('loadeddata', resolve, { once: true });
        setTimeout(resolve, 10000);
      })];
    }
    return [];
  });
  return Promise.all(waits);
}

function drawLayers(context, parentId) {
  for (const layer of getChildren(parentId)) {
    if (layer.visible && layer.type !== 'audio' && isActive(layer)) drawLayer(context, layer);
  }
}

function drawLayer(context, layer) {
  const props = getProps(layer);
  if (layer.type === 'group') {
    context.save();
    context.globalAlpha *= props.opacity;
    context.translate(props.x, props.y);
    context.rotate(props.rotation * Math.PI / 180);
    context.scale(props.scaleX, props.scaleY);
    drawLayers(context, layer.id);
    context.restore();
    return;
  }
  const content = isPath(layer) ? { ...layer.content, points: props.path } : layer.content;
  const { width, height } = getLayerBox(layer);
  context.save();
  const baseScale = Math.hypot(context.getTransform().a, context.getTransform().b);
  context.filter = filterOf(props, baseScale);
  context.globalAlpha *= props.opacity;
  context.translate(props.x, props.y);
  context.rotate(props.rotation * Math.PI / 180);
  context.scale(props.scaleX, props.scaleY);

  if (isPath(layer)) {
    const path = buildPath(content);
    if (content.fillOn) {
      context.fillStyle = props.fill;
      context.fill(path);
    }
    if (content.strokeWidth > 0) {
      context.strokeStyle = content.stroke;
      context.lineWidth = content.strokeWidth;
      context.lineCap = content.cap;
      context.lineJoin = content.join;
      context.setLineDash(content.dash > 0 ? [content.dash, content.gap] : []);
      context.stroke(path);
    }
  } else if (layer.type === 'shape') {
    context.fillStyle = props.fill;
    context.beginPath();
    if (content.shape === 'ellipse') context.ellipse(0, 0, width / 2, height / 2, 0, 0, Math.PI * 2);
    else context.rect(-width / 2, -height / 2, width, height);
    context.fill();
  } else if (layer.type === 'text') {
    context.fillStyle = props.fill;
    context.font = textFont(content);
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    const lineHeight = content.fontSize * LINE_HEIGHT;
    content.text.split('\n').forEach((line, index) => {
      context.fillText(line, 0, -height / 2 + lineHeight * (index + 0.5));
    });
  } else if (layer.type === 'image') {
    const image = getImage(content.src);
    if (image.complete && image.naturalWidth) {
      context.drawImage(image, -width / 2, -height / 2, width, height);
    }
  } else if (layer.type === 'video') {
    const frame = videoFrame(layer);
    if (frame) context.drawImage(frame, -width / 2, -height / 2, width, height);
  }
  context.restore();
}

function drawSelection(context, layer) {
  const { corners, top, rotate } = getHandles(layer);
  context.strokeStyle = '#4f8cff';
  context.fillStyle = '#ffffff';
  context.lineWidth = 2;

  context.beginPath();
  corners.forEach((point, index) => context[index ? 'lineTo' : 'moveTo'](point.x, point.y));
  context.closePath();
  context.moveTo(top.x, top.y);
  context.lineTo(rotate.x, rotate.y);
  context.stroke();

  for (const point of [...corners, rotate]) {
    context.beginPath();
    context.arc(point.x, point.y, 7, 0, Math.PI * 2);
    context.fill();
    context.stroke();
  }
}

function drawPen(context, layer) {
  const content = getPath(layer);
  const { points, closed } = content;
  const selected = getPointIndex();
  const at = (point, dx = 0, dy = 0) => localToStage(layer, point.x + dx, point.y + dy);
  const curve = (from, to) => {
    const [a, b, c] = [at(from, from.outX, from.outY), at(to, to.inX, to.inY), at(to)];
    context.bezierCurveTo(a.x, a.y, b.x, b.y, c.x, c.y);
  };
  const dot = (position, radius, filled, square) => {
    context.fillStyle = filled ? '#4f8cff' : '#ffffff';
    context.beginPath();
    if (square) context.rect(position.x - radius, position.y - radius, radius * 2, radius * 2);
    else context.arc(position.x, position.y, radius, 0, Math.PI * 2);
    context.fill();
    context.stroke();
  };

  context.strokeStyle = '#4f8cff';
  context.lineWidth = 1.5;
  context.beginPath();
  if (points.length) context.moveTo(at(points[0]).x, at(points[0]).y);
  for (const [from, to] of pathSegments(content)) curve(from, to);
  context.stroke();

  const last = points.at(-1);
  if (hover && !closed && last && selected === points.length - 1) {
    const start = at(last);
    const control = at(last, last.outX, last.outY);
    context.setLineDash([4, 4]);
    context.beginPath();
    context.moveTo(start.x, start.y);
    context.quadraticCurveTo(control.x, control.y, hover.x, hover.y);
    context.stroke();
    context.setLineDash([]);
  }

  const active = points[selected];
  if (active) {
    for (const [dx, dy] of [[active.inX, active.inY], [active.outX, active.outY]]) {
      if (!dx && !dy) continue;
      const anchor = at(active);
      const handle = at(active, dx, dy);
      context.beginPath();
      context.moveTo(anchor.x, anchor.y);
      context.lineTo(handle.x, handle.y);
      context.stroke();
      dot(handle, 6, false, false);
    }
  }
  // Titik pertama path terbuka dibuat lebih besar sebagai target penutup.
  // Kotak = gagang terpisah; bulat = tanpa gagang atau gagang barengan.
  points.forEach((point, index) => {
    const hasHandles = Boolean(point.inX || point.inY || point.outX || point.outY);
    dot(at(point), !closed && index === 0 ? 7 : 5, index === selected, hasHandles && !point.smooth);
  });
}

export function initRenderer(canvas, overlay) {
  const stage = canvas.parentElement;
  const context = canvas.getContext('2d');
  const overlayContext = overlay.getContext('2d');
  let frame = 0;

  // Mengubah width/height mengosongkan kanvas, jadi hanya bila berbeda.
  function resize(target, width, height) {
    if (target.width !== width) target.width = width;
    if (target.height !== height) target.height = height;
  }

  function computeView() {
    const project = getProject();
    const availableWidth = stage.clientWidth - MARGIN * 2;
    const availableHeight = stage.clientHeight - MARGIN * 2;
    if (availableWidth <= 0 || availableHeight <= 0) return false;
    const { zoom, panX, panY } = getViewport();
    const fit = Math.min(availableWidth / project.width, availableHeight / project.height) * zoom;
    view = {
      x: (stage.clientWidth - project.width * fit) / 2 + panX,
      y: (stage.clientHeight - project.height * fit) / 2 + panY,
      fit
    };
    return true;
  }
  computeViewImpl = computeView;

  function draw() {
    frame = 0;
    if (!stageEnabled) return;
    const project = getProject();
    if (!computeView()) return;
    syncVideos();
    const { fit } = view;
    // Kanvas seukuran panggung dan hanya menggambar bagian yang terlihat, jadi tetap tajam pada zoom tinggi.
    // Skala pratinjau = resolusi render (100/50/25%), ukuran tampilan tetap.
    const pixelRatio = window.devicePixelRatio || 1;
    const quality = getPreviewScale() * pixelRatio;
    Object.assign(canvas.style, { left: '0px', top: '0px', width: `${stage.clientWidth}px`, height: `${stage.clientHeight}px` });
    resize(canvas, Math.max(1, Math.round(stage.clientWidth * quality)), Math.max(1, Math.round(stage.clientHeight * quality)));
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.setTransform(quality * fit, 0, 0, quality * fit, quality * view.x, quality * view.y);
    context.save();
    context.beginPath();
    context.rect(0, 0, project.width, project.height);
    context.clip();
    paintProject(context, project);
    context.restore();
    context.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    context.lineWidth = 1 / (quality * fit);
    context.strokeRect(0, 0, project.width, project.height);

    resize(overlay, Math.round(stage.clientWidth * pixelRatio), Math.round(stage.clientHeight * pixelRatio));
    overlayContext.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    overlayContext.clearRect(0, 0, stage.clientWidth, stage.clientHeight);
    const selected = getSelectedLayer();
    if (!selected?.visible || selected.type === 'audio' || !isLive(selected)) return;
    // Path terpilih menampilkan titik dan gagangnya (tanpa kotak ukuran); layer lain memakai kotak ukuran.
    if (isPath(selected)) drawPen(overlayContext, selected);
    else if (getTool() !== 'pen') drawSelection(overlayContext, selected);
  }

  requestDraw = () => { frame ||= requestAnimationFrame(draw); };
  subscribe(requestDraw);
  new ResizeObserver(requestDraw).observe(stage);
}
