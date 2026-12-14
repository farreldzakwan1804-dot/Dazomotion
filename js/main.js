import { initRenderer } from './renderer.js';
import { initInteraction } from './interaction.js';
import { initUI } from './ui.js';
import { initTimeline } from './timeline.js';
import { initHistory } from './history.js';
import { initStorage } from './storage.js';
import { initAudio } from './audio.js';

initHistory();
initUI();
initRenderer(document.getElementById('canvas'), document.getElementById('overlay'));
initInteraction(document.getElementById('stage'));
initTimeline(document.getElementById('timeline-body'));
initAudio();

let storageErrorShown = false;
function showStorageError(error) {
  console.error(error);
  if (storageErrorShown) return;
  storageErrorShown = true;
  alert('Proyek tidak bisa disimpan di browser ini (mode privat atau memori penuh). Ekspor .json agar tidak hilang.');
}
initStorage(showStorageError).catch(showStorageError);

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js')
    .catch(error => console.error('Service worker gagal didaftarkan:', error));
}
