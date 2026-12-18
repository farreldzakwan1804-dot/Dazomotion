import {
  subscribe, getProject, getSelectedLayer, getTime, isPlaying, findKeyframe,
  setTime, setPlaying, selectLayer, toggleKeyframes, moveKeyframes, getLayerTree, getKeyframeTimes, moveLayerTo, getSpan, computeSpan, applySpan,
  isMedia, ANIMATABLE
} from './state.js';
import { getPeaks, gainAt } from './audio.js';

const LANE_PADDING = 22;
const WAVE_BINS = 400;
const WAVE_HEIGHT = 40;
const DRAG_THRESHOLD = 4;

function createElement(tag, properties = {}, ...children) {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(...children);
  return element;
}

const percent = time => `${time / getProject().duration * 100}%`;

// Kunci tanpa data URL (bisa berukuran megabita) supaya render tidak lambat.
const barKey = layer => {
  const { start, end } = getSpan(layer);
  return isMedia(layer)
    ? [start, end, ...['offset', 'volume', 'fadeIn', 'fadeOut', 'muted'].map(key => layer.content[key])]
    : [start, end];
};

// Batang layer di lane: seret badan untuk memindah, seret ujung untuk memotong.
// Audio/video menampilkan gelombang suara untuk bagian yang sedang dipakai.
function buildBar(layer) {
  const { duration } = getProject();
  const { start, end } = getSpan(layer);
  const bar = createElement('div', { className: `tl-bar tl-${layer.type}` });
  bar.style.left = percent(Math.min(start, duration));
  bar.style.width = `${Math.max(0, Math.min(end, duration) - start) / duration * 100}%`;
  if (isMedia(layer)) {
    const { content } = layer;
    bar.classList.toggle('muted', content.muted);
    const length = end - start;
    const offset = content.offset ?? 0;
    const bins = Math.max(1, Math.min(WAVE_BINS, Math.ceil(WAVE_BINS * length / content.duration)));
    const canvas = createElement('canvas', { className: 'tl-wave', width: bins, height: WAVE_HEIGHT });
    bar.append(canvas);
    getPeaks(content.src, WAVE_BINS).then(peaks => {
      const context = canvas.getContext('2d');
      context.fillStyle = '#9db8ff';
      for (let index = 0; index < bins; index++) {
        const local = (index + 0.5) / bins * length;
        const source = Math.min(WAVE_BINS - 1, Math.floor((offset + local) / content.duration * WAVE_BINS));
        const level = Math.min(1, peaks[source] * gainAt({ ...content, duration: length }, local));
        const height = Math.max(1, level * WAVE_HEIGHT);
        context.fillRect(index, (WAVE_HEIGHT - height) / 2, 1, height);
      }
    }).catch(() => {});
  }
  for (const mode of ['start', 'end']) {
    const handle = createElement('span', { className: `tl-handle tl-handle-${mode}` });
    handle.dataset.mode = mode;
    bar.append(handle);
  }
  return bar;
}

