import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { straightenFrontEnd } from './frontend-align.js';
import './style.css';

/* ------------------------------------------------------------------ config */

const MODEL_URL = '/model-light.glb';
const MODEL_SCALE = 1.25;

const MAX_KMH = 180;
const GAS_ACCEL = 26; // km/h gained per second while Gas is held
const COAST_DRAG = 8; // km/h lost per second while coasting
const BRAKE_DECEL = 72; // km/h lost per second while braking
const STEER_RATE = 4.6; // lateral road units per second at full grip
const ROAD_HALF_WIDTH = 5;
const LANE_LIMIT = ROAD_HALF_WIDTH - 1.15;
const ROAD_LENGTH = 640;
const DASH_SPACING = 14;
const DASH_LENGTH = 5.4;

/* --------------------------------------------------------------------- dom */

const app = document.getElementById('app');
const canvas = document.getElementById('game');
const speedEl = document.getElementById('speed-value');
const gearEl = document.getElementById('gear-value');
const loadingEl = document.getElementById('loading');
const loadingTitle = document.getElementById('loading-title');
const loadingBar = document.getElementById('loading-bar');

/* ----------------------------------------------------------------- helpers */

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/** Small deterministic PRNG so the skyline looks the same on every load. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------------------------------------- webgl setup */

let renderer;
try {
  renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
  });
} catch (error) {
  loadingTitle.textContent = 'WebGL unavailable';
  loadingBar.style.width = '100%';
  throw error;
}

renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0xbfd5e8, 170, 900);

const camera = new THREE.PerspectiveCamera(58, 1, 0.1, 2200);
camera.position.set(0, 2.1, 5.6);

/* --------------------------------------------------------------------- sky */

function skyDome() {
  const surface = document.createElement('canvas');
  surface.width = 4;
  surface.height = 512;
  const ctx = surface.getContext('2d');
  const gradient = ctx.createLinearGradient(0, 0, 0, 512);
  gradient.addColorStop(0.0, '#081226');
  gradient.addColorStop(0.3, '#1e4573');
  gradient.addColorStop(0.52, '#5b93bf');
  gradient.addColorStop(0.68, '#b9d3e4');
  gradient.addColorStop(0.8, '#ffd9a8');
  gradient.addColorStop(0.92, '#f2a97a');
  gradient.addColorStop(1.0, '#d98a63');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 4, 512);

  const texture = new THREE.CanvasTexture(surface);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;

  const material = new THREE.MeshBasicMaterial({
    map: texture,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
  material.toneMapped = false;

  const dome = new THREE.Mesh(new THREE.SphereGeometry(1000, 24, 16), material);
  dome.frustumCulled = false;
  return dome;
}

scene.add(skyDome());

/* --------------------------------------------------------------- mountains */

/** Flat silhouette ridge built from a triangle strip; fog fades it into the haze. */
function ridge({ z, width, height, base, color, seed, segments = 44 }) {
  const random = mulberry32(seed);
  const positions = [];
  const floor = -8;
  let prevX = -width / 2;
  let prevY = base + height * (0.3 + random() * 0.3);

  for (let i = 1; i <= segments; i += 1) {
    const t = i / segments;
    const x = -width / 2 + width * t;
    const wave =
      Math.sin(t * Math.PI * 3.2 + seed) * 0.5 +
      Math.sin(t * Math.PI * 8.3 + seed * 1.7) * 0.28 +
      (random() - 0.5) * 0.34;
    const y = base + height * (0.28 + 0.72 * Math.abs(wave));

    positions.push(prevX, floor, 0, x, floor, 0, prevX, prevY, 0);
    positions.push(x, floor, 0, x, y, 0, prevX, prevY, 0);

    prevX = x;
    prevY = y;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));

  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color }));
  mesh.position.z = z;
  mesh.frustumCulled = false;
  return mesh;
}

scene.add(ridge({ z: -640, width: 1500, height: 150, base: 10, color: 0x6b88a6, seed: 11 }));
scene.add(ridge({ z: -440, width: 1100, height: 104, base: 6, color: 0x435d79, seed: 23 }));
scene.add(ridge({ z: -300, width: 820, height: 60, base: 3, color: 0x2b3d52, seed: 37 }));

