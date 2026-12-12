import { subscribe } from './state.js';

const SWIPE_CLOSE_DISTANCE = 40;

export function initUI() {
  initSheets();
  subscribe(renderProjectInfo);
}

function renderProjectInfo(project) {
  document.getElementById('project-name').textContent = project.name;
  document.getElementById('layers-body').innerHTML = '<p class="empty">Belum ada layer.</p>';
  document.getElementById('props-body').innerHTML = `
    <dl>
      <dt>Ukuran</dt><dd>${Number(project.width)} × ${Number(project.height)}</dd>
      <dt>FPS</dt><dd>${Number(project.fps)}</dd>
      <dt>Durasi</dt><dd>${Number(project.duration)} dtk</dd>
    </dl>`;
  document.getElementById('timeline-body').innerHTML = '<p class="empty">Timeline kosong.</p>';
}

function initSheets() {
  const buttons = document.querySelectorAll('#toolbar [data-sheet]');

  function openSheet(id) {
    for (const button of buttons) {
      const isOpen = button.dataset.sheet === id;
      button.setAttribute('aria-expanded', isOpen);
      document.getElementById(button.dataset.sheet).classList.toggle('open', isOpen);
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

  document.getElementById('stage').addEventListener('pointerdown', () => openSheet(null));
}
