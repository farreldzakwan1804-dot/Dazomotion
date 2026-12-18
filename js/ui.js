import {
  subscribe, getProject, getSelectedLayer, selectLayer, addLayer,
  updateProps, updateContent, removeLayer, setPreviewScale,
  getProps, findKeyframe, toggleKeyframes, setPlaying, setProjectSettings,
  getSegment, setEase,
  getTool, setTool, isPath, getPointIndex, getAngleSnap, toggleAngleSnap, getPath,
  getHandleLinked, setHandleLinked,
  setClosed, deletePoint, reversePath, setPointType, setEffect, resetEffects, updateAudio,
  getViewport, resetViewport, addPathLayers, addGroup, ungroup, setParent,
  getSpan, applySpan, splitLayer, getTime, setTime, getKeyframeTimes, deleteKeyframesAt, clearKeyframes,
  ANIMATABLE
} from './state.js';
import { EFFECTS } from './effects.js';
import { loadAudio } from './audio.js';
import {
  RATIOS, RESOLUTIONS, sizeFor, getSupportedMimeType, exportWebm, cancelExport
} from './exporter.js';
import { undo, redo, subscribeHistory } from './history.js';
import {
  listProjects, createNewProject, openProject, deleteProject, renameProject,
  importProject, exportProject, subscribeSaveStatus, parseSvg
} from './storage.js';
import { EASE_NAMES, curveOf, easeProgress, isFunctionEase } from './easing.js';

const SWIPE_CLOSE_DISTANCE = 40;
const MAX_IMAGE_SIZE = 1920;
const MAX_IMPORT_BYTES = 50 * 1024 * 1024;
const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const MAX_VIDEO_BYTES = 15 * 1024 * 1024;
const MAX_SVG_BYTES = 5 * 1024 * 1024;
const SAVE_LABELS = { saved: '✓ Tersimpan', saving: 'Menyimpan…', error: '⚠ Gagal simpan' };
const FPS_OPTIONS = [12, 15, 24, 25, 30, 60];
const SHORT_SIDES = [480, 720, 1080, 1440, 2160];

const NEW_LAYERS = {
  rect: ['shape', 'Kotak', () => ({ shape: 'rect', width: 240, height: 240, fill: '#4f8cff' })],
  ellipse: ['shape', 'Lingkaran', () => ({ shape: 'ellipse', width: 240, height: 240, fill: '#ffb84d' })],
  text: ['text', 'Teks', () => ({ text: 'Teks', fontSize: 96, fill: '#17181c' })]
};

const PROP_FIELDS = [
  { key: 'x', label: 'X', factor: 1 },
  { key: 'y', label: 'Y', factor: 1 },
  { key: 'scaleX', label: 'Skala X (%)', factor: 100, min: 1 },
  { key: 'scaleY', label: 'Skala Y (%)', factor: 100, min: 1 },
  { key: 'rotation', label: 'Rotasi (°)', factor: 1 },
  { key: 'opacity', label: 'Opasitas (%)', factor: 100, min: 0, max: 100 }
];

const byId = id => document.getElementById(id);

let closeSheet;
let keysKey = '';
let keySyncs = [];
let propsKey = null;
let easingOpen = false;
let propSyncs = [];

export function initUI() {
  closeSheet = initSheets();
  initAddButtons();
  initHistoryButtons();
  initProjectDialog();
  initExportDialog();
  subscribeSaveStatus(status => {
    const label = byId('save-status');
    label.dataset.status = status;
    label.textContent = SAVE_LABELS[status];
  });
  initPenBar();
  initDock();
  byId('zoom-reset').addEventListener('click', resetViewport);
  byId('preview-scale').addEventListener('change', event => setPreviewScale(Number(event.target.value)));
  subscribe(render);
}

function render() {
  byId('project-name').textContent = `${getProject().name} ▾`;
  byId('zoom-reset').textContent = `${Math.round(getViewport().zoom * 100)}%`;
  renderKeys();
  renderProps();
  renderPenBar();
  renderDock();
}

function createElement(tag, properties = {}, ...children) {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(...children);
  return element;
}

/* Panel keyframe (kiri): alat yang paling sering dipakai di atas */

const KEY_GROUPS = [
  { label: 'Posisi', keys: ['x', 'y'] },
  { label: 'Skala', keys: ['scaleX', 'scaleY'] },
  { label: 'Rotasi', keys: ['rotation'] },
  { label: 'Opasitas', keys: ['opacity'] },
  { label: 'Warna', keys: ['fill'], when: layer => ['shape', 'text'].includes(layer.type) },
  { label: 'Bentuk', keys: ['path'], when: isPath },
  ...EFFECTS.map(({ type, label }) => ({
    label: label.split(' ')[0], keys: [type], when: layer => !['group', 'audio'].includes(layer.type)
  }))
];
const QUICK_EASES = ['ease-in-out', 'ease-out', 'bounce-out', 'elastic-out'];

function renderKeys() {
  const layer = getSelectedLayer();
  const key = layer?.id ?? '';
  if (key !== keysKey) {
    keysKey = key;
    keySyncs = [];
    byId('keys-body').replaceChildren(layer
      ? buildKeyPanel(layer)
      : createElement('p', { className: 'empty', textContent: 'Pilih layer di timeline atau kanvas untuk mengatur keyframe-nya.' }));
  }
  for (const sync of keySyncs) sync(layer);
}

