import {
  subscribe, getProject, getSelectedLayer, getPreviewScale, getProps,
  getTool, getPointIndex, isPath, pathSegments, pathBounds, bezierPoint, getViewport, getPath
} from './state.js';
import { filterOf } from './effects.js';

const MARGIN = 12;
const ROTATE_HANDLE_DISTANCE = 36;
const LINE_HEIGHT = 1.2;
const images = new Map();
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

// Kotak pembatas dalam koordinat lokal layer; x, y = pusatnya.
export function getLayerBox(layer) {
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
  const { x, y, scaleX, scaleY, rotation } = getProps(layer);
  const angle = rotation * Math.PI / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return {
    x: view.x + (x + localX * scaleX * cos - localY * scaleY * sin) * view.fit,
    y: view.y + (y + localX * scaleX * sin + localY * scaleY * cos) * view.fit
  };
}

export function stageToLocal(layer, point) {
  const { x, y, scaleX, scaleY, rotation } = getProps(layer);
  const angle = rotation * Math.PI / 180;
  const dx = (point.x - view.x) / view.fit - x;
  const dy = (point.y - view.y) / view.fit - y;
  return {
    x: (dx * Math.cos(angle) + dy * Math.sin(angle)) / (scaleX || 0.01),
    y: (dy * Math.cos(angle) - dx * Math.sin(angle)) / (scaleY || 0.01)
  };
}

export function getHandles(layer) {
  const { scaleY, rotation } = getProps(layer);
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

function drawLayer(context, layer) {
  const props = getProps(layer);
  const content = isPath(layer) ? { ...layer.content, points: props.path } : layer.content;
  const { width, height } = getLayerBox(layer);
  context.save();
  const baseScale = Math.hypot(context.getTransform().a, context.getTransform().b);
  context.filter = filterOf(props, baseScale);
  context.globalAlpha = props.opacity;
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
  points.forEach((point, index) =>
    dot(at(point), !closed && index === 0 ? 7 : 5, index === selected, true));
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
    const project = getProject();
    if (!computeView()) return;
    const { fit } = view;
    Object.assign(canvas.style, {
      left: `${view.x}px`, top: `${view.y}px`,
      width: `${project.width * fit}px`, height: `${project.height * fit}px`
    });

    // Skala pratinjau = resolusi render, ukuran tampilan tetap.
    const scale = getPreviewScale();
    resize(canvas, Math.round(project.width * scale), Math.round(project.height * scale));
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.fillStyle = project.background ?? '#ffffff';
    context.fillRect(0, 0, project.width, project.height);
    for (const layer of project.layers) {
      if (layer.visible && layer.type !== 'audio') drawLayer(context, layer);
    }

    const pixelRatio = window.devicePixelRatio || 1;
    resize(overlay, Math.round(stage.clientWidth * pixelRatio), Math.round(stage.clientHeight * pixelRatio));
    overlayContext.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    overlayContext.clearRect(0, 0, stage.clientWidth, stage.clientHeight);
    const selected = getSelectedLayer();
    if (!selected?.visible || selected.type === 'audio') return;
    if (getTool() !== 'pen') drawSelection(overlayContext, selected);
    else if (isPath(selected)) drawPen(overlayContext, selected);
  }

  requestDraw = () => { frame ||= requestAnimationFrame(draw); };
  subscribe(requestDraw);
  new ResizeObserver(requestDraw).observe(stage);
}
