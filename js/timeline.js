import {
  subscribe, getProject, getSelectedLayer, getTime, isPlaying, findKeyframe,
  setTime, setPlaying, selectLayer, toggleKeyframes, moveKeyframes, getLayerTree, getSpan, computeSpan, applySpan,
  splitLayer, isMedia, ANIMATABLE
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

function keyTimes(layer) {
  const { duration } = getProject();
  const times = Object.values(layer.keyframes).flatMap(frames => frames.map(frame => frame.t));
  return [...new Set(times)].filter(time => time <= duration).sort((a, b) => a - b);
}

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
  const splitButton = createElement('button', { className: 'tl-split', textContent: '✂', title: 'Potong layer terpilih di playhead', ariaLabel: 'Potong layer di playhead' });
  const content = createElement('div', { className: 'tl-content' });
  container.replaceChildren(
    createElement('div', { className: 'tl-controls' }, toStart, playButton, timeLabel, keyButton, splitButton),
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
    const key = JSON.stringify([duration, selectedId, layers.map(layer => [layer.id, layer.name, layer.parentId, keyTimes(layer), barKey(layer)])]);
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

    const rows = getLayerTree().map(({ layer, depth }) => {
      const name = createElement('button', { className: 'tl-name', textContent: `${layer.type === 'group' ? '▣ ' : ''}${layer.name}` });
      name.style.paddingLeft = `${8 + depth * 12}px`;
      name.addEventListener('click', () => selectLayer(layer.id));
      const lane = createElement('div', { className: 'tl-lane' });
      const bar = buildBar(layer);
      bar.addEventListener('pointerdown', event => startBarDrag(event, bar, layer));
      lane.append(bar);
      for (const time of keyTimes(layer)) {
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
      const row = createElement('div', { className: 'tl-row' }, name, lane);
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
    splitButton.disabled = !layer || layer.type === 'group';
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
  splitButton.addEventListener('click', () => {
    setPlaying(false);
    const error = splitLayer(getSelectedLayer().id);
    if (error) alert(error);
  });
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
