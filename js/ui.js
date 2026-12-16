import {
  subscribe, getProject, getSelectedLayer, selectLayer, addLayer,
  updateProps, updateContent, removeLayer, setPreviewScale,
  getProps, findKeyframe, toggleKeyframes, setPlaying, setProjectSettings,
  getSegment, setEase,
  getTool, setTool, isPath, getPointIndex, getAngleSnap, toggleAngleSnap,
  setClosed, deletePoint, reversePath, setPointType, setEffect, resetEffects, updateAudio,
  getViewport, resetViewport, addPathLayers, addGroup, ungroup, setParent, getLayerTree, reorderSiblings,
  getSpan, applySpan, splitLayer
} from './state.js';
import { EFFECTS } from './effects.js';
import { loadAudio } from './audio.js';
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
const RATIOS = [['9:16', 9, 16], ['3:4', 3, 4], ['1:1', 1, 1], ['16:9', 16, 9]];
const SHORT_SIDES = [480, 720, 1080, 1440, 2160];

// Sisi terpendek = resolusi (1080p di 16:9 = 1920×1080); dibulatkan genap agar aman untuk video.
function sizeFor(ratioWidth, ratioHeight, side) {
  const even = value => Math.max(16, Math.round(value / 2) * 2);
  return ratioWidth >= ratioHeight
    ? { width: even(side * ratioWidth / ratioHeight), height: side }
    : { width: side, height: even(side * ratioHeight / ratioWidth) };
}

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
let layerListKey = '';
let reordering = false;
let propsKey = null;
let easingOpen = false;
let propSyncs = [];

export function initUI() {
  closeSheet = initSheets();
  initAddButtons();
  initHistoryButtons();
  initProjectDialog();
  subscribeSaveStatus(status => {
    const label = byId('save-status');
    label.dataset.status = status;
    label.textContent = SAVE_LABELS[status];
  });
  initPenBar();
  byId('zoom-reset').addEventListener('click', resetViewport);
  byId('preview-scale').addEventListener('change', event => setPreviewScale(Number(event.target.value)));
  subscribe(render);
}

function render() {
  byId('project-name').textContent = `${getProject().name} ▾`;
  byId('zoom-reset').textContent = `${Math.round(getViewport().zoom * 100)}%`;
  renderLayerList();
  renderProps();
  renderPenBar();
}

function createElement(tag, properties = {}, ...children) {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(...children);
  return element;
}

/* Panel layer */

function renderLayerList() {
  if (reordering) return;
  const { layers } = getProject();
  const selectedId = getSelectedLayer()?.id;
  const key = JSON.stringify([selectedId, layers.map(layer => [layer.id, layer.name, layer.parentId, layer.type])]);
  if (key === layerListKey) return;
  layerListKey = key;

  if (!layers.length) {
    byId('layers-body').replaceChildren(createElement('p', { className: 'empty', textContent: 'Belum ada layer.' }));
    return;
  }
  const list = createElement('ul', { className: 'layer-list' });
  // Layer teratas paling atas; isi grup menjorok di bawah grupnya.
  for (const { layer, depth } of getLayerTree()) {
    const grip = createElement('button', { className: 'grip', textContent: '≡', title: 'Seret untuk mengubah urutan' });
    const name = createElement('button', { className: 'layer-name', textContent: `${layer.type === 'group' ? '▣ ' : ''}${layer.name}` });
    const row = createElement('li', { className: 'layer-row' }, grip, name);
    row.dataset.id = layer.id;
    row.dataset.parent = layer.parentId ?? '';
    row.style.paddingLeft = `${depth * 18}px`;
    row.classList.toggle('selected', layer.id === selectedId);
    name.addEventListener('click', () => selectLayer(layer.id));
    grip.addEventListener('pointerdown', event => startReorder(event, list, row, layer.id));
    list.append(row);
  }
  byId('layers-body').replaceChildren(list);
}

