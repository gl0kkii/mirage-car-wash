import { timing } from './scene-timing.js';

const audioUrls = {
  start: new URL('./assets/bay-audio-start.mp3', import.meta.url).href,
  idle: new URL('./assets/bay-audio-idle.wav', import.meta.url).href,
  roll: new URL('./assets/bay-audio-roll.mp3', import.meta.url).href,
};

const { ignition, gateStart, gateOpen: gateEnd, driveStart, driveEnd, ignitionOff: shutdown, doorsStart } = timing;
const engineEnd = shutdown + 0.49;

export function createBayAudio() {
  let context;
  let bank;
  let preparation;
  let buses;
  let idleVoice;
  let playOrigin;
  let lastSpatialUpdate = -Infinity;
  let generation = 0;
  let muted = false;
  const playing = new Set();

  function preload() {
    preparation ??= loadAudioBank().then((result) => (bank = result)).catch(() => null);
    return preparation;
  }

  function unlock() {
    const Audio = window.AudioContext ?? window.webkitAudioContext;
    if (!Audio) return Promise.resolve(false);

    try {
      context ??= new Audio();
      // Call resume directly from the trusted click, before any asynchronous loading.
      const ready = context.resume();
      return ready.then(() => {
        buses ??= createMix(context);
        setMuted(muted);
        return true;
      }).catch(() => false);
    } catch {
      return Promise.resolve(false);
    }
  }

  function setMuted(value) {
    muted = value;
    buses?.master.gain.setTargetAtTime(muted ? 0 : 0.87, context.currentTime, 0.035);
  }

  function play(elapsed = 0) {
    stop();
    const currentGeneration = generation;
    const invocation = performance.now();

    function begin(sounds) {
      if (!context || !buses || generation !== currentGeneration) return false;
      const now = context.currentTime;
      playOrigin = now - Math.max(0, elapsed) - (performance.now() - invocation) / 1000;
      lastSpatialUpdate = -Infinity;
      update({ z: -11.2, speed: 0 });

      schedule(sounds?.start, buses.engine.input, ignition, [[ignition, 1.2], [4.1, 1.2], [5.10, 0]]);
      idleVoice = schedule(sounds?.idle, buses.engine.input, 3.0, [
        [3.0, 0], [4.42, 0.94], [gateEnd, 0.69], [10.3, 0.76],
        [driveEnd, 1], [shutdown, 1], [shutdown + 0.17, 0.55], [shutdown + 0.38, 0.055], [engineEnd, 0],
      ], { loop: true, end: engineEnd });

      if (idleVoice && playOrigin + shutdown > now) {
        idleVoice.playbackRate.setValueAtTime(1, playOrigin + shutdown);
        idleVoice.playbackRate.exponentialRampToValueAtTime(0.52, playOrigin + engineEnd);
      }

      schedule(sounds?.roll, buses.engine.input, driveStart, [
        [driveStart, 0], [5.85, 0.44], [7.6, 0.65], [9.5, 0.49], [10.4, 0.30], [driveEnd, 0],
      ]);
      schedule(buses.gate.buffer, buses.gate.input, gateStart, [[gateStart, 0.63]]);
      schedule(buses.left.buffer, buses.left.input, doorsStart + 0.025, [[doorsStart + 0.025, 0.91]]);
      schedule(buses.right.buffer, buses.right.input, doorsStart + 0.126, [[doorsStart + 0.126, 0.86]]);
      return Boolean(sounds?.start && sounds?.idle && sounds?.roll);
    }

    return bank ? Promise.resolve(begin(bank)) : preload().then(begin);
  }

  function schedule(buffer, destination, onset, points, { loop = false, end = Infinity } = {}) {
    if (!buffer) return null;
    const now = context.currentTime;
    const start = playOrigin + onset;
    const offset = Math.max(0, now - start);
    if ((!loop && offset >= buffer.duration) || now >= playOrigin + end) return null;

    const source = context.createBufferSource();
    const gain = context.createGain();
    source.buffer = buffer;
    source.loop = loop;
    source.connect(gain).connect(destination);
    setEnvelope(gain.gain, points, playOrigin, now);
    playing.add(source);
    source.addEventListener('ended', () => {
      playing.delete(source);
      source.disconnect();
      gain.disconnect();
    }, { once: true });
    source.start(Math.max(now, start), offset % buffer.duration);
    if (Number.isFinite(end)) source.stop(playOrigin + end);
    return source;
  }

  function update({ z, speed, gate }) {
    if (!buses || !Number.isFinite(playOrigin)) return;
    const now = context.currentTime;
    if (now - lastSpatialUpdate < 0.026) return;
    lastSpatialUpdate = now;
    const time = now - playOrigin;
    const openness = clamp(gate ?? (time - gateStart) / (gateEnd - gateStart));
    const inRoom = clamp((z + 7.7) / 4.1);
    const revealed = Math.max(inRoom, openness * 0.49);
    buses.engine.panner.positionZ.setTargetAtTime(z - 1.55, now, 0.041);
    buses.engine.filter.frequency.setTargetAtTime(760 + 6400 * revealed, now, 0.09);
    buses.engine.roomGain.gain.setTargetAtTime(0.15 + inRoom * 0.29, now, 0.11);
    if (idleVoice && time < shutdown - 0.1) {
      const throttle = clamp(speed / 3.4);
      idleVoice.playbackRate.setTargetAtTime(1 + 0.22 * throttle, now, 0.078);
    }
  }

  function stop() {
    generation++;
    playOrigin = undefined;
    idleVoice = null;
    for (const voice of playing) voice.stop();
    playing.clear();
  }

  return { preload, unlock, play, update, setMuted, stop };
}

