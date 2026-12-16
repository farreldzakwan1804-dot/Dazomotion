import {
  getProject, loadProject, createProject, setProjectName, onProjectChange, ANIMATABLE, multiply
} from './state.js';
import { sanitizeEffects, EFFECTS } from './effects.js';

const DB_NAME = 'editor-animasi';
const STORE = 'projects';
const SAVE_DELAY = 400;
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

let database;
let currentId = null;
let openedAt = 0;
let updatedAt = 0;
let saveTimer = 0;
let reportError = () => {};
let saveStatus = 'saved';
const statusListeners = new Set();

function setStatus(next) {
  saveStatus = next;
  for (const listener of statusListeners) listener(next);
}

// Status: 'saved' | 'saving' | 'error'.
export function subscribeSaveStatus(listener) {
  statusListeners.add(listener);
  listener(saveStatus);
}

const result = request => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

const objectStore = () => database.transaction(STORE).objectStore(STORE);
const getRecord = id => result(objectStore().get(id));
const getRecords = () => result(objectStore().getAll());

function write(action) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE, 'readwrite');
    action(transaction.objectStore(STORE));
    // Commit langsung agar sempat tersimpan saat halaman ditutup.
    transaction.commit?.();
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
}

function newRecord(project) {
  const id = `project-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  return { id, updatedAt: Date.now(), openedAt: 0, project };
}

async function save() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  if (!currentId) return;
  const record = { id: currentId, updatedAt, openedAt, project: getProject() };
  setStatus('saving');
  try {
    await write(store => store.put(record));
    if (!saveTimer) setStatus('saved');
  } catch (error) {
    setStatus('error');
    reportError(error);
  }
}

const flush = () => saveTimer ? save() : Promise.resolve();

async function activate(record) {
  currentId = record.id;
  openedAt = Date.now();
  updatedAt = record.updatedAt;
  loadProject(record.project);
  await save();
}

// Proyek yang terakhir dibuka, atau proyek kosong bila belum ada.
async function activateLatest(fallback) {
  const records = await getRecords();
  records.sort((a, b) => b.openedAt - a.openedAt);
  await activate(records[0] ?? newRecord(fallback));
}

export async function initStorage(onError) {
  reportError = onError;
  const request = indexedDB.open(DB_NAME, 1);
  request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
  database = await result(request);
  database.onversionchange = () => database.close();
  navigator.storage?.persist?.();

  await activateLatest(getProject());

  onProjectChange(kind => {
    if (kind === 'load') return;
    updatedAt = Date.now();
    setStatus('saving');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, SAVE_DELAY);
  });
  // Simpan segera saat aplikasi ditutup atau pindah ke latar belakang.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush();
  });
  window.addEventListener('pagehide', flush);
}

export async function listProjects() {
  await flush();
  const records = await getRecords();
  return records
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map(({ id, updatedAt: time, project }) => ({ id, name: project.name, updatedAt: time, active: id === currentId }));
}

export async function createNewProject() {
  await flush();
  const names = (await getRecords()).map(record => record.project.name);
  let name = 'Proyek Baru';
  for (let number = 2; names.includes(name); number++) name = `Proyek Baru ${number}`;
  await activate(newRecord(createProject(name)));
}

export async function openProject(id) {
  if (id === currentId) return;
  await flush();
  const record = await getRecord(id);
  if (!record) throw new Error('Proyek tidak ditemukan (mungkin sudah dihapus)');
  await activate(record);
}

export async function deleteProject(id) {
  const wasCurrent = id === currentId;
  if (wasCurrent) {
    clearTimeout(saveTimer);
    saveTimer = 0;
    currentId = null;
  }
  await write(store => store.delete(id));
  if (wasCurrent) await activateLatest(createProject());
}

export async function renameProject(id, name) {
  if (id === currentId) {
    setProjectName(name);
    await save();
    return;
  }
  const record = await getRecord(id);
  record.project.name = name;
  record.updatedAt = Date.now();
  await write(store => store.put(record));
}

export function exportProject() {
  const project = getProject();
  return {
    fileName: `${project.name.replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'proyek'}.json`,
    blob: new Blob([JSON.stringify(project)], { type: 'application/json' })
  };
}

export async function importProject(text) {
  const project = normalizeProject(JSON.parse(text));
  await flush();
  await activate(newRecord(project));
}

/* Validasi file impor */

function invalid() {
  throw new Error('File bukan proyek yang valid');
}

const numberIn = (value, min = -1e7, max = 1e7) =>
  Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : invalid();

function normalizeProject(data) {
  if (data?.version !== 1 || !Array.isArray(data.layers)) invalid();
  const ids = new Set();
  return {
    version: 1,
    name: String(data.name || 'Impor'),
    width: numberIn(data.width, 16, 4096),
    height: numberIn(data.height, 16, 4096),
    fps: numberIn(data.fps, 1, 60),
    duration: numberIn(data.duration, 0.5, 600),
    background: HEX_COLOR.test(data.background) ? data.background : '#ffffff',
    layers: fixParents(data.layers.map((layer, index) => {
      const normalized = normalizeLayer(layer);
      if (ids.has(normalized.id)) normalized.id = `${normalized.id}-${index}`;
      ids.add(normalized.id);
      return normalized;
    }))
  };
}

// Induk harus grup yang ada dan tidak boleh membentuk lingkaran; selain itu layer jadi layer akar.
function fixParents(layers) {
  const byId = new Map(layers.map(layer => [layer.id, layer]));
  const valid = layer => {
    const parent = byId.get(layer.parentId);
    return parent?.type === 'group' && layer.type !== 'audio';
  };
  for (const layer of layers) {
    if (layer.parentId && !valid(layer)) layer.parentId = null;
  }
  for (const layer of layers) {
    const seen = new Set([layer.id]);
    for (let parent = byId.get(layer.parentId); parent; parent = byId.get(parent.parentId)) {
      if (seen.has(parent.id)) {
        layer.parentId = null;
        break;
      }
      seen.add(parent.id);
    }
  }
  return layers;
}

function normalizeContent(type, content = {}) {
  const color = HEX_COLOR.test(content.fill) ? content.fill : '#000000';
  if (type === 'group') return {};
  if (type === 'audio' || type === 'video') {
    if (!String(content.src).startsWith(`data:${type}/`)) invalid();
    const duration = numberIn(content.duration, 0.01, 36000);
    const fadeIn = numberIn(content.fadeIn ?? 0, 0, duration);
    const media = {
      src: content.src,
      name: String(content.name ?? type),
      duration,
      start: numberIn(content.start ?? 0, 0, 600),
      volume: numberIn(content.volume ?? 1, 0, 2),
      fadeIn,
      fadeOut: numberIn(content.fadeOut ?? 0, 0, duration - fadeIn),
      muted: content.muted === true,
      offset: numberIn(content.offset ?? 0, 0, duration)
    };
    return type === 'video'
      ? { ...media, width: numberIn(content.width, 1, 16384), height: numberIn(content.height, 1, 16384) }
      : media;
  }
  if (type === 'text') {
    return { text: String(content.text ?? ''), fontSize: numberIn(content.fontSize, 1, 2000), fill: color };
  }
  if (content.shape === 'path') return normalizePath(content, color);
  const size = { width: numberIn(content.width, 1, 8192), height: numberIn(content.height, 1, 8192) };
  if (type === 'shape') {
    return { shape: content.shape === 'ellipse' ? 'ellipse' : 'rect', ...size, fill: color };
  }
  // Hanya gambar tertanam, supaya impor tidak mengambil data dari internet.
  if (!String(content.src).startsWith('data:image/')) invalid();
  return { src: content.src, ...size };
}

const normalizePoints = points => points.map(point => ({
  ...Object.fromEntries(['x', 'y', 'inX', 'inY', 'outX', 'outY'].map(key => [key, numberIn(point[key])])),
  smooth: point.smooth === true
}));

function normalizePath(content, color) {
  if (!Array.isArray(content.points)) invalid();
  const choice = (value, options) => options.includes(value) ? value : options[0];
  return {
    shape: 'path',
    points: normalizePoints(content.points),
    closed: content.closed === true,
    fill: color,
    fillOn: content.fillOn === true,
    stroke: HEX_COLOR.test(content.stroke) ? content.stroke : '#000000',
    strokeWidth: numberIn(content.strokeWidth, 0, 500),
    cap: choice(content.cap, ['round', 'butt', 'square']),
    join: choice(content.join, ['round', 'miter', 'bevel']),
    dash: numberIn(content.dash, 0, 500),
    gap: numberIn(content.gap, 0, 500)
  };
}

function normalizeKeyframes(keyframes = {}) {
  const output = {};
  for (const key of [...ANIMATABLE, 'fill', 'path', ...EFFECTS.map(effect => effect.type)]) {
    if (!Array.isArray(keyframes[key]) || !keyframes[key].length) continue;
    output[key] = keyframes[key].map(frame => {
      let value;
      if (key === 'fill') value = HEX_COLOR.test(frame.v) ? frame.v : invalid();
      else if (key === 'path') value = Array.isArray(frame.v) ? normalizePoints(frame.v) : invalid();
      else value = numberIn(frame.v);
      const item = { t: numberIn(frame.t, 0, 600), v: value, ease: String(frame.ease ?? 'linear') };
      if (Array.isArray(frame.curve) && frame.curve.length === 4) {
        item.curve = frame.curve.map(point => numberIn(point, -5, 5));
      }
      return item;
    }).sort((a, b) => a.t - b.t);
  }
  return output;
}

// Batang waktu opsional; yang tidak sah dibuang sehingga layer tampil penuh.
function normalizeSpan(span) {
  const start = Number(span?.start);
  const end = span?.end === null || span?.end === undefined ? null : Number(span.end);
  const valid = Number.isFinite(start) && start >= 0 && start <= 3600
    && (end === null || (Number.isFinite(end) && end >= start + 0.01 && end <= 3600));
  return valid ? { span: { start, end } } : {};
}

function normalizeLayer(layer) {
  if (!['shape', 'text', 'image', 'audio', 'video', 'group'].includes(layer?.type)) invalid();
  const props = layer.props ?? {};
  const content = normalizeContent(layer.type, layer.content);
  const keyframes = normalizeKeyframes(layer.keyframes);
  // Keyframe bentuk hanya sah untuk path dengan jumlah titik yang sama di semua keyframe.
  if (keyframes.path && !(content.shape === 'path' && keyframes.path.every(frame => frame.v.length === content.points.length))) {
    delete keyframes.path;
  }
  return {
    id: String(layer.id),
    type: layer.type,
    name: String(layer.name || 'Layer'),
    parentId: typeof layer.parentId === 'string' ? layer.parentId : null,
    visible: layer.visible !== false,
    locked: layer.locked === true,
    props: Object.fromEntries(ANIMATABLE.map(key => [key, numberIn(props[key])])),
    content,
    ...normalizeSpan(layer.span),
    effects: sanitizeEffects(layer.effects),
    keyframes
  };
}

/* ---------- Impor SVG: setiap bentuk jadi layer path yang bisa diedit pen tool ---------- */

const MAX_SVG_PATHS = 500;
const SKIP_TAGS = new Set(['defs', 'clipPath', 'mask', 'symbol', 'metadata', 'title', 'desc', 'style',
  'linearGradient', 'radialGradient', 'pattern', 'filter', 'marker']);
const UNSUPPORTED_TAGS = new Set(['text', 'image', 'use', 'foreignObject']);
const INHERITED = ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray'];
const NAMED_COLORS = {
  black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', lime: '#00ff00', blue: '#0000ff',
  yellow: '#ffff00', orange: '#ffa500', gray: '#808080', grey: '#808080', purple: '#800080', pink: '#ffc0cb',
  cyan: '#00ffff', aqua: '#00ffff', magenta: '#ff00ff', fuchsia: '#ff00ff', brown: '#a52a2a', navy: '#000080',
  teal: '#008080', silver: '#c0c0c0', maroon: '#800000', olive: '#808000', gold: '#ffd700'
};
const IDENTITY = [1, 0, 0, 1, 0, 0];
const NUMBER = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/y;

const applyMatrix = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

function parseTransform(text) {
  let total = IDENTITY;
  for (const [, name, args] of text.matchAll(/(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g)) {
    const v = args.split(/[\s,]+/).filter(Boolean).map(Number);
    const radians = degrees => degrees * Math.PI / 180;
    let m = IDENTITY;
    if (name === 'matrix' && v.length === 6) m = v;
    else if (name === 'translate') m = [1, 0, 0, 1, v[0] ?? 0, v[1] ?? 0];
    else if (name === 'scale') m = [v[0] ?? 1, 0, 0, v[1] ?? v[0] ?? 1, 0, 0];
    else if (name === 'skewX') m = [1, 0, Math.tan(radians(v[0] ?? 0)), 1, 0, 0];
    else if (name === 'skewY') m = [1, Math.tan(radians(v[0] ?? 0)), 0, 1, 0, 0];
    else if (name === 'rotate') {
      const [angle = 0, cx = 0, cy = 0] = v;
      const [cos, sin] = [Math.cos(radians(angle)), Math.sin(radians(angle))];
      m = multiply(multiply([1, 0, 0, 1, cx, cy], [cos, sin, -sin, cos, 0, 0]), [1, 0, 0, 1, -cx, -cy]);
    }
    if (m.every(Number.isFinite)) total = multiply(total, m);
  }
  return total;
}

function parseColor(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (!text || text === 'none' || text === 'transparent') return null;
  if (/^#[0-9a-f]{3}$/.test(text)) return `#${[...text.slice(1)].map(c => c + c).join('')}`;
  if (/^#[0-9a-f]{6}/.test(text)) return text.slice(0, 7);
  const rgb = /^rgba?\(([^)]+)\)/.exec(text);
  if (rgb) {
    const channels = rgb[1].split(/[\s,/]+/).slice(0, 3).map(part => {
      const number = parseFloat(part) * (part.endsWith('%') ? 2.55 : 1);
      return Math.min(255, Math.max(0, Math.round(number || 0))).toString(16).padStart(2, '0');
    });
    return `#${channels.join('')}`;
  }
  if (text.startsWith('url(')) return '#808080'; // gradien/pola belum didukung
  return NAMED_COLORS[text] ?? '#000000';
}

