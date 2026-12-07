import { createIntro } from './intro.js';
import { createBayAudio } from './bay-audio.js';
import { audioAssets, bayAsset, createLoadProgress, porscheAsset } from './scene-loading.js';
import { sampleShot, timing } from './scene-timing.js';

const intro = document.querySelector('.intro');
const entry = document.querySelector('.intro-button');
const status = document.querySelector('.transition-status');
const view = document.querySelector('.bay-view');
const canvas = document.querySelector('.bay-canvas');
const curtain = document.querySelector('.fade-curtain');
const overlay = document.querySelector('.bay-interface');
const heading = overlay.querySelector('h2');
const sound = document.querySelector('.bay-sound');
const replay = document.querySelector('.bay-replay');
const back = document.querySelector('.bay-return');
const fallbackNote = document.querySelector('.bay-fallback-note');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const audio = createBayAudio();
const introduction = createIntro(intro);

let phase = 'intro';
let visit = 0;
let animationFrame;
let preparation;
let cinematic;
let muted = false;
let soundAvailable = false;
let shot = sampleShot(0);

entry.addEventListener('click', launch);
replay.addEventListener('click', launch);
back.addEventListener('click', returnHome);
sound.addEventListener('click', () => {
  muted = !muted;
  audio.setMuted(muted);
  sound.textContent = muted ? 'Звук выключен' : 'Звук включён';
  sound.setAttribute('aria-pressed', String(!muted));
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && phase !== 'intro') returnHome();
});

window.addEventListener('resize', () => {
  cinematic?.resize();
  if (phase === 'final') cinematic?.renderStill(shot);
});

reducedMotion.addEventListener('change', ({ matches }) => {
  if (matches && phase === 'playing') showStill();
  if (phase === 'final' && cinematic) {
    replay.hidden = matches;
    sound.hidden = matches || !soundAvailable;
  }
});

void prepare();

function prepare() {
  preparation ??= introduction.titleReady.then(loadScene).then((renderer) => {
    cinematic = renderer;
    introduction.finish();
    return renderer;
  });

  return preparation;
}

async function loadScene() {
  introduction.begin();

  try {
    const { createCinematic, selectRenderQuality } = await import('./cinematic.js');
    const quality = selectRenderQuality();
    const car = porscheAsset(quality);
    const audioFiles = Object.values(audioAssets);
    const loading = createLoadProgress([bayAsset, car, ...audioFiles], introduction.update);
    loading.stage('module');

    const recordings = audio.preload(loading.read).then((bank) => {
      audioFiles.forEach(loading.settle);
      loading.stage('audio');
      return bank;
    });
    const renderer = createCinematic(canvas, {
      quality,
      onStage: loading.stage,
      async loadModels() {
        const [bay, porsche] = await Promise.all([loading.read(bayAsset), loading.read(car)]);
        return { bay, porsche };
      },
    });

    const [sceneRenderer, soundBank] = await Promise.all([renderer, recordings]);
    soundAvailable = Boolean(soundBank?.start);
    return sceneRenderer;
  } catch (error) {
    console.warn('Mirage 3D scene could not be initialized.', error);
    const poster = new Image();
    poster.src = new URL('./assets/bay-fallback.jpg', import.meta.url).href;
    await poster.decode().catch(() => {});
    return null;
  }
}

async function launch() {
  if (phase !== 'intro' && phase !== 'final') return;
  const currentVisit = ++visit;
  phase = 'preparing';
  const resumeAudio = reducedMotion.matches ? Promise.resolve(false) : audio.unlock();
  const waiting = window.setTimeout(() => {
    if (visit !== currentVisit || phase !== 'preparing') return;
    status.textContent = 'Подготавливаем моечный бокс…';
    status.hidden = false;
    entry.setAttribute('aria-busy', 'true');
  }, 240);
  const renderer = await prepare();
  clearTimeout(waiting);
  if (visit !== currentVisit) return;
  clearStatus();
  sound.hidden = !soundAvailable;
  intro.inert = true;
  overlay.inert = true;
  delete overlay.dataset.visible;

  if (!renderer) {
    canvas.hidden = true;
    view.dataset.static = '';
    replay.hidden = true;
    sound.hidden = true;
    fallbackNote.hidden = false;
    showView();
    showFinal();
    return;
  }

  if (reducedMotion.matches) {
    showStill();
    return;
  }

  phase = 'playing';
  replay.hidden = false;
  renderer.resetFrameBudget();
  const started = performance.now();
  let revealed = false;

  void resumeAudio.then((unlocked) => {
    if (visit !== currentVisit || phase !== 'playing') return;
    if (!unlocked) {
      sound.hidden = true;
      return;
    }
    void audio.play((performance.now() - started) / 1000);
  });

  animationFrame = requestAnimationFrame(tick);

  function tick(now) {
    const elapsed = Math.max(0, (now - started) / 1000);
    shot = sampleShot(elapsed);
    curtain.style.opacity = String(shot.darkness);
    audio.update(shot);

    if (!revealed && elapsed >= timing.blackout) {
      showView();
      renderer.render(shot);
      revealed = true;
    }
    if (revealed && elapsed >= timing.reveal) renderer.render(shot, now);

    if (elapsed < timing.interface) {
      animationFrame = requestAnimationFrame(tick);
      return;
    }

    showFinal();
  }
}

function showView() {
  intro.hidden = true;
  view.hidden = false;
  view.focus();
}

function showStill() {
  cancelAnimationFrame(animationFrame);
  audio.stop();
  showView();
  shot = sampleShot(timing.interface);
  replay.hidden = true;
  sound.hidden = true;
  showFinal();
}

function showFinal() {
  cinematic?.renderStill(shot);
  phase = 'final';
  curtain.style.opacity = '0';
  overlay.inert = false;
  overlay.dataset.visible = '';
  heading.focus();
}

function clearStatus() {
  status.hidden = true;
  status.textContent = '';
  entry.removeAttribute('aria-busy');
}

function returnHome() {
  visit++;
  cancelAnimationFrame(animationFrame);
  audio.stop();
  clearStatus();
  phase = 'intro';
  curtain.style.opacity = '0';
  view.hidden = true;
  overlay.inert = true;
  delete overlay.dataset.visible;
  intro.hidden = false;
  intro.inert = false;
  entry.focus();
}