async function loadAudioBank() {
  const Offline = window.OfflineAudioContext ?? window.webkitOfflineAudioContext;
  if (!Offline) return null;
  const decoder = new Offline(1, 1, 44100);
  const entries = await Promise.all(Object.entries(audioUrls).map(async ([name, url]) => {
    try {
      const response = await fetch(url);
      if (!response.ok) return [name, null];
      return [name, await decoder.decodeAudioData(await response.arrayBuffer())];
    } catch {
      return [name, null];
    }
  }));
  return Object.fromEntries(entries);
}

function createMix(context) {
  const master = context.createGain();
  master.gain.value = 0;
  const limiter = context.createDynamicsCompressor();
  limiter.threshold.value = -12;
  limiter.knee.value = 10;
  limiter.ratio.value = 5;
  limiter.attack.value = 0.008;
  limiter.release.value = 0.14;
  master.connect(limiter).connect(context.destination);

  const listener = context.listener;
  listener.positionY.value = 1.42;
  listener.positionZ.value = 7.5;
  listener.forwardZ.value = -1;

  const room = context.createConvolver();
  room.buffer = makeRoomResponse(context);
  const roomReturn = context.createGain();
  roomReturn.gain.value = 0.53;
  room.connect(roomReturn).connect(master);

  function spatial(x, y, z, send) {
    const panner = context.createPanner();
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = 4.4;
    panner.maxDistance = 40;
    panner.rolloffFactor = 0.92;
    panner.positionX.value = x;
    panner.positionY.value = y;
    panner.positionZ.value = z;
    const roomGain = context.createGain();
    roomGain.gain.value = send;
    panner.connect(master);
    panner.connect(roomGain).connect(room);
    return { input: panner, panner, roomGain };
  }

  const engine = spatial(0, 0.61, -12.75, 0.15);
  const filter = context.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 760;
  filter.Q.value = 0.42;
  filter.connect(engine.input);
  engine.input = filter;
  engine.filter = filter;

  const gate = spatial(0, 2.4, -5.4, 0.30);
  const left = spatial(-1.06, 0.91, 0.79, 0.42);
  const right = spatial(1.06, 0.91, 0.86, 0.42);
  gate.buffer = makeGateFoley(context);
  left.buffer = makeDoorFoley(context, 337);
  right.buffer = makeDoorFoley(context, 631);
  return { master, engine, gate, left, right };
}