function parseDeclarations(text) {
  const result = {};
  for (const part of text.split(';')) {
    const index = part.indexOf(':');
    if (index > 0) result[part.slice(0, index).trim()] = part.slice(index + 1).trim();
  }
  return result;
}

// Hanya selektor sederhana: .kelas, #id, atau nama tag.
function readCssRules(root) {
  const rules = [];
  for (const style of root.getElementsByTagName('style')) {
    for (const [, selectors, body] of style.textContent.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
      const declarations = parseDeclarations(body);
      for (const selector of selectors.split(',').map(item => item.trim())) {
        if (/^[.#]?[\w-]+$/.test(selector)) rules.push([selector, declarations]);
      }
    }
  }
  return rules;
}

function matchesSelector(element, selector) {
  if (selector.startsWith('.')) return element.classList.contains(selector.slice(1));
  if (selector.startsWith('#')) return element.id === selector.slice(1);
  return element.localName === selector;
}

function readStyle(element, rules) {
  const style = {};
  for (const { name, value } of element.attributes) style[name] = value;
  for (const [selector, declarations] of rules) {
    if (matchesSelector(element, selector)) Object.assign(style, declarations);
  }
  return Object.assign(style, parseDeclarations(element.getAttribute('style') ?? ''));
}

function arcToCubics(x1, y1, rx, ry, degrees, large, sweep, x2, y2) {
  const phi = degrees * Math.PI / 180;
  const [cos, sin] = [Math.cos(phi), Math.sin(phi)];
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const x1p = cos * dx + sin * dy;
  const y1p = -sin * dx + cos * dy;
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  const lambda = x1p ** 2 / rx ** 2 + y1p ** 2 / ry ** 2;
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const numerator = rx ** 2 * ry ** 2 - rx ** 2 * y1p ** 2 - ry ** 2 * x1p ** 2;
  const denominator = rx ** 2 * y1p ** 2 + ry ** 2 * x1p ** 2;
  const coef = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, numerator / denominator));
  const cxp = coef * rx * y1p / ry;
  const cyp = -coef * ry * x1p / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2;
  const cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const theta1 = Math.atan2((y1p - cyp) / ry, (x1p - cxp) / rx);
  const theta2 = Math.atan2((-y1p - cyp) / ry, (-x1p - cxp) / rx);
  let delta = theta2 - theta1;
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  if (sweep && delta < 0) delta += 2 * Math.PI;
  const count = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2) - 1e-9));
  const step = delta / count;
  const k = 4 / 3 * Math.tan(step / 4);
  const point = theta => [
    cx + rx * Math.cos(theta) * cos - ry * Math.sin(theta) * sin,
    cy + rx * Math.cos(theta) * sin + ry * Math.sin(theta) * cos
  ];
  const slope = theta => [
    -rx * Math.sin(theta) * cos - ry * Math.cos(theta) * sin,
    -rx * Math.sin(theta) * sin + ry * Math.cos(theta) * cos
  ];
  return Array.from({ length: count }, (_, index) => {
    const [a, b] = [theta1 + step * index, theta1 + step * (index + 1)];
    const [p, q] = [point(a), point(b)];
    const [da, db] = [slope(a), slope(b)];
    const end = index === count - 1 ? [x2, y2] : q;
    return [p[0] + k * da[0], p[1] + k * da[1], q[0] - k * db[0], q[1] - k * db[1], end[0], end[1]];
  });
}