/* -------------------------------------------------------------------- road */

const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(1600, 1600),
  new THREE.MeshStandardMaterial({ color: 0x223328, roughness: 1, metalness: 0 })
);
ground.rotation.x = -Math.PI / 2;
ground.position.set(0, -0.08, -400);
scene.add(ground);

function asphaltTexture() {
  const surface = document.createElement('canvas');
  surface.width = 256;
  surface.height = 256;
  const ctx = surface.getContext('2d');
  ctx.fillStyle = '#2c3138';
  ctx.fillRect(0, 0, 256, 256);

  const random = mulberry32(5);
  for (let i = 0; i < 5200; i += 1) {
    const value = 26 + Math.floor(random() * 40);
    ctx.fillStyle = `rgba(${value},${value + 2},${value + 6},${0.18 + random() * 0.4})`;
    ctx.fillRect(random() * 256, random() * 256, 1.7, 1.7);
  }

  const texture = new THREE.CanvasTexture(surface);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(3, 40);
  texture.anisotropy = Math.min(renderer.capabilities.getMaxAnisotropy(), 4);
  return texture;
}

const road = new THREE.Mesh(
  new THREE.PlaneGeometry(ROAD_HALF_WIDTH * 2, ROAD_LENGTH),
  new THREE.MeshStandardMaterial({ map: asphaltTexture(), roughness: 0.95, metalness: 0.02 })
);
road.rotation.x = -Math.PI / 2;
road.position.set(0, 0, -ROAD_LENGTH / 2 + 60);
scene.add(road);

const paint = new THREE.MeshStandardMaterial({ color: 0xe9eef4, roughness: 0.72, metalness: 0 });

/* solid edge lines */
for (const side of [-1, 1]) {
  const edge = new THREE.Mesh(new THREE.PlaneGeometry(0.22, ROAD_LENGTH), paint);
  edge.rotation.x = -Math.PI / 2;
  edge.position.set(side * (ROAD_HALF_WIDTH - 0.45), 0.012, -ROAD_LENGTH / 2 + 60);
  scene.add(edge);
}

/* dashed centre line: one instanced mesh, scrolled by shifting its group */
const dashCount = Math.ceil(ROAD_LENGTH / DASH_SPACING) + 2;
const dashGeometry = new THREE.PlaneGeometry(0.26, DASH_LENGTH);
dashGeometry.rotateX(-Math.PI / 2);

const dashes = new THREE.InstancedMesh(dashGeometry, paint.clone(), dashCount);
const matrix = new THREE.Matrix4();
for (let i = 0; i < dashCount; i += 1) {
  matrix.makeTranslation(0, 0.014, 60 - i * DASH_SPACING);
  dashes.setMatrixAt(i, matrix);
}
dashes.instanceMatrix.needsUpdate = true;
dashes.frustumCulled = false;

const dashGroup = new THREE.Group();
dashGroup.add(dashes);
scene.add(dashGroup);

/* ------------------------------------------------------------------ lights */

scene.add(new THREE.HemisphereLight(0xbcd8f5, 0x2b3a33, 1.35));

const sun = new THREE.DirectionalLight(0xffe0b8, 2.1);
sun.position.set(-24, 20, -46);
scene.add(sun);

const rim = new THREE.DirectionalLight(0x9dc6ff, 0.85);
rim.position.set(26, 12, 30);
scene.add(rim);

/* -------------------------------------------------------------------- bike */

const bike = new THREE.Group();
const bikeTilt = new THREE.Group();
bike.add(bikeTilt);
scene.add(bike);

