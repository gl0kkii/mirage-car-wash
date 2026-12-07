import * as THREE from 'three';
import { createBay } from './bay.js';
import { createPorsche } from './porsche.js';
import { sampleShot } from './scene-timing.js';

export function selectRenderQuality() {
  const narrow = matchMedia('(max-width: 760px), (pointer: coarse)').matches;
  const cores = navigator.hardwareConcurrency || 4;
  const memory = navigator.deviceMemory || 8;
  return memory <= 4 || (narrow && cores < 6) ? 'low' : narrow || cores < 8 ? 'medium' : 'high';
}

export async function createCinematic(canvas, { quality = selectRenderQuality(), loadModels, onStage = () => {} }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  const gl = renderer.getContext();
  const maxRenderSize = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x08090c);
  scene.fog = new THREE.FogExp2(0x0b0d13, 0.024);

  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = quality !== 'low';
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const camera = new THREE.PerspectiveCamera(42, 1, 0.12, 47);
  const homePosition = new THREE.Vector3(0, 1.42, 7.5);
  const homeTarget = new THREE.Vector3(0, 1.1, -3.4);
  camera.position.copy(homePosition);
  camera.lookAt(homeTarget);
  const frame = canvas.closest('main');
  const budget = {
    low: { moving: 1_500_000, still: 3_200_000, reflection: 640 },
    medium: { moving: 2_500_000, still: 4_200_000, reflection: 768 },
    high: { moving: 4_000_000, still: 5_200_000, reflection: 1024 },
  }[quality];
  const reflectionTargets = [];
  let resolutionScale = 1;
  let still = false;
  let movingBufferNeedsResize = false;
  let reflectionNeedsRefresh = false;
  let currentOrbit = 0;
  let lastFrameTime;
  let frameCount = 0;
  let frameSum = 0;
  let lastResize = 0;

  try {
    const models = await loadModels(quality);
    await paintLoadingFrame();
    const [bay, porsche] = await Promise.all([
      createBay({ scene, renderer, quality, model: models.bay }),
      createPorsche({ scene, renderer, quality, model: models.porsche }),
    ]);
    onStage('models');
    await paintLoadingFrame();

    scene.traverse((object) => {
      if (object.isReflector) reflectionTargets.push(object.getRenderTarget());
    });
    if (reflectionTargets.length) {
      const supportedSamples = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES);
      const samples = Array.from(supportedSamples || []).find((count) => count <= 4) || 0;
      for (const target of reflectionTargets) target.samples = samples;
    }
    const headlights = createHeadlights(scene, porsche.headlamps, quality);
    // At the head-on camera, the vehicle's right door is on the viewer's left.
    const doorPanels = {
      left: porsche.root.getObjectByName('ext_Body_doors_Door_R'),
      right: porsche.root.getObjectByName('ext_Body_doors_Door_L'),
    };
    const anchor = new THREE.Vector3();
    resize();

    function render(shot, timestamp) {
      renderOrbit(shot, 0, timestamp);
    }

    function renderOrbit(shot, orbit, timestamp) {
      if (still || movingBufferNeedsResize) {
        still = false;
        movingBufferNeedsResize = false;
        resize();
      }
      if (timestamp !== undefined) adaptResolution(timestamp);
      positionCamera(shot.z, orbit);
      draw(shot);
    }

    function renderStill(shot, orbit = 0) {
      if (!still) {
        still = true;
        resize();
      }
      if (positionCamera(shot.z, orbit)) reflectionNeedsRefresh = true;
      draw(shot);
    }

    function projectDoorAnchors() {
      camera.updateMatrixWorld();
      return { left: projectDoor(doorPanels.left), right: projectDoor(doorPanels.right) };
    }

    function projectDoor(panel) {
      if (!panel.geometry.boundingBox) panel.geometry.computeBoundingBox();
      panel.geometry.boundingBox.getCenter(anchor);
      panel.localToWorld(anchor).project(camera);
      return {
        x: THREE.MathUtils.clamp(0.5 + anchor.x * 0.5, 0, 1),
        y: THREE.MathUtils.clamp(0.5 - anchor.y * 0.5, 0, 1),
      };
    }

    function draw(shot) {
      renderer.toneMappingExposure = shot.exposure;
      bay.setGate(shot.gate);
      porsche.update(shot);
      headlights.update(shot);
      bay.updateReflection?.(camera);
      renderer.render(scene, camera);
      // The medium tier renders reflections every other frame. After resizing,
      // paint a second frame so the new target never displays its empty buffer.
      if (reflectionNeedsRefresh && quality === 'medium') renderer.render(scene, camera);
      reflectionNeedsRefresh = false;
    }

    // Warm up the lit frame with an open shutter while the entry screen is visible.
    const warmFrame = sampleShot(8.7);
    bay.setGate(warmFrame.gate);
    porsche.update(warmFrame);
    headlights.update(warmFrame);
    await renderer.compileAsync(scene, camera);
    onStage('compiled');
    await paintLoadingFrame();
    render(warmFrame);
    await paintLoadingFrame();
    render(sampleShot(0));
    await finishWarmup(gl);

    return { render, renderOrbit, renderStill, projectDoorAnchors, resize, resetFrameBudget };
  } catch (error) {
    renderer.dispose();
    throw error;
  }

  function positionCamera(carZ, orbit) {
    if (orbit === 0 && currentOrbit === 0) return false;
    currentOrbit = orbit;
    if (orbit === 0) {
      camera.position.copy(homePosition);
      camera.lookAt(homeTarget);
      return true;
    }

    const progress = Math.abs(orbit);
    const sway = progress * progress;
    const radius = homePosition.z - carZ;
    const widthFactor = THREE.MathUtils.smoothstep(camera.aspect, 0.6, 1.3);
    const frontAngle = THREE.MathUtils.lerp(0.21, 0.29, widthFactor);
    const rearFocusZ = carZ - 0.65;
    const targetZ = THREE.MathUtils.lerp(homeTarget.z, rearFocusZ, sway);
    const focusDistance = Math.hypot(
      radius * Math.sin(frontAngle * progress),
      carZ + radius * Math.cos(frontAngle * progress) - targetZ,
    );
    const rearDistance = Math.hypot(
      radius * Math.sin(frontAngle),
      carZ + radius * Math.cos(frontAngle) - rearFocusZ,
    );
    const rearX = 1.6;
    const advance = 0.72;
    const rearZ = rearFocusZ - Math.sqrt(rearDistance ** 2 - rearX ** 2) + advance;

    // Follow the aisle beside the open doors, then tuck into the gate opening.
    const enterAisle = THREE.MathUtils.smoothstep(progress, 0, 0.36);
    const approachGate = THREE.MathUtils.smoothstep(progress, 0.56, 0.82);
    const x = Math.sign(orbit) * enterAisle * THREE.MathUtils.lerp(2.4, rearX, approachGate);
    const z = THREE.MathUtils.lerp(homePosition.z, rearZ, progress);
    camera.position.set(x, homePosition.y + 0.1 * sway, z);
    const aimX = 0.27 * orbit * sway - x;
    const aimZ = targetZ + advance * sway - z;
    const aimScale = focusDistance / Math.hypot(aimX, aimZ);
    camera.lookAt(x + aimX * aimScale, homeTarget.y, z + aimZ * aimScale);
    return true;
  }

  function resize() {
    const width = Math.max(1, frame.clientWidth);
    const height = Math.max(1, frame.clientHeight);
    camera.aspect = width / height;
    const vertical = camera.aspect < 0.95
      ? 2 * THREE.MathUtils.radToDeg(Math.atan(0.35 / camera.aspect))
      : 42;
    camera.fov = Math.max(42, vertical);
    camera.updateProjectionMatrix();

    const pixelBudget = still ? budget.still : budget.moving;
    const limit = Math.min(window.devicePixelRatio || 1, maxRenderSize / Math.max(width, height),
      Math.sqrt(pixelBudget / (width * height)));
    const ratio = still ? limit : Math.max(Math.min(1, limit), limit * resolutionScale);
    if (canvas.width !== Math.floor(width * ratio) || canvas.height !== Math.floor(height * ratio)
      || renderer.getPixelRatio() !== ratio) {
      renderer.setDrawingBufferSize(width, height, ratio);
    }

    const reflectionRatio = Math.min(ratio, (still ? 1536 : budget.reflection) / Math.max(width, height));
    const reflectionWidth = Math.max(1, Math.round(width * reflectionRatio));
    const reflectionHeight = Math.max(1, Math.round(height * reflectionRatio));
    for (const target of reflectionTargets) {
      if (target.width === reflectionWidth && target.height === reflectionHeight) continue;
      target.setSize(reflectionWidth, reflectionHeight);
      reflectionNeedsRefresh = true;
    }
  }

  function resetFrameBudget() {
    resolutionScale = 1;
    movingBufferNeedsResize = true;
    lastFrameTime = undefined;
    frameCount = 0;
    frameSum = 0;
    lastResize = 0;
  }

  function adaptResolution(now) {
    const delta = now - (lastFrameTime ?? now);
    lastFrameTime = now;
    if (delta <= 0 || delta > 160) return;
    frameCount++;
    frameSum += delta;
    if (frameCount < 36) return;

    if (frameSum / frameCount > 22 && renderer.getPixelRatio() > 1 && now - lastResize > 1400) {
      resolutionScale *= 0.88;
      lastResize = now;
      resize();
    }
    frameCount = 0;
    frameSum = 0;
  }
}