// Mengubah atribut "d" jadi subpath: node {x, y, ix, iy, ox, oy} dengan handle absolut.
function parsePathData(d) {
  const subpaths = [];
  let nodes = null;
  let pos = 0;
  let [x, y, startX, startY] = [0, 0, 0, 0];
  const node = (px, py) => ({ x: px, y: py, ix: px, iy: py, ox: px, oy: py });
  const skip = () => { while (pos < d.length && /[\s,]/.test(d[pos])) pos++; };
  const number = () => {
    skip();
    NUMBER.lastIndex = pos;
    const match = NUMBER.exec(d);
    if (!match) throw new Error('path rusak');
    pos += match[0].length;
    return Number(match[0]);
  };
  const flag = () => {
    skip();
    if (d[pos] !== '0' && d[pos] !== '1') throw new Error('path rusak');
    return d[pos++] === '1';
  };
  const endSub = closed => {
    if (nodes?.length >= 2) subpaths.push({ nodes, closed });
    nodes = null;
  };
  const begin = (px, py) => {
    endSub(false);
    nodes = [node(px, py)];
    [x, y, startX, startY] = [px, py, px, py];
  };
  const lineTo = (px, py) => {
    if (!nodes) begin(x, y);
    nodes.push(node(px, py));
    [x, y] = [px, py];
  };
  const curveTo = (c1x, c1y, c2x, c2y, px, py) => {
    if (!nodes) begin(x, y);
    Object.assign(nodes.at(-1), { ox: c1x, oy: c1y });
    nodes.push({ x: px, y: py, ix: c2x, iy: c2y, ox: px, oy: py });
    [x, y] = [px, py];
  };

  let command = '';
  let lastCubic = null;
  let lastQuad = null;
  while (true) {
    skip();
    if (pos >= d.length) break;
    if (/[A-Za-z]/.test(d[pos])) command = d[pos++];
    else if (!command || /z/i.test(command)) throw new Error('path rusak');
    const relative = command === command.toLowerCase();
    const type = command.toUpperCase();
    const [offsetX, offsetY] = relative ? [x, y] : [0, 0];
    const [previousCubic, previousQuad] = [lastCubic, lastQuad];
    lastCubic = lastQuad = null;

    if (type === 'Z') {
      if (nodes?.length > 1) {
        const [first, last] = [nodes[0], nodes.at(-1)];
        if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-6) {
          Object.assign(first, { ix: last.ix, iy: last.iy });
          nodes.pop();
        }
      }
      endSub(true);
      [x, y] = [startX, startY];
    } else if (type === 'M') {
      begin(offsetX + number(), offsetY + number());
      command = relative ? 'l' : 'L';
    } else if (type === 'L') {
      lineTo(offsetX + number(), offsetY + number());
    } else if (type === 'H') {
      lineTo(offsetX + number(), y);
    } else if (type === 'V') {
      lineTo(x, offsetY + number());
    } else if (type === 'C' || type === 'S') {
      const [c1x, c1y] = type === 'C'
        ? [offsetX + number(), offsetY + number()]
        : (previousCubic ? [2 * x - previousCubic[0], 2 * y - previousCubic[1]] : [x, y]);
      const [c2x, c2y, px, py] = [offsetX + number(), offsetY + number(), offsetX + number(), offsetY + number()];
      curveTo(c1x, c1y, c2x, c2y, px, py);
      lastCubic = [c2x, c2y];
    } else if (type === 'Q' || type === 'T') {
      const [qx, qy] = type === 'Q'
        ? [offsetX + number(), offsetY + number()]
        : (previousQuad ? [2 * x - previousQuad[0], 2 * y - previousQuad[1]] : [x, y]);
      const [px, py] = [offsetX + number(), offsetY + number()];
      curveTo(x + 2 / 3 * (qx - x), y + 2 / 3 * (qy - y), px + 2 / 3 * (qx - px), py + 2 / 3 * (qy - py), px, py);
      lastQuad = [qx, qy];
    } else if (type === 'A') {
      const [rx, ry, rotation] = [number(), number(), number()];
      const [large, sweep] = [flag(), flag()];
      const [px, py] = [offsetX + number(), offsetY + number()];
      if (rx === 0 || ry === 0) lineTo(px, py);
      else for (const segment of arcToCubics(x, y, rx, ry, rotation, large, sweep, px, py)) curveTo(...segment);
    } else {
      throw new Error('path rusak');
    }
  }
  endSub(false);
  return subpaths;
}

