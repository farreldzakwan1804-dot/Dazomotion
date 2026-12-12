const listeners = new Set();
let project = createProject();

function createProject(name = 'Proyek Baru') {
  return { version: 1, name, width: 1280, height: 720, fps: 30, duration: 5, layers: [] };
}

export function subscribe(listener) {
  listeners.add(listener);
  listener(project);
}
