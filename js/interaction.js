import {
  getProject, getSelectedLayer, selectLayer, updateProps, setPlaying, isPlaying,
  getTool, setTool, isPath, getPointIndex, getAngleSnap, selectPoint,
  startPath, appendPoint, setPoint, insertPoint, deletePoint, setClosed,
  getViewport, setViewport, clampZoom, getPath, getWorldProps, getChildren, getRootLayer, isInteractive,
  worldToLocalProps, getHandleLinked, cyclePointType
} from './state.js';
import { undo, redo } from './history.js';
import {
  getView, getHandles, getLayerBox, localToStage, stageToLocal, hitPath, nearestOnPath, setHover, refreshView
} from './renderer.js';

const HANDLE_RADIUS = 22;
const MIN_HIT_HALF = 16;
const MIN_SCALE = 0.02;
const DRAG_THRESHOLD = 3;
const HANDLE_HIT = 20;
const SEGMENT_HIT = 14;

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// Posisi penunjuk relatif ke pusat objek (piksel layar, tanpa rotasi).
function offsetFromCenter(props, point) {
  const view = getView();
  const dx = point.x - (view.x + props.x * view.fit);
  const dy = point.y - (view.y + props.y * view.fit);
  const angle = -props.rotation * Math.PI / 180;
  return {
    x: dx * Math.cos(angle) - dy * Math.sin(angle),
    y: dx * Math.sin(angle) + dy * Math.cos(angle)
  };
}

function hitHandle(layer, point) {
  if (!layer || layer.type === 'audio' || !isInteractive(layer)) return null;
  const { corners, rotate, center } = getHandles(layer);
  if (distance(point, rotate) <= HANDLE_RADIUS) return 'rotate';
  // Pada objek kecil, area dekat pusat tetap untuk menggeser.
  const onCorner = corners.some(corner => {
    const toCorner = distance(point, corner);
    return toCorner <= HANDLE_RADIUS && toCorner < distance(point, center);
  });
  return onCorner ? 'resize' : null;
}

function isHit(layer, point) {
  if (!layer || layer.type === 'audio' || !isInteractive(layer)) return false;
  if (layer.type === 'group') return getChildren(layer.id).some(child => isHit(child, point));
  const { fit } = getView();
  const props = getWorldProps(layer);
  const local = stageToLocal(layer, point);
  // Skala layar per satuan lokal.
  const scaleX = Math.abs(props.scaleX) * fit || 0.01;
  const scaleY = Math.abs(props.scaleY) * fit || 0.01;
  if (isPath(layer)) return hitPath(layer, local, SEGMENT_HIT / Math.min(scaleX, scaleY));
  const box = getLayerBox(layer);
  return Math.abs(local.x - box.x) <= Math.max(box.width / 2, MIN_HIT_HALF / scaleX)
    && Math.abs(local.y - box.y) <= Math.max(box.height / 2, MIN_HIT_HALF / scaleY);
}

// Mengenai isi grup = memilih grup terluar, bukan anaknya.
function hitLayer(point) {
  const leaf = getProject().layers.findLast(layer => layer.type !== 'group' && isHit(layer, point));
  return leaf ? getRootLayer(leaf) : null;
}

function scaled(start, ratio) {
  return (Math.sign(start) || 1) * Math.max(MIN_SCALE, Math.abs(start) * ratio);
}

