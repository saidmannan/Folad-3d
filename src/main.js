import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import './style.css';

/* ------------------------------------------------------------------ config */

const MODEL_URL = '/model-light.glb';
const MODEL_FILE = 'model-light.glb';

/** Lighting / backdrop presets, cycled with the sun button. */
const THEMES = [
  {
    id: 'midnight',
    name: 'Midnight',
    top: '#121b26',
    bottom: '#05070a',
    grid: '#2f4054',
    gridOpacity: 0.42,
    shadow: 0.46,
    exposure: 1.05,
    env: 0.85,
    key: 2.4,
    fill: 0.45,
    light: false,
  },
  {
    id: 'steel',
    name: 'Steel',
    top: '#3a4757',
    bottom: '#151b23',
    grid: '#66798d',
    gridOpacity: 0.38,
    shadow: 0.4,
    exposure: 1.0,
    env: 0.95,
    key: 2.7,
    fill: 0.7,
    light: false,
  },
  {
    id: 'studio',
    name: 'Studio',
    top: '#f4f7fa',
    bottom: '#d3dbe4',
    grid: '#9fadbb',
    gridOpacity: 0.5,
    shadow: 0.26,
    exposure: 0.95,
    env: 1.05,
    key: 3.0,
    fill: 0.9,
    light: true,
  },
];

/* -------------------------------------------------------------------- dom */

const app = document.getElementById('app');
const canvas = document.getElementById('scene');
const overlay = document.getElementById('overlay');
const overlayTitle = document.getElementById('overlay-title');
const overlaySub = document.getElementById('overlay-sub');
const barFill = document.getElementById('bar-fill');
const spinner = document.getElementById('spinner');
const retryBtn = document.getElementById('btn-retry');
const themeLabel = document.getElementById('theme-label');

const ui = {
  reset: document.getElementById('btn-reset'),
  rotate: document.getElementById('btn-rotate'),
  wire: document.getElementById('btn-wire'),
  grid: document.getElementById('btn-grid'),
  theme: document.getElementById('btn-theme'),
  shot: document.getElementById('btn-shot'),
  full: document.getElementById('btn-full'),
  meshes: document.getElementById('stat-meshes'),
  tris: document.getElementById('stat-tris'),
  verts: document.getElementById('stat-verts'),
  materials: document.getElementById('stat-materials'),
  textures: document.getElementById('stat-textures'),
  dims: document.getElementById('stat-dims'),
  anim: document.getElementById('stat-anim'),
};

/* ---------------------------------------------------------------- helpers */

const fmt = new Intl.NumberFormat('en-US');

let toastTimer = 0;
function toast(message) {
  themeLabel.textContent = message;
  themeLabel.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => themeLabel.classList.remove('is-visible'), 1700);
}

function showError(title, detail) {
  overlay.classList.remove('is-hidden');
  overlay.classList.add('is-error');
  spinner.classList.add('is-still');
  overlayTitle.textContent = title;
  overlaySub.textContent = detail;
  retryBtn.hidden = false;
}

function hideOverlay() {
  overlay.classList.add('is-hidden');
}

/* ------------------------------------------------------------- webgl setup */

let renderer;
try {
  renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: 'high-performance',
  });
} catch (error) {
  showError('WebGL unavailable', 'This browser could not start a WebGL context.');
  retryBtn.hidden = true;
  throw error;
}

renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
/* The model and lights never move, so the shadow map is baked on demand instead of every frame. */
renderer.shadowMap.autoUpdate = false;
renderer.shadowMap.needsUpdate = true;
renderer.toneMapping = THREE.ACESFilmicToneMapping;

/* Software rasterisers (SwiftShader, llvmpipe, headless CI) render at a few frames per
   second, so drop the expensive passes there instead of showing a frozen tab. */
const gl = renderer.getContext();
const gpuInfo = gl.getExtension('WEBGL_debug_renderer_info');
const gpuName = gpuInfo ? String(gl.getParameter(gpuInfo.UNMASKED_RENDERER_WEBGL)) : '';
const lowPower = /swiftshader|llvmpipe|software|basic render/i.test(gpuName);
if (lowPower) {
  renderer.setPixelRatio(1);
  renderer.shadowMap.enabled = false;
}

const scene = new THREE.Scene();