function shapeToPathData(element) {
  const read = (name, fallback = 0) => {
    const value = parseFloat(element.getAttribute(name));
    return Number.isFinite(value) ? value : fallback;
  };
  switch (element.localName) {
    case 'path': return element.getAttribute('d') ?? '';
    case 'line': return `M ${read('x1')} ${read('y1')} L ${read('x2')} ${read('y2')}`;
    case 'polyline':
    case 'polygon': {
      const numbers = (element.getAttribute('points') ?? '').match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? [];
      const pairs = [];
      for (let i = 0; i + 1 < numbers.length; i += 2) pairs.push(`${numbers[i]} ${numbers[i + 1]}`);
      return pairs.length < 2 ? '' : `M ${pairs.join(' L ')}${element.localName === 'polygon' ? ' Z' : ''}`;
    }
    case 'circle':
    case 'ellipse': {
      const [cx, cy] = [read('cx'), read('cy')];
      const [rx, ry] = element.localName === 'circle' ? [read('r'), read('r')] : [read('rx'), read('ry')];
      if (rx <= 0 || ry <= 0) return '';
      return `M ${cx + rx} ${cy} A ${rx} ${ry} 0 1 1 ${cx - rx} ${cy} A ${rx} ${ry} 0 1 1 ${cx + rx} ${cy} Z`;
    }
    case 'rect': {
      const [x, y, w, h] = [read('x'), read('y'), read('width'), read('height')];
      if (w <= 0 || h <= 0) return '';
      const rxAttr = read('rx', NaN);
      const ryAttr = read('ry', NaN);
      const rx = Math.min(w / 2, Number.isFinite(rxAttr) ? rxAttr : (Number.isFinite(ryAttr) ? ryAttr : 0));
      const ry = Math.min(h / 2, Number.isFinite(ryAttr) ? ryAttr : rx);
      if (rx <= 0 || ry <= 0) return `M ${x} ${y} H ${x + w} V ${y + h} H ${x} Z`;
      return `M ${x + rx} ${y} H ${x + w - rx} A ${rx} ${ry} 0 0 1 ${x + w} ${y + ry} V ${y + h - ry} `
        + `A ${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h} H ${x + rx} A ${rx} ${ry} 0 0 1 ${x} ${y + h - ry} `
        + `V ${y + ry} A ${rx} ${ry} 0 0 1 ${x + rx} ${y} Z`;
    }
    default: return '';
  }
}

