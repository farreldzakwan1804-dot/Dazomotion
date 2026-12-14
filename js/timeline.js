import {
  subscribe, getProject, getSelectedLayer, getTime, isPlaying, findKeyframe,
  setTime, setPlaying, selectLayer, toggleKeyframes, moveKeyframes, ANIMATABLE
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

// Klip audio di lane: gelombang dikalikan volume dan fade, dipotong di akhir proyek.
function buildClip(content) {
  const { duration } = getProject();
  const visible = Math.min(content.duration, duration - content.start);
  if (visible <= 0) return null;
  const bins = Math.max(1, Math.ceil(WAVE_BINS * visible / content.duration));
  const canvas = createElement('canvas', { className: 'tl-wave', width: bins, height: WAVE_HEIGHT });
  const clip = createElement('div', { className: 'tl-clip' }, canvas);
  clip.classList.toggle('muted', content.muted);
  clip.style.left = percent(content.start);
  clip.style.width = `${visible / duration * 100}%`;
  getPeaks(content.src, WAVE_BINS).then(peaks => {
    const context = canvas.getContext('2d');
    context.fillStyle = '#9db8ff';
    for (let index = 0; index < bins; index++) {
      const level = Math.min(1, peaks[index] * gainAt(content, (index + 0.5) / WAVE_BINS * content.duration));
      const height = Math.max(1, level * WAVE_HEIGHT);
      context.fillRect(index, (WAVE_HEIGHT - height) / 2, 1, height);
    }
  }).catch(() => {});
  return clip;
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
    const key = JSON.stringify([duration, selectedId, layers.map(layer => [layer.id, layer.name, keyTimes(layer), layer.type === 'audio' ? layer.content : 0])]);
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

    const rows = [...layers].reverse().map(layer => {
      const name = createElement('button', { className: 'tl-name', textContent: layer.name });
      name.addEventListener('click', () => selectLayer(layer.id));
      const lane = createElement('div', { className: 'tl-lane' });
      if (layer.type === 'audio') lane.append(buildClip(layer.content) ?? '');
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
    if (scrubPointer !== null || event.button !== 0 || event.target.closest('button')) return;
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