function dragChanges(drag, point) {
  const { props, start } = drag;
  const view = getView();

  if (drag.mode === 'move') {
    return {
      x: Math.round(props.x + (point.x - start.x) / view.fit),
      y: Math.round(props.y + (point.y - start.y) / view.fit)
    };
  }

  if (drag.mode === 'rotate') {
    const centerX = view.x + props.x * view.fit;
    const centerY = view.y + props.y * view.fit;
    const delta = Math.atan2(point.y - centerY, point.x - centerX)
      - Math.atan2(start.y - centerY, start.x - centerX);
    // Normalisasi agar tidak melompat 360° saat melewati batas atan2.
    const wrapped = Math.atan2(Math.sin(delta), Math.cos(delta));
    return { rotation: Math.round((props.rotation + wrapped * 180 / Math.PI) * 10) / 10 };
  }

  const from = offsetFromCenter(props, start);
  const to = offsetFromCenter(props, point);
  let ratioX = Math.abs(to.x) / Math.max(Math.abs(from.x), 1);
  let ratioY = Math.abs(to.y) / Math.max(Math.abs(from.y), 1);
  if (drag.keepAspect) {
    ratioX = ratioY = Math.hypot(to.x, to.y) / Math.max(Math.hypot(from.x, from.y), 1);
  }
  return { scaleX: scaled(props.scaleX, ratioX), scaleY: scaled(props.scaleY, ratioY) };
}

/* Pen tool */

const editablePath = () => {
  const layer = getSelectedLayer();
  return isPath(layer) && layer.visible && !layer.locked ? layer : null;
};

// Kunci arah vektor ke kelipatan 45°.
function snapAngle(x, y, enabled) {
  if (!enabled) return { x, y };
  const step = Math.PI / 4;
  const angle = Math.round(Math.atan2(y, x) / step) * step;
  const length = Math.hypot(x, y);
  return { x: Math.cos(angle) * length, y: Math.sin(angle) * length };
}

// Titik jangkar atau gagang path yang terkena ketukan (dipakai pen tool dan edit langsung saat path terpilih).
function pointHit(layer, point, allowClose) {
  const { points, closed } = getPath(layer);
  const selected = getPointIndex();
  const toStage = (anchor, dx = 0, dy = 0) => localToStage(layer, anchor.x + dx, anchor.y + dy);

  const active = points[selected];
  if (active) {
    const anchorDistance = distance(point, toStage(active));
    for (const side of ['out', 'in']) {
      const dx = active[`${side}X`];
      const dy = active[`${side}Y`];
      if (!dx && !dy) continue;
      const handleDistance = distance(point, toStage(active, dx, dy));
      if (handleDistance <= HANDLE_HIT && handleDistance < anchorDistance) {
        return { mode: 'handle', id: layer.id, index: selected, side };
      }
    }
  }

  const distances = points.map(anchor => distance(point, toStage(anchor)));
  const nearest = distances.indexOf(Math.min(...distances));
  if (distances[nearest] > HANDLE_RADIUS) return null;
  const canClose = allowClose && !closed && nearest === 0 && points.length > 1 && selected === points.length - 1;
  selectPoint(nearest);
  return { mode: 'anchor', id: layer.id, index: nearest, canClose, origin: { ...points[nearest] } };
}

// Menentukan aksi dari posisi ketukan. Mengembalikan data drag, atau null.
function penDown(point, snap) {
  const layer = editablePath();
  const view = getView();
  const startNew = () => {
    startPath((point.x - view.x) / view.fit, (point.y - view.y) / view.fit);
    return { mode: 'create', id: getSelectedLayer().id, index: 0 };
  };
  // Mengetuk path lain saat pen aktif = berpindah mengedit path itu, bukan menggambar baru.
  const switchPath = () => {
    const other = hitLayer(point);
    if (!isPath(other) || other.id === layer?.id) return false;
    selectLayer(other.id);
    setTool('pen');
    return true;
  };
  if (!layer) return switchPath() ? null : startNew();

  const hit = pointHit(layer, point, true);
  if (hit) return hit;

  const { points, closed } = getPath(layer);
  const selected = getPointIndex();
  const segment = nearestOnPath(layer, point);
  if (segment.distance <= SEGMENT_HIT) {
    insertPoint(layer.id, segment.index, segment.t);
    const index = getPointIndex();
    return { mode: 'anchor', id: layer.id, index, inserted: true, origin: { ...getPath(layer).points[index] } };
  }

  if (switchPath()) return null;
  if (closed) {
    if (selected === null) return startNew();
    selectPoint(null);
    return null;
  }
  let local = stageToLocal(layer, point);
  const last = points.at(-1);
  const offset = snapAngle(local.x - last.x, local.y - last.y, snap);
  local = { x: last.x + offset.x, y: last.y + offset.y };
  appendPoint(layer.id, local.x, local.y);
  return { mode: 'create', id: layer.id, index: points.length - 1 };
}

