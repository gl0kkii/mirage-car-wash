import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { Reflector } from 'three/addons/objects/Reflector.js';

export async function createBay({ scene, renderer, quality }) {
  const asset = new URL('./assets/bay-interior.glb', import.meta.url);
  const { scene: bay } = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(asset.href);
  const gate = bay.getObjectByName('BayGate');
  const closedGateY = gate.position.y - 0.016;
  gate.position.y = closedGateY;
  bay.name = 'Wash bay';
  bay.traverse((object) => {
    if (!object.isMesh) return;
    object.receiveShadow = true;
    finishMaterial(object.material);
  });
  for (const part of gate.children) part.castShadow = true;
  scene.add(bay);
  buildApproach(bay);
  lightBay(scene, quality);
  buildLightProbe(scene, renderer);
  if (quality !== 'low') addWetReflection(bay, quality);

  return {
    setGate(progress) {
      gate.position.y = closedGateY + 3.28 * progress;
      gate.visible = progress < 1;
    },
  };
}

function finishMaterial(material) {
  const name = material.name;
  if (name.includes('opal diffuser')) {
    material.color.setHex(0xb9c8d1);
    material.emissive.setHex(0xc9e3f4);
    material.emissiveIntensity = 2.4;
  } else if (name.includes('Porcelain')) {
    material.color.setHex(0x41494e);
    material.metalness = 0.06;
    material.roughness = 0.34;
    material.onBeforeCompile = (shader) => {
      shader.vertexShader = `varying vec3 vBayPosition;\n${shader.vertexShader}`.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvBayPosition = (modelMatrix * vec4(position, 1.0)).xyz;',
      );
      shader.fragmentShader = `varying vec3 vBayPosition;\n${shader.fragmentShader}`.replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        vec2 floorPosition = vBayPosition.xz;
        float quartz = fract(sin(dot(floor(floorPosition * 95.0), vec2(12.9898, 78.233))) * 43758.5453);
        float moisture = 0.5 + 0.5 * sin(floorPosition.x * 4.7 + sin(floorPosition.y * 3.8));
        diffuseColor.rgb *= mix(0.9, 1.1, quartz);
        roughnessFactor *= mix(1.13, 0.76, moisture);`,
      );
    };
  } else if (name.includes('Wall liners')) {
    material.color.setHex(0x475159);
    material.roughness = 0.53;
    material.metalness = 0.39;
  } else if (name.includes('ceiling liners')) {
    material.color.setHex(0x394147);
    material.roughness = 0.61;
    material.metalness = 0.28;
  } else if (name.includes('Shutter')) {
    material.color.setHex(0x51585b);
    material.roughness = 0.44;
    material.metalness = 0.46;
  } else if (name.includes('radiator') || name.includes('Radiator') || name.includes('powdercoat')) {
    material.color.multiplyScalar(0.46);
  } else if (!name.includes('status') && !name.includes('LCD')) {
    material.color.multiplyScalar(0.57);
  }
}

function buildApproach(bay) {
  const graphite = new THREE.MeshStandardMaterial({ color: 0x242b2f, roughness: 0.58, metalness: 0.36 });
  const darkSteel = new THREE.MeshStandardMaterial({ color: 0x12191e, roughness: 0.52, metalness: 0.45 });
  const asphalt = new THREE.MeshStandardMaterial({ color: 0x252b30, roughness: 0.81 });
  for (const side of [-1, 1]) {
    box(bay, graphite, [0.96, 3.46, 0.35], [side * 2.32, 1.73, -5.39]);
    box(bay, darkSteel, [0.16, 3.22, 0.33], [side * 1.91, 1.61, -5.23]);
    box(bay, darkSteel, [0.35, 3.42, 9.2], [side * 3.1, 1.71, -9.93]);
  }
  box(bay, graphite, [5.53, 0.36, 0.62], [0, 3.32, -5.28]);
  box(bay, asphalt, [6.15, 0.18, 9.28], [0, -0.095, -9.84]);
  box(bay, darkSteel, [6.35, 3.45, 0.23], [0, 1.72, -14.65]);
  box(bay, darkSteel, [6.35, 0.18, 9.2], [0, 3.48, -9.93]);
}

function lightBay(scene, quality) {
  scene.add(new THREE.HemisphereLight(0xbacfe0, 0x3e3028, 0.51));

  // Soft architectural pools reinforce the strips from the original bay model.
  for (const z of [-3.65, 1.56, 6.05]) {
    for (const side of [-1, 1]) {
      const strip = new THREE.PointLight(0xc6deec, 16, 6.2);
      strip.position.set(side * 2.39, 2.92, z);
      scene.add(strip);
    }
  }
  const exterior = new THREE.PointLight(0x8db0d4, 10, 7.5);
  exterior.position.set(0, 3.1, -8.9);
  scene.add(exterior);

  const key = new THREE.SpotLight(0xfde5c8, 115, 15, Math.PI / 3.5, 0.74);
  key.position.set(0.3, 3.22, 5.85);
  key.target.position.set(0, 0.66, -1.6);
  key.castShadow = quality !== 'low';
  key.shadow.mapSize.setScalar(quality === 'high' ? 1024 : 512);
  key.shadow.camera.near = 0.4;
  key.shadow.camera.far = 13;
  key.shadow.bias = -0.00015;
  key.shadow.normalBias = 0.025;
  key.shadow.radius = 3.25;
  scene.add(key, key.target);
}

function buildLightProbe(scene, renderer) {
  const probe = new THREE.Scene();
  probe.background = new THREE.Color(0x27323b);
  const strip = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 3.1, 3.7) });
  const fill = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.9, 0.77, 0.63) });
  for (const side of [-1, 1]) {
    box(probe, strip, [0.15, 0.1, 8.5], [side * 1.98, 1.9, 0]);
  }
  box(probe, fill, [4.1, 1.24, 0.1], [0, 1.35, 5.05]);
  const generator = new THREE.PMREMGenerator(renderer);
  scene.environment = generator.fromScene(probe, 0.08, 0.1, 20).texture;
  scene.environmentIntensity = 0.73;
  generator.dispose();
  probe.traverse((object) => object.geometry?.dispose());
  strip.dispose();
  fill.dispose();
}

function box(parent, material, size, position) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
  mesh.position.set(...position);
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function addWetReflection(bay, quality) {
  const size = quality === 'high' ? 640 : 320;
  const reflector = new Reflector(new THREE.PlaneGeometry(5.45, 14.06), {
    textureWidth: size,
    textureHeight: size,
    multisample: 0,
    clipBias: 0.001,
    shader: {
      uniforms: {
        color: { value: new THREE.Color() },
        tDiffuse: { value: null },
        textureMatrix: { value: new THREE.Matrix4() },
      },
      vertexShader: `
        uniform mat4 textureMatrix;
        varying vec4 vReflection;
        varying vec3 vSurface;
        void main() {
          vReflection = textureMatrix * vec4(position, 1.0);
          vSurface = (modelMatrix * vec4(position, 1.0)).xyz;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D tDiffuse;
        varying vec4 vReflection;
        varying vec3 vSurface;
        void main() {
          vec2 uv = vReflection.xy / vReflection.w;
          vec2 surface = vSurface.xz;
          float dry = 0.5 + 0.5 * sin(surface.x * 4.7 + sin(surface.y * 3.8));
          float grain = sin(surface.x * 51.0 + sin(surface.y * 71.0)) * cos(surface.y * 57.0);
          uv += vec2(grain, sin(grain * 2.0)) * 0.00055;
          vec2 radius = vec2(0.0032, 0.0019) * (0.78 + dry * 0.57);
          vec3 light = texture2D(tDiffuse, uv).rgb * 0.36;
          light += texture2D(tDiffuse, uv + vec2(radius.x, radius.y)).rgb * 0.16;
          light += texture2D(tDiffuse, uv + vec2(-radius.x, radius.y)).rgb * 0.16;
          light += texture2D(tDiffuse, uv + vec2(radius.x, -radius.y)).rgb * 0.16;
          light += texture2D(tDiffuse, uv - radius).rgb * 0.16;
          float viewAngle = abs(normalize(cameraPosition - vSurface).y);
          float fresnel = pow(1.0 - viewAngle, 2.0);
          float edge = smoothstep(0.0, 0.016, min(min(uv.x, uv.y), min(1.0 - uv.x, 1.0 - uv.y)));
          gl_FragColor = vec4(light, edge * (0.10 + 0.47 * fresnel) * (1.0 - 0.31 * dry));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    },
  });
  reflector.rotation.x = -Math.PI / 2;
  reflector.position.set(0, 0.006, 1.82);
  reflector.material.transparent = true;
  reflector.material.depthWrite = false;
  reflector.renderOrder = 1;
  if (quality === 'medium') {
    const renderReflection = reflector.onBeforeRender;
    let update = false;
    reflector.onBeforeRender = function (...args) {
      update = !update;
      if (update) renderReflection.apply(this, args);
    };
  }
  bay.add(reflector);
}