export function initTimeline(container) {
  const toStart = createElement('button', { textContent: '|◀', title: 'Ke awal', ariaLabel: 'Ke awal' });
  const playButton = createElement('button', { className: 'tl-play' });
  const timeLabel = createElement('span', { className: 'tl-time' });
  const keyButton = createElement('button', { className: 'tl-key' });
  const content = createElement('div', { className: 'tl-content' });
  container.replaceChildren(
    createElement('div', { className: 'tl-controls' }, toStart, playButton, timeLabel, keyButton),
    createElement('div', { className: 'tl-scroll' }, content)
  );

  let rowsKey = '';
  let suppressClick = false;

  // Geser keyframe: tampilan mengikuti jari, data berubah saat dilepas.
  function startKeyframeDrag(event, diamond, layerId, time) {
    if (event.button !== 0) return;
    const lane = diamond.parentElement;
    const startX = event.clientX;
    let target = time;
    let moved = false;
    diamond.setPointerCapture(event.pointerId);

    const onMove = move => {
      if (move.pointerId !== event.pointerId) return;
      if (!moved && Math.abs(move.clientX - startX) < DRAG_THRESHOLD) return;
      moved = true;
      const rect = lane.getBoundingClientRect();
      target = Math.min(1, Math.max(0, (move.clientX - rect.left) / rect.width)) * getProject().duration;
      diamond.style.left = percent(target);
    };
    const onEnd = end => {
      if (end.pointerId !== event.pointerId) return;
      diamond.removeEventListener('pointermove', onMove);
      diamond.removeEventListener('pointerup', onEnd);
      diamond.removeEventListener('pointercancel', onEnd);
      if (!moved) return;
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 50);
      if (end.type === 'pointerup') {
        setPlaying(false);
        moveKeyframes(layerId, time, target);
      }
      diamond.style.left = percent(time);
    };
    diamond.addEventListener('pointermove', onMove);
    diamond.addEventListener('pointerup', onEnd);
    diamond.addEventListener('pointercancel', onEnd);
  }
  // Geser/potong batang: tampilan mengikuti jari, data berubah saat dilepas.
  function startBarDrag(event, bar, layer) {
    if (event.button !== 0) return;
    const mode = event.target.dataset.mode ?? 'move';
    const lane = bar.parentElement;
    const rect = () => lane.getBoundingClientRect();
    const timeAt = clientX => Math.min(1, Math.max(0, (clientX - rect().left) / rect().width)) * getProject().duration;
    const grabTime = timeAt(event.clientX);
    const original = getSpan(layer);
    const { duration } = getProject();
    let target = null;
    bar.setPointerCapture(event.pointerId);

    const targetFor = clientX => {
      const time = timeAt(clientX);
      return mode === 'move' ? original.start + time - grabTime : time;
    };
    const onMove = move => {
      if (move.pointerId !== event.pointerId) return;
      if (target === null && Math.abs(move.clientX - event.clientX) < DRAG_THRESHOLD) return;
      target = targetFor(move.clientX);
      const next = computeSpan(layer, mode, target);
      bar.style.left = percent(next.start);
      bar.style.width = `${(next.end - next.start) / duration * 100}%`;
    };
    const onEnd = end => {
      if (end.pointerId !== event.pointerId) return;
      bar.removeEventListener('pointermove', onMove);
      bar.removeEventListener('pointerup', onEnd);
      bar.removeEventListener('pointercancel', onEnd);
      if (end.type === 'pointerup' && target !== null) {
        setPlaying(false);
        applySpan(layer.id, mode, target);
      }
      selectLayer(layer.id);
    };
    bar.addEventListener('pointermove', onMove);
    bar.addEventListener('pointerup', onEnd);
    bar.addEventListener('pointercancel', onEnd);
  }

  // Seret ikon ⋮⋮ pada nama layer: ke atas/bawah = ubah urutan; ke tengah baris grup = masuk grup.
  function startLayerDrag(event, grip, entries, dragged) {
    if (event.button !== 0) return;
    const source = entries.find(item => item.layer === dragged).row;
    const scroller = content.parentElement;
    const { layers } = getProject();
    let drop = null;
    source.classList.add('dragging');
    grip.setPointerCapture(event.pointerId);

    const clear = () => {
      for (const { row } of entries) row.classList.remove('drop-above', 'drop-below', 'drop-into');
    };
    // Layer yang sama atau turunannya tidak boleh jadi tujuan.
    const insideDragged = layer => {
      for (let current = layer, guard = 0; current && guard < 50; guard++) {
        if (current === dragged) return true;
        current = layers.find(item => item.id === current.parentId);
      }
      return false;
    };
    const onMove = move => {
      if (move.pointerId !== event.pointerId) return;
      const box = scroller.getBoundingClientRect();
      if (move.clientY < box.top + 28) scroller.scrollTop -= 10;
      else if (move.clientY > box.bottom - 28) scroller.scrollTop += 10;
      clear();
      drop = null;
      const entry = entries.find(({ row }) => {
        const rect = row.getBoundingClientRect();
        return move.clientY >= rect.top && move.clientY < rect.bottom;
      });
      if (!entry || insideDragged(entry.layer)) return;
      const rect = entry.row.getBoundingClientRect();
      const fraction = (move.clientY - rect.top) / rect.height;
      const where = entry.layer.type === 'group' && fraction > 0.25 && fraction < 0.75
        ? 'into' : (fraction < 0.5 ? 'above' : 'below');
      entry.row.classList.add(`drop-${where}`);
      drop = { target: entry.layer, where };
    };
    const onEnd = end => {
      if (end.pointerId !== event.pointerId) return;
      grip.removeEventListener('pointermove', onMove);
      grip.removeEventListener('pointerup', onEnd);
      grip.removeEventListener('pointercancel', onEnd);
      source.classList.remove('dragging');
      clear();
      if (end.type === 'pointerup' && drop) {
        const error = moveLayerTo(dragged.id, drop.target.id, drop.where);
        if (error) alert(error);
      } else {
        selectLayer(dragged.id);
      }
    };
    grip.addEventListener('pointermove', onMove);
    grip.addEventListener('pointerup', onEnd);
    grip.addEventListener('pointercancel', onEnd);
  }

  let rulerLane;
  let frameRequest = 0;
  let clockStart = 0;
  let timeStart = 0;

  function tick(now) {
    const elapsed = Math.max(0, now - clockStart) / 1000;
    frameRequest = requestAnimationFrame(tick);
    setTime((timeStart + elapsed) % getProject().duration);
  }

  function syncPlayback() {
    if (isPlaying() && !frameRequest) {
      clockStart = performance.now();
      timeStart = getTime() >= getProject().duration ? 0 : getTime();
      frameRequest = requestAnimationFrame(tick);
    } else if (!isPlaying() && frameRequest) {
      cancelAnimationFrame(frameRequest);
      frameRequest = 0;
    }
  }

  function buildRows() {
    const { layers, duration } = getProject();
    const selectedId = getSelectedLayer()?.id;
    const key = JSON.stringify([duration, selectedId, layers.map(layer => [layer.id, layer.name, layer.parentId, getKeyframeTimes(layer), barKey(layer)])]);
    if (key === rowsKey) return;
    rowsKey = key;

    rulerLane = createElement('div', { className: 'tl-lane' });
    const step = Math.max(1, Math.ceil(duration / 8));
    for (let second = 0; second <= duration; second += step) {
      const tick = createElement('span', { className: 'tl-tick', textContent: `${second}s` });
      tick.style.left = percent(second);
      rulerLane.append(tick);
    }
    const ruler = createElement('div', { className: 'tl-row tl-ruler' },
      createElement('span', { className: 'tl-name' }), rulerLane);

    const entries = [];
    const rows = getLayerTree().map(({ layer, depth }) => {
      const grip = createElement('button', { className: 'tl-grip', title: 'Seret untuk mengubah urutan atau memasukkan ke grup', ariaLabel: 'Seret layer' });
      grip.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-grip"/></svg>';
      grip.addEventListener('pointerdown', event => startLayerDrag(event, grip, entries, layer));
      const name = createElement('button', { className: 'tl-name', textContent: `${layer.type === 'group' ? '▣ ' : ''}${layer.name}` });
      name.style.paddingLeft = `${4 + depth * 12}px`;
      name.addEventListener('click', () => selectLayer(layer.id));
      const label = createElement('div', { className: 'tl-label' }, grip, name);
      const lane = createElement('div', { className: 'tl-lane' });
      const bar = buildBar(layer);
      bar.addEventListener('pointerdown', event => startBarDrag(event, bar, layer));
      lane.append(bar);
      for (const time of getKeyframeTimes(layer)) {
        const label = `Keyframe ${time.toFixed(2)} dtk`;
        const diamond = createElement('button', { className: 'tl-diamond', title: label, ariaLabel: label });
        diamond.style.left = percent(time);
        diamond.addEventListener('pointerdown', event => startKeyframeDrag(event, diamond, layer.id, time));
        diamond.addEventListener('click', () => {
          if (suppressClick) return;
          setPlaying(false);
          selectLayer(layer.id);
          setTime(time);
        });
        lane.append(diamond);
      }
      const row = createElement('div', { className: 'tl-row' }, label, lane);
      entries.push({ row, layer });
      row.classList.toggle('selected', layer.id === selectedId);
      return row;
    });

    content.replaceChildren(ruler, ...rows, createElement('div', { className: 'tl-playhead' }));
  }

  function render() {
    const { duration } = getProject();
    const layer = getSelectedLayer();
    const keyed = Boolean(layer) && ANIMATABLE.every(key => findKeyframe(layer, key));

    buildRows();
    content.style.setProperty('--progress', getTime() / duration);
    timeLabel.textContent = `${getTime().toFixed(2)} / ${duration.toFixed(2)} s`;
    playButton.textContent = isPlaying() ? '❚❚' : '▶';
    playButton.ariaLabel = playButton.title = isPlaying() ? 'Jeda' : 'Putar';
    keyButton.disabled = !layer;
    keyButton.textContent = keyed ? '◆ Hapus' : '◇ Keyframe';
    keyButton.title = keyed ? 'Hapus keyframe di waktu ini' : 'Tambah keyframe di waktu ini';
    syncPlayback();
  }

  toStart.addEventListener('click', () => {
    setPlaying(false);
    setTime(0);
  });
  playButton.addEventListener('click', () => setPlaying(!isPlaying()));
  keyButton.addEventListener('click', () => {
    setPlaying(false);
    toggleKeyframes(getSelectedLayer().id, ANIMATABLE);
  });

  /* Scrubbing */
  let scrubPointer = null;

  function scrubTo(event) {
    const rect = rulerLane.getBoundingClientRect();
    setTime((event.clientX - rect.left) / rect.width * getProject().duration);
  }

  content.addEventListener('pointerdown', event => {
    if (scrubPointer !== null || event.button !== 0 || event.target.closest('button, .tl-bar')) return;
    if (event.clientX < rulerLane.getBoundingClientRect().left - LANE_PADDING) return;
    scrubPointer = event.pointerId;
    content.setPointerCapture(event.pointerId);
    setPlaying(false);
    scrubTo(event);
  });
  content.addEventListener('pointermove', event => {
    if (event.pointerId === scrubPointer) scrubTo(event);
  });
  const endScrub = event => {
    if (event.pointerId === scrubPointer) scrubPointer = null;
  };
  content.addEventListener('pointerup', endScrub);
  content.addEventListener('pointercancel', endScrub);

  subscribe(render);
}