const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 500);
camera.position.set(2.4, 1.7, 3.2);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.075;
controls.rotateSpeed = 0.85;
controls.zoomSpeed = 0.9;
controls.panSpeed = 0.8;
controls.autoRotate = !lowPower;
controls.autoRotateSpeed = 1.1;
controls.maxPolarAngle = Math.PI * 0.545;

/* only redraw when something actually changed (damping, auto-rotate, resize, UI) */
let dirty = true;
controls.addEventListener('change', () => {
  dirty = true;
});

/* studio environment for physically based reflections */
const pmrem = new THREE.PMREMGenerator(renderer);
pmrem.compileEquirectangularShader();
const envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
scene.environment = envRT.texture;

/* lights */
const keyLight = new THREE.DirectionalLight(0xffffff, 2.4);
keyLight.position.set(4, 7, 5);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(1024, 1024);
keyLight.shadow.bias = -0.0005;
keyLight.shadow.normalBias = 0.02;
scene.add(keyLight);
scene.add(keyLight.target);

const fillLight = new THREE.DirectionalLight(0xcfe2f5, 0.45);
fillLight.position.set(-5, 2.5, -4);
scene.add(fillLight);

const hemiLight = new THREE.HemisphereLight(0xdfefff, 0x0a0f16, 0.35);
scene.add(hemiLight);

/* ground shadow catcher + grid, sized once the model is known */
const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(1, 1),
  new THREE.ShadowMaterial({ color: 0x000000, opacity: 0.46, transparent: true })
);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

const grid = new THREE.GridHelper(10, 20, 0x2f4054, 0x2f4054);
grid.material.transparent = true;
grid.material.opacity = 0.42;
grid.material.depthWrite = false;
scene.add(grid);

/* ----------------------------------------------------------------- themes */

let themeIndex = 0;
let backgroundTexture = null;

function gradientTexture(top, bottom) {
  const c = document.createElement('canvas');
  c.width = 8;
  c.height = 256;
  const ctx = c.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, top);
  grad.addColorStop(1, bottom);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 8, 256);
  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  return texture;
}

function applyTheme(index) {
  const theme = THEMES[index % THEMES.length];
  themeIndex = index % THEMES.length;

  const previous = backgroundTexture;
  backgroundTexture = gradientTexture(theme.top, theme.bottom);
  scene.background = backgroundTexture;
  if (previous) previous.dispose();

  renderer.toneMappingExposure = theme.exposure;
  scene.environmentIntensity = theme.env;
  keyLight.intensity = theme.key;
  fillLight.intensity = theme.fill;

  grid.material.color.set(theme.grid);
  grid.material.opacity = theme.gridOpacity;
  ground.material.opacity = theme.shadow;

  document.body.classList.toggle('theme-light', theme.light);
  ui.theme.setAttribute('aria-label', `Lighting theme: ${theme.name}. Activate to cycle.`);
  dirty = true;
  return theme;
}

/* ------------------------------------------------------------------ model */

const loader = new GLTFLoader();
let modelRoot = null;
let mixer = null;
const modelMaterials = new Set();

function collectStats(root) {
  const stats = { meshes: 0, tris: 0, verts: 0, materials: new Set(), textures: new Set() };
  const textureKeys = [
    'map',
    'normalMap',
    'roughnessMap',
    'metalnessMap',
    'aoMap',
    'emissiveMap',
    'alphaMap',
    'bumpMap',
    'displacementMap',
    'specularMap',
  ];

  root.traverse((object) => {
    if (!object.isMesh) return;
    stats.meshes += 1;
    const geometry = object.geometry;
    const position = geometry?.attributes?.position;
    if (position) {
      stats.verts += position.count;
      stats.tris += (geometry.index ? geometry.index.count : position.count) / 3;
    }
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!material) continue;
      stats.materials.add(material.uuid);
      modelMaterials.add(material);
      for (const key of textureKeys) {
        const texture = material[key];
        if (texture && texture.uuid) stats.textures.add(texture.uuid);
      }
    }
  });

  return stats;
}