function setEnvelope(target, points, origin, now) {
  const time = now - origin;
  let previous = points[0];
  let gain = previous[1];
  for (const next of points.slice(1)) {
    if (time < next[0]) {
      gain = previous[1] + (next[1] - previous[1]) * clamp((time - previous[0]) / (next[0] - previous[0]));
      break;
    }
    previous = next;
    gain = next[1];
  }
  target.setValueAtTime(gain, now);
  for (const [at, value] of points) {
    if (at + origin > now) target.linearRampToValueAtTime(value, at + origin);
  }
}

function makeRoomResponse(context) {
  const rate = context.sampleRate;
  const duration = 1.04;
  const response = context.createBuffer(2, Math.ceil(rate * duration), rate);
  for (let channel = 0; channel < 2; channel++) {
    const output = response.getChannelData(channel);
    const noise = createNoise(channel + 891);
    let wallTone = 0;
    for (let i = 0; i < output.length; i++) {
      const time = i / rate;
      wallTone += (noise() - wallTone) * 0.27;
      output[i] = wallTone * 0.12 * clamp((time - 0.018) / 0.052) * Math.exp(-7.3 * time);
    }
    const paths = channel === 0 ? [0.010, 0.017, 0.029, 0.045, 0.062] : [0.013, 0.022, 0.034, 0.048, 0.071];
    for (const [index, time] of paths.entries()) {
      const reflection = Math.round(time * rate);
      const strength = 0.46 * 0.68 ** index;
      output[reflection] += strength;
      output[reflection + 2] += strength * 0.18;
      output[reflection + 4] -= strength * 0.12;
    }
  }
  return response;
}

function makeGateFoley(context) {
  const rate = context.sampleRate;
  const buffer = context.createBuffer(1, Math.ceil(rate * 2.62), rate);
  const output = buffer.getChannelData(0);
  const noise = createNoise(806);
  let motorNoise = 0;
  for (let i = 0; i < output.length; i++) {
    const t = i / rate;
    const middle = Math.sin(Math.PI * clamp(t / 2.6));
    const envelope = clamp(t / 0.16) * clamp((2.61 - t) / 0.33);
    motorNoise += (noise() - motorNoise) * 0.091;
    output[i] = envelope * (motorNoise * 0.058 + Math.sin(t * 314 + 5.6 * middle) * 0.017 + Math.sin(t * 643) * 0.006);
    output[i] += dampedHit(t, 0.038, 83, 30) * 0.088 + dampedHit(t, 2.43, 61, 26) * 0.08;
  }
  return buffer;
}

function makeDoorFoley(context, seed) {
  const rate = context.sampleRate;
  const buffer = context.createBuffer(1, Math.ceil(rate * 1.58), rate);
  const output = buffer.getChannelData(0);
  const noise = createNoise(seed);
  let movement = 0;
  let previousNoise = 0;
  for (let i = 0; i < output.length; i++) {
    const t = i / rate;
    const random = noise();
    const click = random - previousNoise * 0.62;
    previousNoise = random;
    movement += (random - movement) * 0.16;
    const latch = click * (transient(t, 0.008, 225) * 0.085 + transient(t, 0.057, 170) * 0.029);
    const weight = dampedHit(t, 0.011, 108 + (seed % 17), 46) * 0.12 + dampedHit(t, 0.058, 191, 61) * 0.042;
    const swing = clamp((t - 0.08) / 0.25) * clamp((1.17 - t) / 0.37);
    const hinge = swing * (movement * 0.034 + Math.sin(2 * Math.PI * (244 * t + 21 * t * t)) * 0.0044);
    const detent = dampedHit(t, 1.33, 99, 41) * 0.045 + click * transient(t, 1.337, 185) * 0.021;
    output[i] = latch + weight + hinge + detent;
  }
  return buffer;
}

function createNoise(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2147483648 - 1;
  };
}

function transient(time, onset, decay) {
  return time >= onset ? Math.exp(-(time - onset) * decay) : 0;
}

function dampedHit(time, onset, frequency, decay) {
  return Math.sin(2 * Math.PI * frequency * (time - onset)) * transient(time, onset, decay);
}

function clamp(value) {
  return Math.max(0, Math.min(1, value));
}