function startReorder(event, list, row, layerId) {
  if (reordering || event.button !== 0) return;
  reordering = true;
  row.classList.add('dragging');
  const middle = element => {
    const rect = element.getBoundingClientRect();
    return rect.top + rect.height / 2;
  };

  // Baris lain yang dipindahkan, supaya baris yang diseret tetap di DOM.
  function onMove(moveEvent) {
    if (moveEvent.pointerId !== event.pointerId) return;
    while (row.previousElementSibling && moveEvent.clientY < middle(row.previousElementSibling)) {
      row.after(row.previousElementSibling);
    }
    while (row.nextElementSibling && moveEvent.clientY > middle(row.nextElementSibling)) {
      row.before(row.nextElementSibling);
    }
  }

  function onEnd(endEvent) {
    if (endEvent.pointerId !== event.pointerId) return;
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onEnd);
    window.removeEventListener('pointercancel', onEnd);
    // Urutan layer sejajar dibaca dari posisi baris; di data, urutan dari bawah ke atas.
    const siblings = [...list.children].filter(item => item.dataset.parent === row.dataset.parent);
    reordering = false;
    layerListKey = '';
    reorderSiblings(row.dataset.parent || null, siblings.map(item => item.dataset.id).reverse());
  }

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onEnd);
  window.addEventListener('pointercancel', onEnd);
}

function initAddButtons() {
  const fileInput = byId('image-input');
  for (const button of document.querySelectorAll('[data-add]')) {
    button.addEventListener('click', () => {
      if (button.dataset.add === 'pen') {
        selectLayer(null);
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
  const form = createElement('div', {}, buildEaseEditor(id));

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
    if (type === 'group') return;
    const splitButton = createElement('button', { className: 'wide-button', textContent: '✂ Potong di playhead' });
    splitButton.addEventListener('click', () => {
      setPlaying(false);
      const error = splitLayer(id);
      if (error) alert(error);
    });
    form.append(splitButton);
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
    const editButton = createElement('button', { className: 'wide-button', textContent: 'Edit titik' });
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
    const removeButton = createElement('button', { className: 'danger', textContent: 'Hapus layer' });
    removeButton.addEventListener('click', () => removeLayer(id));
    form.append(removeButton);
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

  if (type === 'group') {
    const ungroupButton = createElement('button', { className: 'wide-button', textContent: 'Bubarkan grup' });
    ungroupButton.addEventListener('click', () => {
      const error = ungroup(id);
      if (error) alert(error);
    });
    form.append(ungroupButton);
    const removeGroup = createElement('button', { className: 'danger', textContent: 'Hapus grup dan isinya' });
    removeGroup.addEventListener('click', () => removeLayer(id));
    form.append(removeGroup);
    return form;
  }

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

  const deleteButton = createElement('button', { className: 'danger', textContent: 'Hapus layer' });
  deleteButton.addEventListener('click', () => removeLayer(id));
  form.append(deleteButton);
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

function initPenBar() {
  const id = () => getSelectedLayer()?.id;
  const actions = {
    done: () => setTool('select'),
    close: () => setClosed(id(), !getSelectedLayer().content.closed),
    smooth: () => setPointType(id(), 'smooth'),
    corner: () => setPointType(id(), 'corner'),
    split: () => setPointType(id(), 'split'),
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
  bar.hidden = getTool() !== 'pen';
  if (bar.hidden) return;
  const layer = getSelectedLayer();
  const content = isPath(layer) ? layer.content : null;
  const hasPoint = Boolean(content) && getPointIndex() !== null;
  for (const button of bar.querySelectorAll('[data-pen]')) {
    const action = button.dataset.pen;
    if (['smooth', 'corner', 'split', 'delete'].includes(action)) button.disabled = !hasPoint;
    if (action === 'reverse') button.disabled = !content;
    if (action === 'close') {
      button.disabled = !content || content.points.length < 2;
      button.textContent = content?.closed ? 'Buka' : 'Tutup';
    }
    if (action === 'snap') button.setAttribute('aria-pressed', getAngleSnap());
    if (action === 'keyframe') {
      button.disabled = !content;
      const onKey = Boolean(layer && findKeyframe(layer, 'path'));
      button.textContent = onKey ? '◆ Key' : '◇ Key';
      button.classList.toggle('animated', Boolean(layer?.keyframes.path));
    }
  }
}

/* Editor easing */

// Kurva 0..1 digambar di kotak SVG: x 0..200, y 150 (nilai 0) sampai 50 (nilai 1).
function buildEaseEditor(id) {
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

  propSyncs.push(current => {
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