function buildKeyPanel(layer) {
  const { id } = layer;
  const groups = KEY_GROUPS.filter(group => !group.when || group.when(layer));
  if (!groups.length) {
    return createElement('p', { className: 'empty', textContent: 'Layer audio tidak punya properti yang bisa dianimasikan.' });
  }
  const mainKeys = [...ANIMATABLE, ...(isPath(layer) ? ['path'] : [])];
  const iconButton = (icon, title) => {
    const button = createElement('button', { title, ariaLabel: title });
    button.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#i-${icon}"/></svg>`;
    return button;
  };
  const act = (button, action) => button.addEventListener('click', () => {
    setPlaying(false);
    action();
  });

  // 1. Paling sering dipakai: keyframe semua properti utama, loncat antar keyframe, easing cepat.
  const allButton = iconButton('keyframe', 'Keyframe semua properti utama');
  const prevButton = iconButton('prev', 'Keyframe sebelumnya');
  const nextButton = iconButton('next', 'Keyframe berikutnya');
  act(allButton, () => toggleKeyframes(id, mainKeys));
  act(prevButton, () => setTime([...getKeyframeTimes(getSelectedLayer())].reverse().find(time => time < getTime() - 1e-6)));
  act(nextButton, () => setTime(getKeyframeTimes(getSelectedLayer()).find(time => time > getTime() + 1e-6)));
  const easeButtons = QUICK_EASES.map(name => {
    const button = createElement('button', { textContent: name, title: `Easing ${name} untuk segmen aktif` });
    act(button, () => setEase(id, getSegment(getSelectedLayer()).start, name));
    return [name, button];
  });
  const quick = createElement('div', { className: 'key-quick' }, allButton, prevButton, nextButton,
    ...easeButtons.map(([, button]) => button));

  // 2. Keyframe per properti.
  const toggles = groups.map(group => {
    const button = createElement('button', { textContent: group.label, title: `Keyframe ${group.label.toLowerCase()} di waktu ini` });
    act(button, () => toggleKeyframes(id, group.keys));
    return { group, button };
  });
  const grid = createElement('div', { className: 'key-grid' }, ...toggles.map(({ button }) => button));

  // 3. Lanjutan.
  const deleteHere = createElement('button', { textContent: 'Hapus keyframe di waktu ini' });
  const clearAll = createElement('button', { textContent: 'Hapus semua keyframe layer ini' });
  act(deleteHere, () => deleteKeyframesAt(id));
  act(clearAll, () => clearKeyframes(id));

  keySyncs.push(current => {
    const keyed = keys => keys.every(name => findKeyframe(current, name));
    const times = getKeyframeTimes(current);
    allButton.classList.toggle('keyed', keyed(mainKeys));
    prevButton.disabled = !times.some(time => time < getTime() - 1e-6);
    nextButton.disabled = !times.some(time => time > getTime() + 1e-6);
    const segment = getSegment(current);
    for (const [name, button] of easeButtons) {
      button.disabled = !segment;
      button.classList.toggle('active', segment?.frame.ease === name);
    }
    for (const { group, button } of toggles) {
      const on = keyed(group.keys);
      button.textContent = `${on ? '◆' : '◇'} ${group.label}`;
      button.classList.toggle('keyed', on);
      button.classList.toggle('animated', group.keys.some(name => current.keyframes[name]?.length));
    }
    deleteHere.disabled = !Object.keys(current.keyframes).some(name => findKeyframe(current, name));
    clearAll.disabled = !Object.values(current.keyframes).some(frames => frames.length);
  });

  return createElement('div', {},
    quick,
    createElement('h3', { className: 'form-heading', textContent: 'Per properti' }), grid,
    buildEaseEditor(id, keySyncs),
    createElement('h3', { className: 'form-heading', textContent: 'Lanjutan' }),
    createElement('div', { className: 'key-actions' }, deleteHere, clearAll));
}

function initAddButtons() {
  const fileInput = byId('image-input');
  for (const button of document.querySelectorAll('[data-add]')) {
    button.addEventListener('click', () => {
      if (button.dataset.add === 'pen') {
        // Path terpilih = ubah bentuknya; selain itu mulai path baru.
        if (!isPath(getSelectedLayer())) selectLayer(null);
        setTool('pen');
        closeSheet();
        return;
      }
      if (button.dataset.add === 'image') {
        fileInput.click();
        return;
      }
      if (button.dataset.add === 'audio') {
        byId('audio-input').click();
        return;
      }
      if (button.dataset.add === 'video') {
        byId('video-input').click();
        return;
      }
      if (button.dataset.add === 'svg') {
        byId('svg-input').click();
        return;
      }
      if (button.dataset.add === 'group') {
        addGroup();
        closeSheet();
        return;
      }
      const [type, label, createContent] = NEW_LAYERS[button.dataset.add];
      addLayer(type, label, createContent());
      closeSheet();
    });
  }
  fileInput.addEventListener('change', () => {
    const [file] = fileInput.files;
    if (file) importImage(file);
    fileInput.value = '';
  });
  const videoInput = byId('video-input');
  videoInput.addEventListener('change', () => {
    const [file] = videoInput.files;
    if (file) importVideo(file);
    videoInput.value = '';
  });
  const svgInput = byId('svg-input');
  svgInput.addEventListener('change', () => {
    const [file] = svgInput.files;
    if (file) importSvg(file);
    svgInput.value = '';
  });
  const audioInput = byId('audio-input');
  audioInput.addEventListener('change', () => {
    const [file] = audioInput.files;
    if (file) importAudio(file);
    audioInput.value = '';
  });
}

