import { getProject, restoreProject, onProjectChange } from './state.js';

const LIMIT = 100;
const IDLE_DELAY = 500;

const listeners = new Set();
const pointersDown = new Set();
let past = [];
let future = [];
let present;
let timer = 0;

// Salinan objek; string (termasuk data gambar) tetap dipakai bersama agar hemat memori.
function clone(value) {
  if (Array.isArray(value)) return value.map(clone);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)]));
}

function isEqual(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => isEqual(a[key], b[key]));
}

function notify() {
  const state = { canUndo: past.length > 0 || timer !== 0, canRedo: future.length > 0 && timer === 0 };
  for (const listener of listeners) listener(state);
}

// Perubahan yang tertunda dijadikan satu langkah undo.
function commit() {
  if (!timer) return;
  clearTimeout(timer);
  timer = 0;
  const next = clone(getProject());
  if (!isEqual(next, present)) {
    past.push(present);
    if (past.length > LIMIT) past.shift();
    present = next;
    future = [];
  }
  notify();
}

function schedule() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (pointersDown.size) schedule();
    else commit();
  }, IDLE_DELAY);
}

function reset() {
  clearTimeout(timer);
  timer = 0;
  past = [];
  future = [];
  present = clone(getProject());
  notify();
}

export function subscribeHistory(listener) {
  listeners.add(listener);
  notify();
}

export function undo() {
  commit();
  if (!past.length) return;
  future.push(present);
  present = past.pop();
  restoreProject(clone(present));
  notify();
}

export function redo() {
  commit();
  if (!future.length) return;
  past.push(present);
  present = future.pop();
  restoreProject(clone(present));
  notify();
}

export function initHistory() {
  reset();
  onProjectChange(kind => {
    if (kind === 'load') reset();
    if (kind !== 'edit') return;
    schedule();
    notify();
  });
  // Gestur baru menutup langkah sebelumnya.
  window.addEventListener('pointerdown', event => {
    commit();
    pointersDown.add(event.pointerId);
  }, true);
  const release = event => pointersDown.delete(event.pointerId);
  window.addEventListener('pointerup', release, true);
  window.addEventListener('pointercancel', release, true);
}
