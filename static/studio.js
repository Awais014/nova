// Move the display camera while leaving the catalog controls stationary.
const stage = document.querySelector('.stage');
const motion = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
let frame = 0;

function centerScene() {
  cancelAnimationFrame(frame);
  stage.style.removeProperty('--yaw');
  stage.style.removeProperty('--pitch');
}

stage.addEventListener('pointermove', event => {
  if (!motion.matches) return;
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => {
    const bounds = stage.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width - 0.5;
    const y = (event.clientY - bounds.top) / bounds.height - 0.5;
    stage.style.setProperty('--yaw', (x * 24) + 'deg');
    stage.style.setProperty('--pitch', (-y * 16) + 'deg');
  });
});
stage.addEventListener('pointerleave', centerScene);
motion.addEventListener('change', centerScene);