async function importSvg(file) {
  try {
    if (file.size > MAX_SVG_BYTES) throw new Error('lebih dari 5 MB');
    const { shapes, skipped } = parseSvg(await file.text());
    addPathLayers(shapes, file.name.replace(/\.svg$/i, '').slice(0, 20) || 'SVG');
    closeSheet();
    if (skipped) alert(`${skipped} elemen (teks, gambar, atau use) dilewati karena belum didukung.`);
  } catch (error) {
    console.error(error);
    alert(`SVG tidak bisa dibuka: ${error.message}`);
  }
}

const readAsDataUrl = file => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});

// Video disimpan sebagai data URL di dalam proyek, jadi ukurannya dibatasi.
async function importVideo(file) {
  const url = URL.createObjectURL(file);
  try {
    if (!file.type.startsWith('video/')) throw new Error('format tidak dikenali');
    if (file.size > MAX_VIDEO_BYTES) throw new Error('lebih dari 15 MB');
    const video = await new Promise((resolve, reject) => {
      const element = document.createElement('video');
      element.preload = 'metadata';
      element.onloadedmetadata = () => resolve(element);
      element.onerror = () => reject(new Error('browser ini tidak bisa memutar video tersebut'));
      element.src = url;
    });
    const { duration, videoWidth: width, videoHeight: height } = video;
    if (!width || !height || !Number.isFinite(duration)) throw new Error('ukuran atau durasi tidak diketahui');
    const project = getProject();
    const scale = Math.min(1, project.width * 0.8 / width, project.height * 0.8 / height);
    addLayer('video', 'Video', {
      src: await readAsDataUrl(file), name: file.name, duration, width, height,
      start: 0, volume: 1, fadeIn: 0, fadeOut: 0, muted: false
    }, { scaleX: scale, scaleY: scale });
    closeSheet();
  } catch (error) {
    console.error(error);
    alert(`Video tidak bisa dibuka: ${error.message}`);
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Audio disimpan sebagai data URL, seperti gambar.
async function importAudio(file) {
  try {
    if (!file.type.startsWith('audio/')) throw new Error('format tidak dikenali');
    if (file.size > MAX_AUDIO_BYTES) throw new Error('lebih dari 10 MB');
    const src = await readAsDataUrl(file);
    const { duration } = await loadAudio(src);
    addLayer('audio', 'Audio', {
      src, name: file.name, duration, start: 0, volume: 1, fadeIn: 0, fadeOut: 0, muted: false
    });
    closeSheet();
  } catch (error) {
    console.error(error);
    alert(`Audio tidak bisa dibuka: ${error.message}`);
  }
}

// Gambar disimpan sebagai data URL agar ikut tersimpan di JSON proyek.
async function importImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (!image.naturalWidth) throw new Error('Ukuran gambar tidak diketahui');

    const ratio = Math.min(1, MAX_IMAGE_SIZE / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = createElement('canvas', {
      width: Math.max(1, Math.round(image.naturalWidth * ratio)),
      height: Math.max(1, Math.round(image.naturalHeight * ratio))
    });
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);

    const { width, height } = canvas;
    const project = getProject();
    const scale = Math.min(1, project.width * 0.8 / width, project.height * 0.8 / height);
    const src = canvas.toDataURL(file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png', 0.9);
    addLayer('image', 'Gambar', { src, width, height }, { scaleX: scale, scaleY: scale });
    closeSheet();
  } catch (error) {
    console.error(error);
    alert('Gambar tidak bisa dibuka.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

/* Panel properti */

function renderProps() {
  const layer = getSelectedLayer();
  // Daftar grup ikut kunci agar pilihan "Grup induk" selalu terbaru.
  const key = layer ? JSON.stringify([layer.id, layer.parentId, getProject().layers.filter(item => item.type === 'group').map(item => item.id)]) : '';
  if (key !== propsKey) {
    propsKey = key;
    propSyncs = [];
    byId('props-body').replaceChildren(layer ? buildLayerForm(layer) : buildProjectForm());
  }
  for (const sync of propSyncs) sync(layer);
}

function createField(label, input) {
  return createElement('label', { className: 'field' }, createElement('span', { textContent: label }), input);
}

function buildProjectForm() {
  const option = (value, text) => createElement('option', { value, textContent: text });
  const ratioSelect = createElement('select', {}, ...RATIOS.map(([text]) => option(text, text)), option('custom', 'Kustom'));
  const sideSelect = createElement('select', {}, ...SHORT_SIDES.map(side => option(side, `${side}p`)), option('custom', 'Kustom'));
  const widthInput = createElement('input', { type: 'number', min: 16, max: 4096, step: 1 });
  const heightInput = createElement('input', { type: 'number', min: 16, max: 4096, step: 1 });
  const colorInput = createElement('input', { type: 'color' });
  const fpsSelect = createElement('select', {},
    ...FPS_OPTIONS.map(fps => createElement('option', { value: fps, textContent: fps })));
  const durationInput = createElement('input', { type: 'number', min: 0.5, max: 600, step: 'any' });

  ratioSelect.addEventListener('change', () => {
    const ratio = RATIOS.find(([text]) => text === ratioSelect.value);
    const { width, height } = getProject();
    if (ratio) setProjectSettings(sizeFor(ratio[1], ratio[2], Math.min(width, height)));
  });
  sideSelect.addEventListener('change', () => {
    const { width, height } = getProject();
    if (sideSelect.value !== 'custom') setProjectSettings(sizeFor(width, height, Number(sideSelect.value)));
  });
  widthInput.addEventListener('change', () => {
    if (widthInput.valueAsNumber > 0) setProjectSettings({ width: widthInput.valueAsNumber });
    widthInput.value = getProject().width;
  });
  heightInput.addEventListener('change', () => {
    if (heightInput.valueAsNumber > 0) setProjectSettings({ height: heightInput.valueAsNumber });
    heightInput.value = getProject().height;
  });
  colorInput.addEventListener('input', () => setProjectSettings({ background: colorInput.value }));
  fpsSelect.addEventListener('change', () => setProjectSettings({ fps: Number(fpsSelect.value) }));
  durationInput.addEventListener('change', () => {
    if (durationInput.valueAsNumber > 0) setProjectSettings({ duration: durationInput.valueAsNumber });
    durationInput.value = getProject().duration;
  });
  propSyncs.push(() => {
    const { width, height, background, fps, duration } = getProject();
    const ratio = RATIOS.find(([, w, h]) => Math.abs(width / height - w / h) < 0.004);
    ratioSelect.value = ratio ? ratio[0] : 'custom';
    sideSelect.value = SHORT_SIDES.includes(Math.min(width, height)) ? Math.min(width, height) : 'custom';
    if (document.activeElement !== widthInput) widthInput.value = width;
    if (document.activeElement !== heightInput) heightInput.value = height;
    colorInput.value = background ?? '#ffffff';
    fpsSelect.value = fps;
    if (document.activeElement !== durationInput) durationInput.value = duration;
  });

  return createElement('div', {},
    createField('Rasio', ratioSelect),
    createField('Resolusi', sideSelect),
    createField('Lebar (px)', widthInput),
    createField('Tinggi (px)', heightInput),
    createField('Warna latar', colorInput),
    createField('FPS', fpsSelect),
    createField('Durasi (dtk)', durationInput));
}

function buildLayerForm(layer) {
  const { id, type } = layer;
  const form = createElement('div');

  // Input yang sedang diketik tidak ditimpa.
  function addField(label, input, read, write) {
    const field = createField(label, input);
    form.append(field);
    input.addEventListener('input', () => {
      setPlaying(false);
      write(input);
    });
    propSyncs.push(current => {
      if (document.activeElement !== input) input.value = read(current);
    });
    return field;
  }

  function addKeyButton(field, key, label) {
    const button = createElement('button', { className: 'key-button' });
    button.addEventListener('click', () => {
      setPlaying(false);
      toggleKeyframes(id, [key]);
    });
    form.append(createElement('div', { className: 'prop-row' }, field, button));
    propSyncs.push(current => {
      const onKey = Boolean(findKeyframe(current, key));
      button.textContent = onKey ? '◆' : '◇';
      button.classList.toggle('animated', Boolean(current.keyframes[key]));
      button.ariaLabel = button.title = `${onKey ? 'Hapus' : 'Tambah'} keyframe ${label}`;
    });
  }

  const numberInput = () => createElement('input', { type: 'number', step: 'any' });

  function addAudioFields() {
    const addAudioField = (label, key, input, factor = 1) => addField(label, input,
      current => Math.round(current.content[key] * factor * 100) / 100,
      field => {
        if (Number.isFinite(field.valueAsNumber)) updateAudio(id, { [key]: field.valueAsNumber / factor });
      });
    addAudioField('Volume (%)', 'volume', createElement('input', { type: 'range', min: 0, max: 200, step: 1 }), 100);
    addAudioField('Fade in (dtk)', 'fadeIn', numberInput());
    addAudioField('Fade out (dtk)', 'fadeOut', numberInput());
    const mute = createElement('input', { type: 'checkbox' });
    form.append(createField('Bisukan', mute));
    mute.addEventListener('change', () => updateAudio(id, { muted: mute.checked }));
    propSyncs.push(current => { mute.checked = current.content.muted; });
  }

  // Kapan layer muncul dan hilang; ujung kiri/kanan batang di timeline bisa juga diseret.
  function addTimingFields() {
    const timeField = (label, mode) => addField(label, numberInput(),
      current => Math.round(getSpan(current)[mode] * 100) / 100,
      input => {
        if (Number.isFinite(input.valueAsNumber)) {
          setPlaying(false);
          applySpan(id, mode, input.valueAsNumber);
        }
      });
    timeField('Muncul (dtk)', 'start');
    timeField('Hilang (dtk)', 'end');
  }

  // Pilihan induk: grup lain yang bukan diri sendiri atau turunannya.
  function addParentField() {
    const { layers } = getProject();
    const isInside = (group, ancestorId) => {
      for (let current = group, guard = 0; current && guard < 50; guard++) {
        if (current.id === ancestorId) return true;
        current = layers.find(item => item.id === current.parentId);
      }
      return false;
    };
    const groups = layers.filter(item => item.type === 'group' && !isInside(item, id));
    if (!groups.length && !layer.parentId) return;
    const select = createElement('select', {},
      createElement('option', { value: '', textContent: 'Tanpa grup' }),
      ...groups.map(group => createElement('option', { value: group.id, textContent: group.name })));
    select.value = layer.parentId ?? '';
    select.addEventListener('change', () => {
      setPlaying(false);
      const error = setParent(id, select.value || null);
      if (error) {
        alert(error);
        select.value = layer.parentId ?? '';
      }
    });
    form.append(createField('Grup induk', select));
  }

  function addPathFields() {
    const editButton = createElement('button', { className: 'wide-button', textContent: 'Lanjut gambar (pen)' });
    editButton.addEventListener('click', () => {
      setTool('pen');
      closeSheet();
    });
    form.append(editButton);
    addKeyButton(createElement('span', { className: 'field-note', textContent: 'Bentuk (titik)' }), 'path', 'bentuk path');

    const fillToggle = createElement('input', { type: 'checkbox' });
    form.append(createField('Isi warna', fillToggle));
    fillToggle.addEventListener('change', () => updateContent(id, { fillOn: fillToggle.checked }));
    propSyncs.push(current => { fillToggle.checked = current.content.fillOn; });

    addField('Warna garis', createElement('input', { type: 'color' }),
      current => current.content.stroke,
      input => updateContent(id, { stroke: input.value }));
    const addNumber = (label, key) => addField(label, numberInput(),
      current => current.content[key],
      input => {
        if (input.valueAsNumber >= 0) updateContent(id, { [key]: Math.min(500, input.valueAsNumber) });
      });
    const addChoice = (label, key, options) => {
      const select = createElement('select', {},
        ...options.map(([value, text]) => createElement('option', { value, textContent: text })));
      addField(label, select,
        current => current.content[key],
        input => updateContent(id, { [key]: input.value }));
    };
    addNumber('Tebal garis', 'strokeWidth');
    addChoice('Ujung garis', 'cap', [['round', 'Bulat'], ['butt', 'Rata'], ['square', 'Kotak']]);
    addChoice('Sambungan', 'join', [['round', 'Bulat'], ['miter', 'Lancip'], ['bevel', 'Terpotong']]);
    addNumber('Putus-putus', 'dash');
    addNumber('Jarak putus', 'gap');
  }

  if (type === 'audio') {
    addAudioFields();
    addTimingFields();
    return form;
  }

  if (type !== 'audio') addParentField();
  if (type === 'video') addAudioFields();
  addTimingFields();

  if (type === 'text') {
    addField('Isi teks', createElement('textarea', { rows: 2 }),
      current => current.content.text,
      input => updateContent(id, { text: input.value }));
    addField('Ukuran font', numberInput(),
      current => current.content.fontSize,
      input => {
        if (input.valueAsNumber >= 1) updateContent(id, { fontSize: input.valueAsNumber });
      });
  }
  if (type === 'text' || type === 'shape') {
    const label = isPath(layer) ? 'Warna isi' : 'Warna';
    const field = addField(label, createElement('input', { type: 'color' }),
      current => getProps(current).fill,
      input => updateContent(id, { fill: input.value }));
    addKeyButton(field, 'fill', label);
  }
  if (isPath(layer)) addPathFields();
  for (const { key, label, factor, min = -Infinity, max = Infinity } of PROP_FIELDS) {
    const field = addField(label, numberInput(),
      current => Math.round(getProps(current)[key] * factor * 100) / 100,
      input => {
        const value = input.valueAsNumber;
        if (Number.isFinite(value)) updateProps(id, { [key]: Math.min(max, Math.max(min, value)) / factor });
      });
    addKeyButton(field, key, label);
  }

  if (type === 'group') return form;

  form.append(createElement('h3', { className: 'form-heading', textContent: 'Efek' }));
  for (const { type: effect, label, min, max, step } of EFFECTS) {
    const field = addField(label, createElement('input', { type: 'range', min, max, step }),
      current => getProps(current)[effect],
      input => setEffect(id, effect, input.valueAsNumber));
    addKeyButton(field, effect, label);
  }
  const resetButton = createElement('button', { className: 'wide-button', textContent: 'Reset efek' });
  resetButton.addEventListener('click', () => resetEffects(id));
  form.append(resetButton);
  return form;
}

/* Undo/redo dan proyek */

function initHistoryButtons() {
  const buttons = { undo: byId('undo'), redo: byId('redo') };
  const run = action => {
    // Lepas fokus agar isi kolom ikut diperbarui.
    document.activeElement?.blur();
    action();
  };
  buttons.undo.addEventListener('click', () => run(undo));
  buttons.redo.addEventListener('click', () => run(redo));
  subscribeHistory(({ canUndo, canRedo }) => {
    buttons.undo.disabled = !canUndo;
    buttons.redo.disabled = !canRedo;
  });
}

function initExportDialog() {
  const dialog = byId('export-dialog');
  const ratioSelect = byId('export-ratio');
  const sizeSelect = byId('export-size');
  const startButton = byId('export-start');
  const saveLink = byId('export-save');
  const progress = byId('export-progress');
  const message = byId('export-message');
  const info = byId('export-info');
  let running = false;
  let savedUrl = null;

  ratioSelect.replaceChildren(...RATIOS.map(([text]) => createElement('option', { value: text, textContent: text })));
  sizeSelect.replaceChildren(...RESOLUTIONS.map(side => createElement('option', { value: side, textContent: `${side}p` })));
  sizeSelect.value = 720;

  const chosenSize = () => {
    const [, ratioWidth, ratioHeight] = RATIOS.find(([text]) => text === ratioSelect.value);
    return sizeFor(ratioWidth, ratioHeight, Number(sizeSelect.value));
  };
  const updateInfo = () => {
    const { width, height } = chosenSize();
    const { duration, fps } = getProject();
    info.textContent = `${width}×${height}, ${fps} fps, ${duration.toFixed(1)} dtk`;
  };
  const clearResult = () => {
    if (savedUrl) URL.revokeObjectURL(savedUrl);
    savedUrl = null;
    saveLink.hidden = true;
    message.textContent = '';
  };

  byId('export-video').addEventListener('click', () => {
    setPlaying(false);
    const { width, height } = getProject();
    const closest = RATIOS.reduce((best, item) => Math.abs(Math.log(item[1] / item[2] / (width / height))) < Math.abs(Math.log(best[1] / best[2] / (width / height))) ? item : best);
    ratioSelect.value = closest[0];
    clearResult();
    progress.hidden = true;
    startButton.disabled = !getSupportedMimeType();
    if (startButton.disabled) message.textContent = 'Browser ini belum mendukung ekspor WebM. Coba Chrome, Edge, atau Firefox.';
    updateInfo();
    dialog.showModal();
  });
  ratioSelect.addEventListener('change', updateInfo);
  sizeSelect.addEventListener('change', updateInfo);

  startButton.addEventListener('click', async () => {
    if (running) {
      cancelExport();
      return;
    }
    clearResult();
    running = true;
    startButton.textContent = 'Batal';
    for (const control of [ratioSelect, sizeSelect]) control.disabled = true;
    progress.hidden = false;
    progress.value = 0;
    message.textContent = 'Merekam secara real-time; biarkan tab ini terbuka.';
    try {
      const { width, height } = chosenSize();
      const result = await exportWebm({ width, height, onProgress: value => { progress.value = value; } });
      if (!result) {
        message.textContent = 'Ekspor dibatalkan.';
      } else {
        savedUrl = URL.createObjectURL(result.blob);
        saveLink.href = savedUrl;
        saveLink.download = `${getProject().name.replace(/[\\/:*?"<>|]+/g, '_') || 'video'}.webm`;
        saveLink.hidden = false;
        const size = (result.blob.size / 1048576).toFixed(1);
        message.textContent = `Selesai (${size} MB).${result.fixed ? '' : ' Durasi belum ditulis di metadata (pustaka belum bisa dimuat); file tetap bisa diputar.'}`;
      }
    } catch (error) {
      console.error(error);
      message.textContent = `Gagal: ${error.message}`;
    } finally {
      running = false;
      startButton.textContent = 'Mulai ekspor';
      for (const control of [ratioSelect, sizeSelect]) control.disabled = false;
      progress.hidden = true;
    }
  });

  // Menutup dialog (✕ atau Esc) saat merekam = membatalkan ekspor.
  dialog.addEventListener('close', () => {
    if (running) cancelExport();
    clearResult();
  });
  byId('close-export').addEventListener('click', () => dialog.close());
}

function initProjectDialog() {
  const dialog = byId('projects-dialog');
  const fileInput = byId('project-input');

  async function run(action, { close = false } = {}) {
    try {
      await action();
      if (close) dialog.close();
      else await renderList();
    } catch (error) {
      console.error(error);
      alert(`Gagal: ${error.message}`);
    }
  }

  function projectRow({ id, name, updatedAt, active }) {
    const open = createElement('button', { className: 'project-open' },
      createElement('span', { textContent: name }),
      createElement('small', { textContent: new Date(updatedAt).toLocaleString('id-ID') }));
    const rename = createElement('button', { textContent: '✎', title: 'Ganti nama', ariaLabel: `Ganti nama ${name}` });
    const remove = createElement('button', { textContent: '🗑', title: 'Hapus', ariaLabel: `Hapus ${name}` });

    open.addEventListener('click', () => run(() => openProject(id), { close: true }));
    rename.addEventListener('click', () => {
      const newName = prompt('Nama proyek', name)?.trim();
      if (newName) run(() => renameProject(id, newName));
    });
    remove.addEventListener('click', () => {
      if (confirm(`Hapus "${name}"? Tidak bisa dibatalkan.`)) run(() => deleteProject(id));
    });
    const row = createElement('li', { className: 'project-row' }, open, rename, remove);
    row.classList.toggle('active', active);
    return row;
  }

  async function renderList() {
    byId('project-list').replaceChildren(...(await listProjects()).map(projectRow));
  }

  byId('project-name').addEventListener('click', () => {
    byId('project-list').replaceChildren();
    dialog.showModal();
    run(async () => {});
  });
  byId('close-projects').addEventListener('click', () => dialog.close());
  byId('new-project').addEventListener('click', () => run(createNewProject, { close: true }));
  byId('import-project').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const [file] = fileInput.files;
    if (file) {
      run(async () => {
        if (file.size > MAX_IMPORT_BYTES) throw new Error('File lebih dari 50 MB');
        await importProject(await file.text());
      }, { close: true });
    }
    fileInput.value = '';
  });
  byId('export-project').addEventListener('click', () => {
    const { fileName, blob } = exportProject();
    const url = URL.createObjectURL(blob);
    createElement('a', { href: url, download: fileName }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}

/* Bilah pen tool */

// Dock ikon di depan kanvas: alat, tambah layer, dan aksi untuk layer terpilih.
function initDock() {
  const selected = () => getSelectedLayer();
  const actions = {
    split: () => {
      setPlaying(false);
      const error = splitLayer(selected().id);
      if (error) alert(error);
    },
    'trim-start': () => {
      setPlaying(false);
      applySpan(selected().id, 'start', getTime());
    },
    'trim-end': () => {
      setPlaying(false);
      applySpan(selected().id, 'end', getTime());
    },
    ungroup: () => {
      const layer = selected();
      const error = layer.type === 'group' ? ungroup(layer.id) : setParent(layer.id, null);
      if (error) alert(error);
    },
    delete: () => removeLayer(selected().id)
  };
  byId('dock').querySelector('[data-tool="select"]').addEventListener('click', () => setTool('select'));
  for (const button of document.querySelectorAll('#dock [data-action]')) {
    button.addEventListener('click', actions[button.dataset.action]);
  }
}

function renderDock() {
  const dock = byId('dock');
  const layer = getSelectedLayer();
  const tool = getTool();
  dock.querySelector('[data-tool="select"]').setAttribute('aria-pressed', tool === 'select');
  dock.querySelector('[data-add="pen"]').setAttribute('aria-pressed', tool === 'pen');

  const { start, end } = layer ? getSpan(layer) : { start: 0, end: 0 };
  const inside = Boolean(layer) && getTime() > start + 0.05 && getTime() < end - 0.05;
  const set = (action, disabled, title) => {
    const button = dock.querySelector(`[data-action="${action}"]`);
    button.disabled = disabled;
    if (title) button.title = button.ariaLabel = title;
  };
  set('split', !inside || layer.type === 'group');
  set('trim-start', !inside);
  set('trim-end', !inside);
  set('ungroup', !layer || (layer.type !== 'group' && !layer.parentId),
    layer?.type === 'group' ? 'Bubarkan grup' : 'Lepas dari grup');
  set('delete', !layer, layer?.type === 'group' ? 'Hapus grup dan isinya' : 'Hapus layer');
}

function initPenBar() {
  const id = () => getSelectedLayer()?.id;
  const actions = {
    done: () => setTool('select'),
    new: () => {
      selectLayer(null);
      setTool('pen');
    },
    close: () => setClosed(id(), !getSelectedLayer().content.closed),
    link: () => {
      const layer = getSelectedLayer();
      const index = getPointIndex();
      const point = isPath(layer) && index !== null ? getPath(layer).points[index] : null;
      const next = !(point ? point.smooth : getHandleLinked());
      setHandleLinked(next);
      if (point) setPointType(layer.id, next ? 'smooth' : 'split');
    },
    corner: () => setPointType(id(), 'corner'),
    delete: () => deletePoint(id()),
    reverse: () => reversePath(id()),
    snap: toggleAngleSnap,
    keyframe: () => {
      setPlaying(false);
      toggleKeyframes(id(), ['path']);
    }
  };
  for (const button of document.querySelectorAll('[data-pen]')) {
    button.addEventListener('click', actions[button.dataset.pen]);
  }
}

function renderPenBar() {
  const bar = byId('pen-bar');
  const layer = getSelectedLayer();
  // Bilah ini tampil di mode pen dan juga saat sebuah path terpilih (edit langsung).
  bar.hidden = getTool() !== 'pen' && !isPath(layer);
  if (bar.hidden) return;
  const content = isPath(layer) ? layer.content : null;
  const hasPoint = Boolean(content) && getPointIndex() !== null;
  for (const button of bar.querySelectorAll('[data-pen]')) {
    const action = button.dataset.pen;
    if (action === 'done' || action === 'new') button.hidden = getTool() !== 'pen';
    if (['corner', 'delete'].includes(action)) button.disabled = !hasPoint;
    if (action === 'link') {
      const linked = hasPoint ? Boolean(getPath(layer).points[getPointIndex()]?.smooth) : getHandleLinked();
      button.setAttribute('aria-pressed', linked);
      button.querySelector('use').setAttribute('href', linked ? '#i-link' : '#i-unlink');
      button.title = button.ariaLabel = linked
        ? 'Gagang barengan: kedua sisi bergerak bersama (klik untuk memisah)'
        : 'Gagang terpisah: tiap sisi bebas (klik untuk menyatukan)';
    }
    if (action === 'reverse') button.disabled = !content;
    if (action === 'close') {
      button.disabled = !content || content.points.length < 2;
      button.setAttribute('aria-pressed', Boolean(content?.closed));
      button.title = button.ariaLabel = content?.closed ? 'Buka path' : 'Tutup path';
    }
    if (action === 'snap') button.setAttribute('aria-pressed', getAngleSnap());
    if (action === 'keyframe') {
      button.disabled = !content;
      const onKey = Boolean(layer && findKeyframe(layer, 'path'));
      button.classList.toggle('keyed', onKey);
      button.title = button.ariaLabel = onKey ? 'Hapus keyframe bentuk' : 'Keyframe bentuk path';
      button.classList.toggle('animated', Boolean(layer?.keyframes.path));
    }
  }
}

/* Editor easing */

// Kurva 0..1 digambar di kotak SVG: x 0..200, y 150 (nilai 0) sampai 50 (nilai 1).
function buildEaseEditor(id, syncs) {
  const summary = createElement('summary');
  const presetButtons = EASE_NAMES.map(name => {
    const button = createElement('button', { textContent: name });
    button.addEventListener('click', () => {
      setPlaying(false);
      setEase(id, getSegment(getSelectedLayer()).start, name);
    });
    return [name, button];
  });
  const graph = createElement('div');
  graph.innerHTML = `
    <svg class="ease-graph" viewBox="-22 -22 244 244" aria-label="Kurva easing">
      <rect x="0" y="50" width="200" height="100"/>
      <line/><line/>
      <path/>
      <circle r="9"/><circle r="9"/>
    </svg>`;
  const svg = graph.querySelector('svg');
  const path = svg.querySelector('path');
  const lines = svg.querySelectorAll('line');
  const handles = svg.querySelectorAll('circle');
  const body = createElement('div', {},
    createElement('div', { className: 'ease-presets' }, ...presetButtons.map(([, button]) => button)),
    graph);
  const hint = createElement('p', { className: 'empty', textContent: 'Butuh minimal 2 keyframe, dengan garis waktu di atau setelah keyframe pertama.' });
  const details = createElement('details', { className: 'ease-editor', open: easingOpen }, summary, hint, body);
  details.addEventListener('toggle', () => { easingOpen = details.open; });

  const toSvg = (x, y) => [x * 200, 150 - y * 100];

  syncs.push(current => {
    const segment = getSegment(current);
    hint.hidden = Boolean(segment);
    body.hidden = !segment;
    if (!segment) {
      summary.textContent = 'Easing';
      return;
    }
    const { frame, start, end } = segment;
    summary.textContent = `Easing ${start.toFixed(2)}–${end.toFixed(2)} s: ${frame.ease}`;
    for (const [name, button] of presetButtons) button.classList.toggle('active', frame.ease === name);

    const [x1, y1, x2, y2] = curveOf(frame);
    const points = [toSvg(x1, y1), toSvg(x2, y2)];
    const samples = Array.from({ length: 61 }, (_, step) => toSvg(step / 60, easeProgress(frame, step / 60)));
    path.setAttribute('d', `M${samples.join(' L')}`);
    const adjustable = !isFunctionEase(frame.ease);
    lines.forEach(line => { line.style.display = adjustable ? '' : 'none'; });
    handles.forEach(handle => { handle.style.display = adjustable ? '' : 'none'; });
    points.forEach(([x, y], index) => {
      handles[index].setAttribute('cx', x);
      handles[index].setAttribute('cy', y);
      const anchor = index ? [200, 50] : [0, 150];
      Object.entries({ x1: anchor[0], y1: anchor[1], x2: x, y2: y })
        .forEach(([name, value]) => lines[index].setAttribute(name, value));
    });
  });

  let drag = null;
  const svgPoint = event => {
    const rect = svg.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) / rect.width * 244 - 22,
      y: (event.clientY - rect.top) / rect.height * 244 - 22
    };
  };

  svg.addEventListener('pointerdown', event => {
    if (drag || event.button !== 0) return;
    setPlaying(false);
    const segment = getSegment(getSelectedLayer());
    if (isFunctionEase(segment.frame.ease)) return;
    const curve = [...curveOf(segment.frame)];
    const point = svgPoint(event);
    const distances = [0, 2].map(offset => {
      const [x, y] = toSvg(curve[offset], curve[offset + 1]);
      return Math.hypot(point.x - x, point.y - y);
    });
    if (Math.min(...distances) > 40) return;
    const offset = distances[0] <= distances[1] ? 0 : 2;
    drag = { pointerId: event.pointerId, start: segment.start, curve, offset };
    svg.setPointerCapture(event.pointerId);
  });
  svg.addEventListener('pointermove', event => {
    if (event.pointerId !== drag?.pointerId) return;
    const point = svgPoint(event);
    const round = value => Math.round(value * 100) / 100;
    drag.curve[drag.offset] = round(Math.min(1, Math.max(0, point.x / 200)));
    drag.curve[drag.offset + 1] = round(Math.min(1.5, Math.max(-0.5, (150 - point.y) / 100)));
    setEase(id, drag.start, 'custom', drag.curve);
  });
  const endDrag = event => {
    if (event.pointerId === drag?.pointerId) drag = null;
  };
  svg.addEventListener('pointerup', endDrag);
  svg.addEventListener('pointercancel', endDrag);

  return details;
}

/* Bottom-sheet (mobile) */

function initSheets() {
  const buttons = document.querySelectorAll('#toolbar [data-sheet]');

  function openSheet(id) {
    for (const button of buttons) {
      const isOpen = button.dataset.sheet === id;
      button.setAttribute('aria-expanded', isOpen);
      byId(button.dataset.sheet).classList.toggle('open', isOpen);
    }
  }

  for (const button of buttons) {
    button.addEventListener('click', () => {
      const wasOpen = button.getAttribute('aria-expanded') === 'true';
      openSheet(wasOpen ? null : button.dataset.sheet);
    });
  }

  for (const handle of document.querySelectorAll('.sheet-handle')) {
    let startY = null;
    handle.addEventListener('pointerdown', event => {
      startY = event.clientY;
      handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener('pointerup', event => {
      if (startY !== null && event.clientY - startY > SWIPE_CLOSE_DISTANCE) openSheet(null);
      startY = null;
    });
    handle.addEventListener('pointercancel', () => { startY = null; });
    handle.addEventListener('click', event => {
      // detail 0 = diaktifkan lewat keyboard
      if (event.detail === 0) openSheet(null);
    });
  }

  byId('stage').addEventListener('pointerdown', () => openSheet(null));
  return () => openSheet(null);
}