function buildShapes(data, style, matrix) {
  const fill = parseColor(style.fill);
  const stroke = parseColor(style.stroke);
  if (!fill && !stroke) return [];
  const scale = Math.sqrt(Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]));
  const width = parseFloat(style['stroke-width']);
  const dashes = String(style['stroke-dasharray'] ?? '').split(/[\s,]+/).map(Number).filter(value => value > 0);
  const choice = (value, options) => options.includes(value) ? value : options[0];
  const common = {
    fill: fill ?? '#4f8cff',
    fillOn: Boolean(fill),
    stroke: stroke ?? '#000000',
    strokeWidth: stroke ? Math.min(500, (Number.isFinite(width) ? width : 1) * scale) : 0,
    cap: choice(style['stroke-linecap'], ['round', 'butt', 'square']),
    join: choice(style['stroke-linejoin'], ['round', 'miter', 'bevel']),
    dash: dashes.length ? Math.min(500, dashes[0] * scale) : 0,
    gap: dashes.length ? Math.min(500, (dashes[1] ?? dashes[0]) * scale) : 12,
    opacity: style.opacity
  };
  const toPoint = ({ x, y, ix, iy, ox, oy }) => {
    const [px, py] = applyMatrix(matrix, x, y);
    const [inX, inY] = applyMatrix(matrix, ix, iy);
    const [outX, outY] = applyMatrix(matrix, ox, oy);
    return { x: px, y: py, inX: inX - px, inY: inY - py, outX: outX - px, outY: outY - py, smooth: false };
  };
  return parsePathData(data).map(({ nodes, closed }) => ({ ...common, points: nodes.map(toPoint), closed }));
}