function paintLoadingFrame() {
  // Let the contour paint between the download, decode and GPU upload work.
  return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

async function finishWarmup(gl) {
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!fence) throw new Error('Could not finalize the first 3D frame.');
  gl.flush();

  try {
    await new Promise((resolve, reject) => {
      function poll() {
        const status = gl.clientWaitSync(fence, 0, 0);
        if (status === gl.WAIT_FAILED) reject(new Error('The first 3D frame could not be rendered.'));
        else if (status === gl.TIMEOUT_EXPIRED) requestAnimationFrame(poll);
        else resolve();
      }
      poll();
    });
  } finally {
    gl.deleteSync(fence);
  }
}

function createHeadlights(scene, anchors, quality) {
  const length = 9.2;
  const beamProxy = new THREE.BoxGeometry(3, 1.66, length).translate(0, -0.3, length / 2);
  const flareMap = createFlareMap();
  const rig = anchors.map((anchor, index) => {
    const side = index === 0 ? -1 : 1;
    const spot = new THREE.SpotLight(0xfff0d7, 0, 14, 0.32, 0.65, 2);
    spot.castShadow = quality === 'high' && index === 0;
    if (spot.castShadow) {
      spot.shadow.mapSize.set(512, 512);
      spot.shadow.camera.near = 0.16;
      spot.shadow.camera.far = 14;
      spot.shadow.normalBias = 0.035;
      spot.shadow.bias = -0.0003;
    }

    const material = new THREE.ShaderMaterial({
      defines: { SAMPLES: { low: 12, medium: 18, high: 24 }[quality] },
      uniforms: {
        lamp: { value: new THREE.Vector3() },
        strength: { value: 0 },
        gateHeight: { value: 0 },
        side: { value: side },
      },
      vertexShader: beamVertex,
      fragmentShader: beamFragment,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    const beam = new THREE.Mesh(beamProxy, material);
    const flare = new THREE.Sprite(new THREE.SpriteMaterial({
      map: flareMap,
      color: 0xfffff1,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    }));
    flare.scale.set(0.86, 0.68, 1);
    beam.renderOrder = 8;
    flare.renderOrder = 9;
    scene.add(spot, spot.target, beam, flare);
    return { anchor, side, spot, beam, flare };
  });

  return {
    update({ lights, gate }) {
      for (const { anchor, side, spot, beam, flare } of rig) {
        anchor.getWorldPosition(spot.position);
        spot.target.position.set(spot.position.x + side * 0.43, 0.07, spot.position.z + 7.1);
        spot.intensity = 107 * lights;
        beam.position.copy(spot.position);
        beam.material.uniforms.lamp.value.copy(spot.position);
        beam.material.uniforms.strength.value = lights;
        beam.material.uniforms.gateHeight.value = 0.006 + 3.28 * gate;
        beam.visible = lights > 0.003;
        flare.position.copy(spot.position);
        flare.position.z += 0.065;
        flare.material.opacity = 0.82 * lights;
        flare.visible = beam.visible;
      }
    },
  };
}

function createFlareMap() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const context = canvas.getContext('2d');
  const glow = context.createRadialGradient(64, 64, 0, 64, 64, 64);
  glow.addColorStop(0, '#ffffffff');
  glow.addColorStop(0.14, '#ffffffe5');
  glow.addColorStop(0.32, '#ffffff56');
  glow.addColorStop(0.62, '#ffffff17');
  glow.addColorStop(1, '#ffffff00');
  context.fillStyle = glow;
  context.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(canvas);
}

const beamVertex = /* glsl */ `
  varying vec3 worldPosition;

  void main() {
    worldPosition = (modelMatrix * vec4(position, 1.0)).xyz;
    gl_Position = projectionMatrix * viewMatrix * vec4(worldPosition, 1.0);
  }
`;

const beamFragment = /* glsl */ `
  uniform vec3 lamp;
  uniform float strength;
  uniform float gateHeight;
  uniform float side;
  varying vec3 worldPosition;

  float density(vec3 point) {
    vec3 local = point - lamp;
    float z = max(local.z, 0.0);
    vec2 spread = vec2(0.075 + z * 0.14, 0.045 + z * 0.079);
    vec2 offset = local.xy - vec2(side * 0.053 * z, -0.069 * z);
    float shape = length(offset / spread);
    float falloff = exp(-2.2 * shape * shape) * (1.0 - smoothstep(0.78, 1.22, shape));
    float floorMask = smoothstep(0.01, 0.12, point.y);

    // Mask light that would have hit the still-closed part of the shutter.
    if (lamp.z < -5.4 && point.z > -5.4) {
      float gateDepth = (-5.4 - lamp.z) / max(local.z, 0.001);
      vec2 atGate = mix(lamp.xy, point.xy, gateDepth);
      floorMask *= 1.0 - smoothstep(gateHeight - 0.07, gateHeight + 0.025, atGate.y);
      floorMask *= 1.0 - smoothstep(1.76, 1.88, abs(atGate.x));
    }

    float distanceFade = (1.0 - smoothstep(5.2, 9.1, z)) / (1.0 + 0.104 * z * z);
    return floorMask * distanceFade * falloff;
  }

  void main() {
    vec3 ray = normalize(worldPosition - cameraPosition);
    vec3 direction = mix(vec3(-1.0), vec3(1.0), step(vec3(0.0), ray));
    vec3 minimum = lamp + vec3(-1.5, -1.13, 0.0);
    vec3 maximum = lamp + vec3(1.5, 0.53, 9.2);
    vec3 exitPlane = mix(minimum, maximum, step(vec3(0.0), ray));
    vec3 toExit = (exitPlane - worldPosition) / (direction * max(abs(ray), vec3(0.0001)));
    float distance = clamp(min(min(toExit.x, toExit.y), toExit.z), 0.0, 9.8);
    float stepLength = distance / float(SAMPLES);
    float accumulated = 0.0;

    for (int i = 0; i < SAMPLES; i++) {
      vec3 point = worldPosition + ray * ((float(i) + 0.5) * stepLength);
      accumulated += density(point) * stepLength;
    }

    float forwardScatter = 0.35 + 0.65 * pow(max(-ray.z, 0.0), 6.0);
    float alpha = (1.0 - exp(-0.88 * accumulated)) * 0.72 * strength * forwardScatter;
    gl_FragColor = vec4(vec3(0.92, 0.94, 1.0), alpha);
    #include <colorspace_fragment>
  }
`;