function fitToModel() {
  if (!modelRoot) return;

  modelRoot.updateWorldMatrix(true, true);
  const box = new THREE.Box3().setFromObject(modelRoot);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z) || 1;

  const fov = (camera.fov * Math.PI) / 180;
  const distance = (maxDim / (2 * Math.tan(fov / 2))) / Math.min(1, camera.aspect) * 1.28;

  const direction = new THREE.Vector3(0.92, 0.5, 1.1).normalize();
  camera.position.copy(center).addScaledVector(direction, distance);
  camera.near = Math.max(distance / 800, 0.001);
  camera.far = distance * 40;
  camera.updateProjectionMatrix();

  controls.target.copy(center);
  controls.minDistance = distance * 0.18;
  controls.maxDistance = distance * 6;
  controls.update();
  renderer.shadowMap.needsUpdate = true;
  dirty = true;

  /* ground plane and grid hug the model footprint */
  const floorY = box.min.y - maxDim * 0.0015;
  const span = maxDim * 5;
  ground.scale.set(span, span, 1);
  ground.position.set(center.x, floorY, center.z);

  grid.position.set(center.x, floorY + maxDim * 0.0008, center.z);
  grid.scale.setScalar(Math.max(span / 10, 0.001));

  /* shadow frustum around the model */
  const radius = maxDim * 0.9;
  const shadowCamera = keyLight.shadow.camera;
  shadowCamera.left = -radius;
  shadowCamera.right = radius;
  shadowCamera.top = radius;
  shadowCamera.bottom = -radius;
  shadowCamera.near = maxDim * 0.05;
  shadowCamera.far = maxDim * 8;
  shadowCamera.updateProjectionMatrix();
  keyLight.position.set(center.x + maxDim * 1.4, center.y + maxDim * 2.1, center.z + maxDim * 1.7);
  keyLight.target.position.copy(center);
  keyLight.target.updateMatrixWorld();

  return { size, center, maxDim };
}

function onModelLoaded(gltf) {
  modelRoot = gltf.scene;

  modelRoot.traverse((object) => {
    if (!object.isMesh) return;
    object.castShadow = true;
    object.receiveShadow = true;
    object.frustumCulled = false;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!material) continue;
      if ('envMapIntensity' in material) material.envMapIntensity = 1.0;
      material.needsUpdate = true;
    }
  });

  scene.add(modelRoot);

  const stats = collectStats(modelRoot);
  const framed = fitToModel();

  ui.meshes.textContent = fmt.format(stats.meshes);
  ui.tris.textContent = fmt.format(Math.round(stats.tris));
  ui.verts.textContent = fmt.format(stats.verts);
  ui.materials.textContent = fmt.format(stats.materials.size);
  ui.textures.textContent = fmt.format(stats.textures.size);
  ui.dims.textContent = framed
    ? `${framed.size.x.toFixed(2)} × ${framed.size.y.toFixed(2)} × ${framed.size.z.toFixed(2)}`
    : '—';
  ui.anim.textContent = gltf.animations?.length
    ? `${gltf.animations.length} clip${gltf.animations.length > 1 ? 's' : ''}`
    : 'None';

  if (gltf.animations?.length) {
    mixer = new THREE.AnimationMixer(modelRoot);
    gltf.animations.forEach((clip) => mixer.clipAction(clip).play());
  }

  renderer.shadowMap.needsUpdate = true;
  dirty = true;

  barFill.style.width = '100%';
  overlaySub.textContent = `${MODEL_FILE} · ${fmt.format(Math.round(stats.tris))} triangles`;
  setTimeout(hideOverlay, 260);
}

function onProgress(event) {
  if (!event.total) {
    overlaySub.textContent = 'Decoding geometry…';
    barFill.style.width = '55%';
    return;
  }
  const ratio = Math.min(event.loaded / event.total, 1);
  barFill.style.width = `${Math.max(ratio * 100, 4).toFixed(1)}%`;
  const kb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  overlaySub.textContent = `${kb(event.loaded)} of ${kb(event.total)}`;
}

function loadModel() {
  overlay.classList.remove('is-error');
  spinner.classList.remove('is-still');
  overlayTitle.textContent = 'Loading model';
  overlaySub.textContent = `Fetching ${MODEL_FILE}…`;
  barFill.style.width = '4%';

  loader.load(
    MODEL_URL,
    (gltf) => {
      try {
        onModelLoaded(gltf);
      } catch (error) {
        console.error(error);
        showError('Could not display model', error?.message || 'Unexpected error while preparing the scene.');
      }
    },
    onProgress,
    (error) => {
      console.error(error);
      showError('Could not load model', `Failed to fetch ${MODEL_FILE} from the server.`);
    }
  );
}