function blobTexture() {
  const surface = document.createElement('canvas');
  surface.width = 128;
  surface.height = 128;
  const ctx = surface.getContext('2d');
  const gradient = ctx.createRadialGradient(64, 64, 4, 64, 64, 64);
  gradient.addColorStop(0, 'rgba(0,0,0,0.6)');
  gradient.addColorStop(0.55, 'rgba(0,0,0,0.28)');
  gradient.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  const texture = new THREE.CanvasTexture(surface);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const blobMaterial = new THREE.MeshBasicMaterial({
  map: blobTexture(),
  transparent: true,
  depthWrite: false,
  opacity: 0.8,
});
blobMaterial.toneMapped = false;

const blob = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 3.8), blobMaterial);
blob.rotation.x = -Math.PI / 2;
blob.position.y = 0.02;
bike.add(blob);

/*
 * The asset is modelled with the steering assembly posed mid-turn, which makes the
 * fork and steering neck read as tilted. Rotate that assembly back onto the frame
 * (a rigid rotation about the steering axis) before the bike is measured and placed.
 */
function alignFrontAssembly(root) {
  root.traverse((object) => {
    if (!object.isMesh || !object.geometry) return;
    const geometry = object.geometry;
    const position = geometry.getAttribute('position');
    if (!position) return;

    const normal = geometry.getAttribute('normal');
    const index = geometry.getIndex();
    const report = straightenFrontEnd(
      position.array,
      normal ? normal.array : null,
      index ? index.array : null
    );
    if (!report.applied) return;

    position.needsUpdate = true;
    if (normal) normal.needsUpdate = true;
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();

    const degrees = (radians) => ((radians * 180) / Math.PI).toFixed(1);
    console.info(
      `[bike] front assembly straightened ${degrees(report.turnedDeg)} deg about a ` +
        `${degrees(report.rakeDeg)} deg steering axis: front wheel was ` +
        `${degrees(report.deviationBefore)} deg off the rear wheel, now ` +
        `${degrees(report.deviationAfter)} deg (${report.movedVertices} vertices moved)`
    );
  });
}

const loader = new GLTFLoader();
loader.load(
  MODEL_URL,
  (gltf) => {
    const model = gltf.scene;
    alignFrontAssembly(model);
    model.scale.setScalar(MODEL_SCALE);
    model.updateWorldMatrix(true, true);

    const box = new THREE.Box3().setFromObject(model);
    model.position.y -= box.min.y; // wheels on the tarmac

    model.traverse((object) => {
      if (!object.isMesh) return;
      object.frustumCulled = false;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) {
        if (material && 'envMapIntensity' in material) material.envMapIntensity = 0.7;
      }
    });

    bikeTilt.add(model);
    loadingBar.style.width = '100%';
    loadingEl.classList.add('is-hidden');
  },
  (event) => {
    if (!event.total) {
      loadingBar.style.width = '55%';
      return;
    }
    const ratio = clamp(event.loaded / event.total, 0, 1);
    loadingBar.style.width = `${Math.max(ratio * 100, 6).toFixed(1)}%`;
  },
  (error) => {
    console.error(error);
    loadingTitle.textContent = 'Could not load the bike';
    loadingBar.style.width = '100%';
  }
);

/* ------------------------------------------------------------------- input */

const input = { gas: false, brake: false, left: false, right: false };

const pads = {
  gas: document.getElementById('btn-gas'),
  brake: document.getElementById('btn-brake'),
  left: document.getElementById('btn-left'),
  right: document.getElementById('btn-right'),
};

function bindHold(element, action) {
  const press = (event) => {
    event.preventDefault();
    input[action] = true;
    element.classList.add('is-down');
    if (event.pointerId !== undefined && element.setPointerCapture) {
      try {
        element.setPointerCapture(event.pointerId);
      } catch {
        /* pointer capture is best-effort */
      }
    }
  };
  const release = () => {
    input[action] = false;
    element.classList.remove('is-down');
  };

  element.addEventListener('pointerdown', press);
  element.addEventListener('pointerup', release);
  element.addEventListener('pointercancel', release);
  element.addEventListener('pointerleave', release);
  element.addEventListener('contextmenu', (event) => event.preventDefault());
}

for (const action of Object.keys(pads)) bindHold(pads[action], action);

const KEY_ACTIONS = {
  ArrowUp: 'gas',
  ArrowDown: 'brake',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};

window.addEventListener('keydown', (event) => {
  const action = KEY_ACTIONS[event.key];
  if (!action) return;
  event.preventDefault();
  input[action] = true;
  pads[action].classList.add('is-down');
});