function penMove(drag, point, event) {
  const layer = editablePath();
  const target = layer?.id === drag.id ? getPath(layer).points[drag.index] : null;
  if (!target) return;
  const local = stageToLocal(layer, point);
  const snap = event.shiftKey || getAngleSnap();

  if (drag.mode === 'anchor') {
    const from = stageToLocal(layer, drag.start);
    const move = snapAngle(local.x - from.x, local.y - from.y, snap);
    setPoint(drag.id, drag.index, { x: drag.origin.x + move.x, y: drag.origin.y + move.y });
    return;
  }

  const { x, y } = snapAngle(local.x - target.x, local.y - target.y, snap);
  if (drag.mode === 'create') {
    // Gagang awal selalu simetris; mode barengan/terpisah menentukan apakah keduanya terus berpasangan.
    setPoint(drag.id, drag.index, { outX: x, outY: y, inX: -x, inY: -y, smooth: getHandleLinked() });
    return;
  }

  const other = drag.side === 'out' ? 'in' : 'out';
  const changes = { [`${drag.side}X`]: x, [`${drag.side}Y`]: y };
  // Alt memisahkan gagang; titik halus menjaga gagang lawan tetap segaris.
  if (event.altKey) changes.smooth = false;
  else if (target.smooth) {
    const scale = Math.hypot(target[`${other}X`], target[`${other}Y`]) / (Math.hypot(x, y) || 1);
    changes[`${other}X`] = -x * scale;
    changes[`${other}Y`] = -y * scale;
  }
  setPoint(drag.id, drag.index, changes);
}

function penUp(drag) {
  if (drag.moved) return;
  if (drag.canClose) setClosed(drag.id, true);
  else if (drag.cycle) cyclePointType(drag.id);
}

function penKey(event) {
  const layer = editablePath();
  const index = getPointIndex();
  const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

  if (event.key === 'Escape' || event.key === 'Enter') setTool('select');
  else if (!layer || index === null) return;
  else if (event.key === 'Delete' || event.key === 'Backspace') deletePoint(layer.id);
  else if (arrows[event.key]) {
    const step = event.shiftKey ? 10 : 1;
    const { x, y } = getPath(layer).points[index];
    const [dx, dy] = arrows[event.key];
    setPoint(layer.id, index, { x: x + dx * step, y: y + dy * step });
  } else return;
  event.preventDefault();
}

function initShortcuts() {
  window.addEventListener('keydown', event => {
    if (document.querySelector('dialog[open]')) return;
    // Di kolom ketik, biarkan perilaku bawaan browser.
    if (event.target.closest('textarea, select, input:not([type=color])')) return;
    if (!(event.ctrlKey || event.metaKey)) {
      if (event.key.toLowerCase() === 'p') setTool(getTool() === 'pen' ? 'select' : 'pen');
      // Enter/Spasi pada tombol tetap menekan tombol itu.
      else if ((getTool() === 'pen' || (editablePath() && getPointIndex() !== null))
        && !(event.key === 'Enter' && event.target.closest('button'))) penKey(event);
      return;
    }
    const key = event.key.toLowerCase();
    if (key === 'z' && !event.shiftKey) undo();
    else if (key === 'y' || key === 'z') redo();
    else return;
    event.preventDefault();
  });
}