function walkSvg(element, inherited, matrix, rules, result) {
  const tag = element.localName;
  if (SKIP_TAGS.has(tag)) return;
  const own = readStyle(element, rules);
  if (own.display === 'none' || own.visibility === 'hidden') return;
  const style = { ...inherited };
  for (const key of INHERITED) {
    if (own[key] !== undefined && own[key] !== 'inherit') style[key] = own[key];
  }
  const opacity = parseFloat(own.opacity);
  style.opacity = inherited.opacity * (Number.isFinite(opacity) ? Math.min(1, Math.max(0, opacity)) : 1);
  const current = multiply(matrix, own.transform ? parseTransform(own.transform) : IDENTITY);

  if (['g', 'svg', 'a'].includes(tag)) {
    for (const child of element.children) walkSvg(child, style, current, rules, result);
    return;
  }
  if (UNSUPPORTED_TAGS.has(tag)) {
    result.skipped++;
    return;
  }
  const data = shapeToPathData(element);
  if (!data) return;
  try {
    result.shapes.push(...buildShapes(data, style, current));
  } catch {
    result.skipped++;
  }
  if (result.shapes.length > MAX_SVG_PATHS) throw new Error(`SVG terlalu kompleks (lebih dari ${MAX_SVG_PATHS} path)`);
}

// Hasil: bentuk dalam koordinat SVG; penempatan dan skala diatur state.js (addPathLayers).
export function parseSvg(text) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const root = doc.documentElement;
  if (doc.querySelector('parsererror') || root.localName !== 'svg') throw new Error('bukan file SVG yang valid');
  const result = { shapes: [], skipped: 0 };
  const base = { fill: 'black', stroke: 'none', opacity: 1 };
  walkSvg(root, base, IDENTITY, readCssRules(root), result);
  if (!result.shapes.length) throw new Error('tidak ada bentuk yang bisa diimpor');
  return result;
}
