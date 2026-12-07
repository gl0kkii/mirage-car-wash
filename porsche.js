import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

const wheelCorners = ['LF', 'RF', 'LR', 'RR'];
const shadowParts = /^(ext_Body_|A_Tyre_|ext_Wheel_paint|Main_Wing)/i;

export async function createPorsche({ scene, quality }) {
  const asset = quality === 'low'
    ? new URL('./assets/porsche-911-gt3-rs-low.glb', import.meta.url)
    : new URL('./assets/porsche-911-gt3-rs.glb', import.meta.url);
  const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(asset.href);
  const chassis = gltf.scene;
  const root = new THREE.Group();
  root.name = 'Porsche 911 GT3 RS';
  root.add(chassis, createContactShadow());

  const wheels = wheelCorners.map((corner) => chassis.getObjectByName(`WHEEL_${corner}`));
  const wheelBounds = wheels.map((wheel) => new THREE.Box3().setFromObject(wheel, true));
  const rideHeight = -Math.min(...wheelBounds.map((box) => box.min.y));
  chassis.position.y = rideHeight;

  // The tires and brake calipers stay at axle height while the sprung body moves.
  const rollingParts = wheels.flatMap((wheel, index) => {
    const corner = wheelCorners[index];
    const disc = chassis.getObjectByName(`DISC_${corner}`);
    const caliper = chassis.getObjectByName(`SUSP_${corner}`);
    const { min, max } = wheelBounds[index];
    const radius = (max.y - min.y) / 2;
    const axleOffset = -min.y - rideHeight;
    root.attach(caliper);
    caliper.position.y += axleOffset;
    return [wheel, disc].map((turningPart) => {
      root.attach(turningPart);
      turningPart.position.y += axleOffset;
      return { object: turningPart, initialRotation: turningPart.quaternion.clone(), radius };
    });
  });

  const mixer = new THREE.AnimationMixer(chassis);
  const doorClip = THREE.AnimationClip.findByName(gltf.animations, 'Doors_Open');
  const doorAction = mixer.clipAction(doorClip).play();
  doorAction.paused = true;
  const firstDoorKey = Math.min(...doorClip.tracks.map((track) => track.times[0]));
  let lastDoorProgress;

  const headlamps = [-1, 1].map((side) => {
    const source = new THREE.Object3D();
    source.position.set(side * 0.705, 0.662, 1.73);
    chassis.add(source);
    return source;
  });
  const headlightMaterials = new Set();
  for (const name of ['EXT_HL_LB', 'EXT_HL_DRL_2', 'EXT_PLATE_LIGHT']) {
    chassis.getObjectByName(name).traverse((object) => {
      if (object.isMesh) headlightMaterials.add(object.material);
    });
  }
  for (const material of headlightMaterials) material.emissive.setRGB(0.82, 0.9, 1);
  const rearRunningLight = chassis.getObjectByName('EXT_TL_DRL').material;

  root.traverse((object) => {
    if (!object.isMesh || object.material.isShaderMaterial) return;
    const isOpaque = !object.material.transparent;
    object.castShadow = isOpaque && shadowParts.test(object.name);
    object.receiveShadow = quality !== 'low';
    if (!isOpaque) object.material.forceSinglePass = true;
  });

  function update({ z = -11.2, distance = 0, suspension = 0, lights = 0, doors = 0 } = {}) {
    root.position.z = z;
    chassis.position.y = rideHeight + suspension;
    chassis.rotation.x = -suspension * 0.24;
    for (const { object, initialRotation, radius } of rollingParts) {
      object.quaternion.copy(initialRotation);
      object.rotateX(distance / radius);
    }

    const doorProgress = THREE.MathUtils.clamp(doors, 0, 1);
    if (doorProgress !== lastDoorProgress) {
      doorAction.time = THREE.MathUtils.lerp(firstDoorKey, doorClip.duration, doorProgress);
      mixer.update(0);
      lastDoorProgress = doorProgress;
    }

    for (const material of headlightMaterials) material.emissiveIntensity = 9 * lights;
    rearRunningLight.emissiveIntensity = 0.85 * lights;
  }

  update();
  scene.add(root);
  return { root, update, headlamps };
}

function createContactShadow() {
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(2.7, 5.2),
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexShader: `
        varying vec2 floorUV;
        void main() {
          floorUV = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying vec2 floorUV;
        void main() {
          vec2 p = abs(floorUV * 2.0 - 1.0);
          float chassis = exp(-7.0 * (pow(p.x, 3.0) + pow(p.y, 3.0)));
          vec2 tire = (p - vec2(0.64, 0.48)) * vec2(9.0, 13.0);
          float tires = exp(-dot(tire, tire));
          gl_FragColor = vec4(0.005, 0.006, 0.007, min(0.85, chassis * 0.53 + tires * 0.34));
        }
      `,
    }),
  );
  shadow.name = 'Porsche contact shadow';
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.012;
  shadow.renderOrder = 2;
  return shadow;
}
