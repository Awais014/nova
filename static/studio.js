// Project a ribbed elliptical track into the hero. The shoe stays in front of
// the moving track, so product photos don't need a WebGL-capable device.
(() => {
  const stage = document.querySelector('.stage');
  const canvas = document.querySelector('#track');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const motion = matchMedia('(prefers-reduced-motion: no-preference)');
  const pointer = matchMedia('(hover: hover) and (pointer: fine)');
  let targetX = 0, targetY = 0, x = 0, y = 0, frame = 0;

  function draw() {
    const width = canvas.width, height = canvas.height;
    ctx.clearRect(0, 0, width, height);
    ctx.setTransform(width / 1000, 0, 0, height / 800, width / 2, height / 2);
    const tilt = -.53 + y * .07;
    const cos = Math.cos(tilt), sin = Math.sin(tilt);
    const pitch = .94 + x * .09;
    const ribs = [];
    for (let i = 0; i < 260; i++) {
      const t = i * Math.PI * 2 / 260;
      const a = 411 * Math.cos(t);
      const b = 390 * Math.sin(t) * Math.cos(pitch);
      const z = 390 * Math.sin(t) * Math.sin(pitch);
      const scale = 1450 / (1450 - z);
      ribs.push({
        left: (a * cos - b * sin) * scale,
        top: (a * sin + b * cos) * scale,
        depth: z, radius: 51 * scale,
        angle: Math.atan2(Math.cos(t) * Math.cos(pitch), -Math.sin(t)) + tilt,
        width: Math.max(.27, Math.abs(Math.cos(t) * Math.sin(pitch)))
      });
    }
    // Back to front, with a softbox reflection across the upper-left edge.
    ribs.sort((a, b) => a.depth - b.depth);
    const paint = ctx.createRadialGradient(-.38,-.6,.03,0,0,1);
    paint.addColorStop(0,'#ffad67');
    paint.addColorStop(.28,'#ff782d');
    paint.addColorStop(.65,'#ff500b');
    paint.addColorStop(.91,'#d82e00');
    paint.addColorStop(1,'#982100');
    ctx.fillStyle = paint;
    for (const rib of ribs) {
      ctx.save();
      ctx.translate(rib.left, rib.top);
      ctx.rotate(rib.angle);
      ctx.scale(rib.radius * rib.width, rib.radius);
      ctx.beginPath();
      ctx.arc(0, 0, 1, 0, 2 * Math.PI);
      ctx.fill();
      ctx.restore();
    }
    ctx.resetTransform();
  }

  function resize() {
    const ratio = Math.min(devicePixelRatio, 2);
    canvas.width = Math.round(canvas.clientWidth * ratio);
    canvas.height = Math.round(canvas.clientHeight * ratio);
    draw();
  }
  new ResizeObserver(resize).observe(canvas);

  function step() {
    x += (targetX - x) * .13;
    y += (targetY - y) * .13;
    draw();
    frame = 0;
    if (Math.abs(x - targetX) + Math.abs(y - targetY) > .005) frame = requestAnimationFrame(step);
  }

  function aim(horizontal, vertical) {
    targetX = horizontal;
    targetY = vertical;
    if (!frame) frame = requestAnimationFrame(step);
  }
  stage.addEventListener('pointermove', event => {
    if (!motion.matches || !pointer.matches) return;
    const rect = stage.getBoundingClientRect();
    aim(2 * (event.clientX - rect.left) / rect.width - 1, 2 * (event.clientY - rect.top) / rect.height - 1);
  });
  stage.addEventListener('pointerleave', () => aim(0, 0));
  motion.addEventListener('change', () => {
    if (!motion.matches) {
      x = y = 0;
      aim(0, 0);
    }
  });
})();
