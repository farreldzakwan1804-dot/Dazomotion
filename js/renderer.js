import { subscribe } from './state.js';

const MARGIN = 12;

export function initRenderer(canvas) {
  const stage = canvas.parentElement;
  const context = canvas.getContext('2d');
  let project;

  function draw() {
    const availableWidth = stage.clientWidth - MARGIN * 2;
    const availableHeight = stage.clientHeight - MARGIN * 2;
    if (availableWidth <= 0 || availableHeight <= 0) return;

    const fit = Math.min(availableWidth / project.width, availableHeight / project.height);
    canvas.style.width = `${project.width * fit}px`;
    canvas.style.height = `${project.height * fit}px`;

    const pixelRatio = window.devicePixelRatio || 1;
    canvas.width = Math.round(project.width * fit * pixelRatio);
    canvas.height = Math.round(project.height * fit * pixelRatio);
    // Semua gambar memakai koordinat proyek.
    context.setTransform(canvas.width / project.width, 0, 0, canvas.height / project.height, 0, 0);
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, project.width, project.height);
  }

  subscribe(nextProject => {
    project = nextProject;
    draw();
  });
  new ResizeObserver(draw).observe(stage);
}
