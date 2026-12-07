export function createIntro(scene) {
  const motion = matchMedia('(prefers-reduced-motion: no-preference)');
  const ring = scene.querySelector('.intro-frame');
  const outline = scene.querySelector('.intro-outline');
  const shape = scene.querySelector('#intro-shape');
  const spark = scene.querySelector('.intro-spark');
  const halo = scene.querySelector('.intro-halo');
  const length = shape.getTotalLength();
  const titleReady = motion.matches ? revealTitle(scene, motion) : Promise.resolve();
  let started;
  let frame;
  let previous;
  let displayed = 0;
  let velocity = 0;
  let target = 0;
  let complete = false;

  ring.setAttribute('role', 'progressbar');
  ring.setAttribute('aria-label', 'Загрузка сцены');
  ring.removeAttribute('aria-hidden');
  ring.setAttribute('aria-valuenow', '0');
  motion.addEventListener('change', syncMotion);

  function begin() {
    started = performance.now();
    schedule();
  }

  function update(value) {
    const next = Math.min(value, 0.999);
    if (complete || !Number.isFinite(value) || next <= target) return;
    target = next;
    schedule();
  }

  function finish() {
    complete = true;
    cancelAnimationFrame(frame);
    motion.removeEventListener('change', syncMotion);
    paint(1);
    spark.setAttribute('opacity', '0');
    delete scene.dataset.loading;
    ring.setAttribute('aria-hidden', 'true');
    ring.removeAttribute('role');
    ring.removeAttribute('aria-valuenow');
    ring.removeAttribute('aria-label');
  }

  function syncMotion() {
    cancelAnimationFrame(frame);
    frame = undefined;
    previous = undefined;
    velocity = 0;
    schedule();
  }

  function schedule() {
    if (!motion.matches) {
      displayed = target;
      spark.setAttribute('opacity', '0');
      paint(displayed);
    } else if (frame === undefined) {
      frame = requestAnimationFrame(render);
    }
  }

  function render(now) {
    frame = undefined;
    const delta = Math.min(20, Math.max(0, now - (previous ?? now))) / 1000;
    previous = now;

    // A critically damped spring keeps its velocity when a new batch of bytes arrives.
    // Integrate at most one short step so a missed frame cannot leap around the contour.
    const rate = 20;
    const gap = target - displayed;
    const decay = Math.exp(-rate * delta);
    const slope = rate * gap - velocity;
    const remaining = (gap + slope * delta) * decay;
    if (remaining * length <= 0.25) {
      displayed = target;
      velocity = 0;
    } else {
      displayed = Math.max(displayed, target - remaining);
      velocity = (velocity + rate * slope * delta) * decay;
    }
    paint(displayed);

    if (started !== undefined) {
      const age = Math.max(0, now - started);
      const flash = Math.sin(Math.PI * clamp(age / 185)) ** 2;
      const fade = clamp((1 - displayed) / 0.085);
      const tip = shape.getPointAtLength(length * displayed);
      spark.setAttribute('transform', `translate(${tip.x} ${tip.y})`);
      spark.setAttribute('opacity', Math.min(1, 0.88 * clamp(age / 55) + flash * 0.4) * fade);
      halo.setAttribute('r', 12 + flash * 10);
      if (age < 185 || displayed < target) {
        schedule();
        return;
      }
    }

    previous = undefined;
  }

  function paint(value) {
    outline.style.setProperty('--line-opacity', value > 0 ? 1 : 0);
    outline.style.setProperty('--line-offset', 1 - value);
    const percent = String(Math.floor(value * 100));
    if (ring.getAttribute('aria-valuenow') !== percent) ring.setAttribute('aria-valuenow', percent);
  }

  return { titleReady, begin, update, finish };
}

