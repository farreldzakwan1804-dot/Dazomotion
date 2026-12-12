import { initRenderer } from './renderer.js';
import { initUI } from './ui.js';

initUI();
initRenderer(document.getElementById('canvas'));

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js')
    .catch(error => console.error('Service worker gagal didaftarkan:', error));
}