window.addEventListener('keyup', (event) => {
  const action = KEY_ACTIONS[event.key];
  if (!action) return;
  event.preventDefault();
  input[action] = false;
  pads[action].classList.remove('is-down');
});

function releaseAll() {
  for (const action of Object.keys(input)) {
    input[action] = false;
    pads[action].classList.remove('is-down');
  }
}

window.addEventListener('blur', releaseAll);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) releaseAll();
});

/* -------------------------------------------------------------- simulation */

let kmh = 0;
let travel = 0;
let bikeX = 0;
let steerVisual = 0;
let fov = 58;
let speedShown = -1;
let gearShown = '';

function gearFor(speed) {
  if (speed < 1) return 'N';
  if (speed < 22) return '1';
  if (speed < 48) return '2';
  if (speed < 80) return '3';
  if (speed < 120) return '4';
  return '5';
}

function update(dt) {
  /* speed only builds while Gas is held */
  if (input.brake) kmh = Math.max(0, kmh - BRAKE_DECEL * dt);
  else if (input.gas) kmh = Math.min(MAX_KMH, kmh + GAS_ACCEL * (1 - (kmh / MAX_KMH) * 0.6) * dt);
  else kmh = Math.max(0, kmh - COAST_DRAG * dt);

  travel += (kmh / 3.6) * dt;

  const steer = (input.left ? 1 : 0) - (input.right ? 1 : 0);
  steerVisual += (steer - steerVisual) * Math.min(1, dt * 9);
  const grip = clamp(kmh / 22, 0, 1);

  bikeX = clamp(bikeX - steer * STEER_RATE * grip * dt, -LANE_LIMIT, LANE_LIMIT);
  bike.position.x = bikeX;
  bikeTilt.rotation.z = steerVisual * 0.26 * grip;
  bikeTilt.rotation.y = steerVisual * 0.12 * grip;
  bikeTilt.position.y = Math.sin(travel * 1.6) * 0.015 * grip;

  /* lane markings travel toward the camera and wrap seamlessly */
  dashGroup.position.z = travel % DASH_SPACING;

  const fast = clamp(kmh / MAX_KMH, 0, 1);
  const ease = 1 - Math.pow(0.0001, dt);
  camera.position.x += (bikeX * 0.72 - camera.position.x) * ease;
  camera.position.y += (2.05 + fast * 0.22 - camera.position.y) * ease;
  camera.position.z += (5.4 + fast * 1.1 - camera.position.z) * ease;
  camera.lookAt(bikeX * 0.5, 1.0, -8 - fast * 6);

  const nextFov = 58 + fast * 7;
  if (Math.abs(nextFov - fov) > 0.15) {
    fov = nextFov;
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }

  const shown = Math.round(kmh);
  if (shown !== speedShown) {
    speedShown = shown;
    speedEl.textContent = String(shown);
  }

  const gear = gearFor(kmh);
  if (gear !== gearShown) {
    gearShown = gear;
    gearEl.textContent = gear;
  }
}

/* ------------------------------------------------------------------- size */

function resize() {
  const width = app.clientWidth || window.innerWidth;
  const height = app.clientHeight || window.innerHeight;
  renderer.setSize(width, height, false);
  camera.aspect = width / Math.max(height, 1);
  camera.updateProjectionMatrix();
}

resize();
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', resize);

/* ------------------------------------------------------------------ frame */

let last = performance.now();
let sampledSeconds = 0;
let sampledFrames = 0;
let adapted = false;

renderer.setAnimationLoop(() => {
  const now = performance.now();
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;

  update(dt);
  renderer.render(scene, camera);

  /* one-shot quality trim if the device cannot hold the frame budget */
  if (!adapted) {
    sampledSeconds += dt;
    sampledFrames += 1;
    if (sampledSeconds > 2.5) {
      adapted = true;
      if (sampledFrames / sampledSeconds < 45 && renderer.getPixelRatio() > 1) {
        renderer.setPixelRatio(1);
        resize();
      }
    }
  }
});