function revealTitle(scene, motion) {
  const button = scene.querySelector('.intro-button');
  const title = scene.querySelector('.intro-title');
  const canvas = scene.querySelector('.intro-sand');
  const sand = createSand(canvas);
  let frame;
  let startTime;
  let revealing = true;
  let ready;
  const titleReady = new Promise((resolve) => { ready = resolve; });

  scene.dataset.playing = '';
  sand?.resize();
  window.addEventListener('resize', resizeSand);
  motion.addEventListener('change', finish);
  button.addEventListener('focus', finishOnKeyboardFocus);
  button.addEventListener('click', finish);

  // Start with the local typeface ready so the reveal never changes letterforms.
  const { fontFamily, fontSize, fontWeight } = getComputedStyle(title);
  document.fonts.load(`${fontWeight} ${fontSize} ${fontFamily}`, title.textContent).catch(() => {}).then(() => {
    if (scene.hasAttribute('data-playing')) frame = requestAnimationFrame(render);
  });

  return titleReady;

  function resizeSand() {
    sand?.resize();
  }

  function finish() {
    cancelAnimationFrame(frame);
    delete scene.dataset.playing;
    window.removeEventListener('resize', resizeSand);
    motion.removeEventListener('change', finish);
    button.removeEventListener('focus', finishOnKeyboardFocus);
    button.removeEventListener('click', finish);
    ready();
  }

  function finishOnKeyboardFocus() {
    if (button.matches(':focus-visible')) finish();
  }

  function render(now) {
    startTime ??= now;
    const elapsed = now - startTime;
    if (elapsed >= 1800) {
      finish();
      return;
    }

    if (revealing) {
      const reveal = revealProgress(elapsed);
      title.style.setProperty('--reveal', `${(1 - reveal) * 100}%`);
      title.style.setProperty('--title-opacity', reveal);
      revealing = reveal < 1;
      if (!revealing) ready();
    }

    sand?.draw(elapsed);

    frame = requestAnimationFrame(render);
  }
}

function clamp(value) {
  return Math.max(0, Math.min(1, value));
}

function revealProgress(elapsed) {
  const progress = clamp((elapsed - 160) / 1350);
  // A soft acceleration brings the moving sand front into the lettering.
  return progress * progress * (3 - 2 * progress);
}

function createSand(canvas) {
  const context = canvas.getContext('2d');
  if (!context) return null;

  const width = 800;
  const height = 248;
  const colors = ['#d3a565', '#f2ce93', '#aa7945', '#f7ddac'];
  const random = Math.random;
  const puff = document.createElement('canvas');
  puff.width = puff.height = 64;
  const brush = puff.getContext('2d');
  const gradient = brush.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, 'rgba(214, 161, 98, .62)');
  gradient.addColorStop(0.42, 'rgba(190, 139, 81, .26)');
  gradient.addColorStop(1, 'rgba(190, 139, 81, 0)');
  brush.fillStyle = gradient;
  brush.fillRect(0, 0, 64, 64);

  const grains = Array.from({ length: 1180 }, (_, index) => {
    const birth = random() ** 1.28 * 1390;
    const x = 56 + 168 * clamp(birth / 160) + 360 * revealProgress(birth);
    const wind = Math.sin(birth / 230) * 16 - Math.sin(birth / 490) * 13;
    const spread = (random() + random() + random() - 1.5) * 58;
    const cloud = index < 104;

    return {
      birth,
      life: 260 + random() * 520,
      x: x + random() * 55 - 34,
      y: height / 2 + wind + spread,
      vx: 0.07 + random() * 0.34,
      vy: (random() - 0.5) * 0.19,
      phase: random() * Math.PI * 2,
      size: cloud ? 28 + random() * 50 : 0.48 + random() ** 3 * 1.28,
      opacity: cloud ? 0.21 + random() * 0.29 : 0.32 + random() * 0.65,
      color: colors[index % colors.length],
      cloud,
    };
  });

  function resize() {
    const bounds = canvas.getBoundingClientRect();
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(bounds.width * ratio));
    canvas.height = Math.max(1, Math.round(bounds.height * ratio));
    context.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
  }

  function draw(elapsed) {
    context.clearRect(0, 0, width, height);
    const dissolve = clamp((1800 - elapsed) / 330);

    for (const grain of grains) {
      const age = elapsed - grain.birth;
      if (age <= 0 || age >= grain.life) continue;

      const life = age / grain.life;
      const x = grain.x + age * grain.vx;
      const y = grain.y + grain.vy * age + 7 * Math.sin(age / 120 + grain.phase);
      context.globalAlpha = grain.opacity * clamp(life * 7) * (1 - life) ** 1.2 * dissolve;

      if (grain.cloud) {
        const size = grain.size * (1 + life * 0.85);
        context.drawImage(puff, x - size, y - size / 2, size * 2, size);
      } else {
        context.fillStyle = grain.color;
        context.beginPath();
        context.ellipse(x, y, grain.size * (1 + grain.vx * 4), grain.size, grain.vy, 0, Math.PI * 2);
        context.fill();
      }
    }

    context.globalAlpha = 1;
  }

  return { resize, draw };
}