/* ------------------------------------------------------------------- ui */

let wireframe = false;
let showGrid = true;

ui.reset.addEventListener('click', () => {
  fitToModel();
  toast('View reset');
});

ui.rotate.addEventListener('click', () => {
  controls.autoRotate = !controls.autoRotate;
  ui.rotate.classList.toggle('is-active', controls.autoRotate);
  ui.rotate.setAttribute('aria-pressed', String(controls.autoRotate));
  toast(controls.autoRotate ? 'Auto-rotate on' : 'Auto-rotate off');
});

ui.wire.addEventListener('click', () => {
  wireframe = !wireframe;
  modelMaterials.forEach((material) => {
    material.wireframe = wireframe;
    material.needsUpdate = true;
  });
  ui.wire.classList.toggle('is-active', wireframe);
  ui.wire.setAttribute('aria-pressed', String(wireframe));
  renderer.shadowMap.needsUpdate = true;
  dirty = true;
  toast(wireframe ? 'Wireframe on' : 'Wireframe off');
});

ui.grid.addEventListener('click', () => {
  showGrid = !showGrid;
  grid.visible = showGrid;
  ground.visible = showGrid;
  ui.grid.classList.toggle('is-active', showGrid);
  ui.grid.setAttribute('aria-pressed', String(showGrid));
  dirty = true;
  toast(showGrid ? 'Grid on' : 'Grid off');
});

ui.theme.addEventListener('click', () => {
  const theme = applyTheme(themeIndex + 1);
  toast(`${theme.name} lighting`);
});

ui.shot.addEventListener('click', () => {
  renderer.render(scene, camera);
  const url = renderer.domElement.toDataURL('image/png');
  const link = document.createElement('a');
  link.href = url;
  link.download = `folad-${MODEL_FILE.replace('.glb', '')}-${new Date().toISOString().slice(0, 10)}.png`;
  link.click();
  toast('PNG saved');
});

ui.full.addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await app.requestFullscreen();
  } catch {
    toast('Fullscreen blocked');
  }
});

retryBtn.addEventListener('click', () => window.location.reload());

window.addEventListener('keydown', (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const target = event.target;
  if (target instanceof HTMLElement && /input|textarea|select/i.test(target.tagName)) return;

  switch (event.key.toLowerCase()) {
    case 'r':
      ui.reset.click();
      break;
    case 'w':
      ui.wire.click();
      break;
    case 'g':
      ui.grid.click();
      break;
    case 't':
      ui.theme.click();
      break;
    case 's':
      ui.shot.click();
      break;
    case 'f':
      ui.full.click();
      break;
    case ' ':
      event.preventDefault();
      ui.rotate.click();
      break;
    default:
      break;
  }
});

/* --------------------------------------------------------------- resize */

function resize() {
  const width = app.clientWidth || window.innerWidth;
  const height = app.clientHeight || window.innerHeight;
  renderer.setSize(width, height, false);
  camera.aspect = width / Math.max(height, 1);
  camera.updateProjectionMatrix();
  dirty = true;
}

resize();
window.addEventListener('resize', resize);
if ('ResizeObserver' in window) new ResizeObserver(resize).observe(app);

/* ---------------------------------------------------------------- render */

let lastFrame = performance.now();

renderer.setAnimationLoop(() => {
  const now = performance.now();
  const delta = Math.min((now - lastFrame) / 1000, 0.1);
  lastFrame = now;
  if (controls.update()) dirty = true;
  if (mixer) {
    mixer.update(delta);
    dirty = true;
  }
  if (dirty) {
    dirty = false;
    renderer.render(scene, camera);
  }
});

canvas.addEventListener('webglcontextlost', (event) => {
  event.preventDefault();
  showError('Graphics context lost', 'The GPU dropped the rendering context. Reload to restore the viewer.');
});

/* ------------------------------------------------------------------ boot */

function syncRotateButton() {
  ui.rotate.classList.toggle('is-active', controls.autoRotate);
  ui.rotate.setAttribute('aria-pressed', String(controls.autoRotate));
}

syncRotateButton();
applyTheme(0);
loadModel();