export function initInteraction(stage) {
  initShortcuts();
  let drag = null;
  let lastTap = null;

  const stagePoint = event => {
    const rect = stage.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  /* Zoom dan geser kanvas: roda mouse, cubit dua jari, geser dua jari, tombol tengah mouse. */
  const pointers = new Map();
  let gesture = null;
  let panning = null;
  // Tahan Spasi lalu seret = geser kanvas; ketuk Spasi saja = play/pause.
  let spaceHeld = false;
  let spacePanned = false;

  const spaceBlocked = event => document.querySelector('dialog[open]')
    || event.target.closest('textarea, select, input:not([type=color]), button');
  window.addEventListener('keydown', event => {
    if (event.code !== 'Space' || spaceBlocked(event)) return;
    event.preventDefault();
    if (event.repeat || spaceHeld) return;
    spaceHeld = true;
    spacePanned = false;
    stage.style.cursor = 'grab';
  });
  window.addEventListener('keyup', event => {
    if (event.code !== 'Space' || !spaceHeld) return;
    spaceHeld = false;
    stage.style.cursor = '';
    if (!spacePanned) setPlaying(!isPlaying());
  });
  window.addEventListener('blur', () => { spaceHeld = false; });

  // Titik kanvas di bawah `point` dipindahkan ke `anchor` sambil diperbesar.
  function zoomAround(point, nextZoom, anchor = point) {
    refreshView();
    const { x, y, fit } = getView();
    const target = clampZoom(nextZoom);
    const ratio = target / getViewport().zoom;
    const { width, height } = getProject();
    setViewport({
      zoom: target,
      panX: anchor.x - (point.x - x) * ratio - (stage.clientWidth - width * fit * ratio) / 2,
      panY: anchor.y - (point.y - y) * ratio - (stage.clientHeight - height * fit * ratio) / 2
    });
  }

  const midpoint = ([a, b]) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

  stage.addEventListener('wheel', event => {
    if (event.target.closest('#pen-bar')) return;
    event.preventDefault();
    const step = event.deltaMode === 1 ? 0.05 : 0.0015;
    zoomAround(stagePoint(event), getViewport().zoom * Math.exp(-event.deltaY * step));
  }, { passive: false });

  stage.addEventListener('pointerdown', event => {
    if (event.target.closest('#pen-bar')) return;
    pointers.set(event.pointerId, stagePoint(event));
    document.activeElement?.blur();
    const spacePan = spaceHeld && event.button === 0;
    if (event.pointerType === 'mouse' && (event.button === 1 || spacePan)) {
      event.preventDefault();
      spacePanned = true;
      stage.style.cursor = 'grabbing';
      panning = { pointerId: event.pointerId, last: stagePoint(event) };
      stage.setPointerCapture(event.pointerId);
    } else if (pointers.size === 2 && !gesture) {
      const points = [...pointers.values()];
      gesture = { mid: midpoint(points), dist: Math.max(1, distance(...points)) };
      drag = null;
      setHover(null);
    }
  });

  stage.addEventListener('pointermove', event => {
    if (pointers.has(event.pointerId)) pointers.set(event.pointerId, stagePoint(event));
    if (gesture && pointers.size === 2) {
      const points = [...pointers.values()];
      const mid = midpoint(points);
      const dist = Math.max(1, distance(...points));
      zoomAround(gesture.mid, getViewport().zoom * dist / gesture.dist, mid);
      gesture = { mid, dist };
    } else if (panning?.pointerId === event.pointerId) {
      const point = stagePoint(event);
      const { panX, panY } = getViewport();
      setViewport({ panX: panX + point.x - panning.last.x, panY: panY + point.y - panning.last.y });
      panning.last = point;
    }
  });

  const endPointer = event => {
    pointers.delete(event.pointerId);
    if (pointers.size < 2) gesture = null;
    if (panning?.pointerId === event.pointerId) {
      panning = null;
      stage.style.cursor = spaceHeld ? 'grab' : '';
    }
  };
  // Cegah autoscroll bawaan browser pada tombol tengah.
  stage.addEventListener('mousedown', event => { if (event.button === 1) event.preventDefault(); });
  stage.addEventListener('pointerup', endPointer);
  stage.addEventListener('pointercancel', endPointer);

  stage.addEventListener('pointerdown', event => {
    if (gesture || panning || drag || event.button !== 0 || event.target.closest('#pen-bar')) return;
    setPlaying(false);
    const point = stagePoint(event);
    // Ketuk dua kali: pada titik = ganti jenis titik; pada garis path terpilih = tambah titik.
    const now = performance.now();
    const doubleTap = Boolean(lastTap) && now - lastTap.time < 350 && distance(point, lastTap) < 14;
    lastTap = { time: now, x: point.x, y: point.y };
    if (getTool() === 'pen') {
      const action = penDown(point, event.shiftKey || getAngleSnap());
      if (!action) return;
      drag = {
        ...action, pen: true, cycle: doubleTap && action.mode === 'anchor' && !action.inserted,
        pointerId: event.pointerId, start: point, moved: false
      };
      stage.setPointerCapture(event.pointerId);
      return;
    }
    let layer = getSelectedLayer();
    // Path terpilih: titik dan gagangnya bisa langsung digeser.
    const editable = editablePath();
    if (editable && layer === editable) {
      let action = pointHit(editable, point, false);
      const segment = action ? null : nearestOnPath(editable, point);
      if (segment && doubleTap && segment.distance <= SEGMENT_HIT) {
        insertPoint(editable.id, segment.index, segment.t);
        const index = getPointIndex();
        action = { mode: 'anchor', id: editable.id, index, inserted: true, origin: { ...getPath(editable).points[index] } };
      }
      if (action) {
        drag = {
          ...action, pen: true, cycle: doubleTap && action.mode === 'anchor' && !action.inserted,
          pointerId: event.pointerId, start: point, moved: false
        };
        stage.setPointerCapture(event.pointerId);
        return;
      }
    }
    // Path tidak memakai kotak ukuran; bentuknya diubah lewat titik.
    let mode = isPath(layer) ? null : hitHandle(layer, point);
    if (!mode) {
      // Layer terpilih diutamakan, supaya menggeser tidak pindah ke layer lain yang menumpuk.
      layer = isHit(layer, point) ? layer : hitLayer(point);
      selectLayer(layer?.id ?? null);
      if (!layer) return;
      mode = 'move';
    }
    drag = {
      pointerId: event.pointerId, id: layer.id, mode, start: point,
      props: getWorldProps(layer), keepAspect: !['shape', 'group'].includes(layer.type), moved: false
    };
    stage.setPointerCapture(event.pointerId);
  });

  stage.addEventListener('pointermove', event => {
    const point = stagePoint(event);
    if (!drag && (spaceHeld || panning)) return;
    if (!drag) {
      if (getTool() === 'pen') {
        stage.style.cursor = 'crosshair';
        setHover(event.pointerType === 'mouse' ? point : null);
      } else if (event.pointerType === 'mouse') {
        const selected = getSelectedLayer();
        const handle = isPath(selected) ? null : hitHandle(selected, point);
        const cursors = { rotate: 'grab', resize: 'nwse-resize' };
        stage.style.cursor = cursors[handle] ?? (hitLayer(point) ? 'move' : 'default');
      }
      return;
    }
    if (event.pointerId !== drag.pointerId) return;
    drag.moved ||= distance(point, drag.start) > DRAG_THRESHOLD;
    if (!drag.moved) return;
    if (drag.pen) {
      setHover(null);
      penMove(drag, point, event);
    } else {
      const layer = getProject().layers.find(item => item.id === drag.id);
      if (layer) updateProps(drag.id, worldToLocalProps(layer, dragChanges(drag, point)));
    }
  });

  const endDrag = event => {
    if (event.pointerId !== drag?.pointerId) return;
    if (drag.pen && event.type === 'pointerup') penUp(drag);
    drag = null;
  };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);
  stage.addEventListener('pointerleave', () => setHover(null));
}
