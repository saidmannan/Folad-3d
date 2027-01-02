import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { straightenFrontEnd } from './src/game/frontend-align.js';

/* ------------------------------------------------------------------ config */

const MODEL_URL = new URL('./public/model-light.glb', import.meta.url).href;
const LOGO_URL = new URL('./polad-logo.png', import.meta.url).href; // optional: upload the logo to /public with this name
const MODEL_SCALE = 1.25;

const MAX_KMH = 180;
const GAS_ACCEL = 26;
const COAST_DRAG = 8;
const BRAKE_DECEL = 72;
const STEER_RATE = 4.6;
const ROAD_HALF_WIDTH = 5;
const LANE_LIMIT = ROAD_HALF_WIDTH - 1.15;
const ROAD_LENGTH = 640;
const DASH_SPACING = 14;
const DASH_LENGTH = 5.4;

const RACE_LENGTH = 2000; // metres in speed race
const LANES = [-2.9, 0, 2.9];
const SPAWN_Z = -300;
const BOARD_COUNT = 10;
const BOARD_SPACING = 64;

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

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function store(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, String(value));
  } catch {
    /* storage can be blocked */
  }
  return null;
}

/* ------------------------------------------------------------ winding road */

const bendUniforms = { uTravel: { value: 0 }, uSlope: { value: 0 }, uAmp: { value: 0 } };
const TRACK_W1 = (Math.PI * 2) / 450;
const TRACK_W2 = (Math.PI * 2) / 190;
const smooth01 = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
function trackX(distance) {
  const r = smooth01(40, 220, distance) * (1 - smooth01(1750, 1950, distance));
  return r * (30 * Math.sin(distance * TRACK_W1) + 5 * Math.sin(distance * TRACK_W2 + 1.3));
}

THREE.Material.prototype.onBeforeCompile = function bendCompile(shader) {
  if (this.userData.noBend || this.isMeshDepthMaterial || this.isMeshDistanceMaterial) return;
  shader.uniforms.uTravel = bendUniforms.uTravel;
  shader.uniforms.uSlope = bendUniforms.uSlope;
  shader.uniforms.uAmp = bendUniforms.uAmp;
  shader.vertexShader = shader.vertexShader
    .replace(
      '#include <common>',
      `#include <common>
uniform float uTravel;
uniform float uSlope;
uniform float uAmp;
float trackX(float s) {
  float r = smoothstep(40.0, 220.0, s) * (1.0 - smoothstep(1750.0, 1950.0, s));
  return r * (30.0 * sin(s * ${TRACK_W1.toFixed(7)}) + 5.0 * sin(s * ${TRACK_W2.toFixed(7)} + 1.3));
}
float bendOffset(float ahead) {
  return uAmp * (trackX(uTravel + ahead) - trackX(uTravel) - uSlope * ahead);
}`
    )
    .replace(
      '#include <project_vertex>',
      `vec4 mvPosition = vec4( transformed, 1.0 );
#ifdef USE_BATCHING
  mvPosition = batchingMatrix * mvPosition;
#endif
#ifdef USE_INSTANCING
  mvPosition = instanceMatrix * mvPosition;
#endif
vec4 bendWorld = modelMatrix * mvPosition;
bendWorld.x += bendOffset( -bendWorld.z );
mvPosition = viewMatrix * bendWorld;
gl_Position = projectionMatrix * mvPosition;`
    );
};
const noBend = (material) => {
  material.userData.noBend = true;
  material.customProgramCacheKey = () => 'nobend';
  return material;
};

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
renderer.toneMapping = THREE.NeutralToneMapping ?? THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMappingExposure = 1.06;

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0xcfeaf5, 180, 900);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.9;

const camera = new THREE.PerspectiveCamera(58, 1, 0.1, 2200);
camera.position.set(0, 2.1, 5.6);

/* --------------------------------------------------------------------- sky */

function skyDome() {
  const surface = document.createElement('canvas');
  surface.width = 4;
  surface.height = 512;
  const ctx = surface.getContext('2d');
  const gradient = ctx.createLinearGradient(0, 0, 0, 512);
  gradient.addColorStop(0.0, '#5aa9ee');
  gradient.addColorStop(0.3, '#7fc0f2');
  gradient.addColorStop(0.52, '#a6d8f7');
  gradient.addColorStop(0.68, '#d3eefb');
  gradient.addColorStop(0.8, '#eaf8ff');
  gradient.addColorStop(0.92, '#f4fbff');
  gradient.addColorStop(1.0, '#f6fcff');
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

  noBend(material);
  const dome = new THREE.Mesh(new THREE.SphereGeometry(1000, 24, 16), material);
  dome.frustumCulled = false;
  return dome;
}

scene.add(skyDome());

/* --------------------------------------------------------------- mountains */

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
  noBend(mesh.material);
  mesh.position.z = z;
  mesh.frustumCulled = false;
  return mesh;
}

scene.add(ridge({ z: -640, width: 1500, height: 150, base: 10, color: 0x9ec3d8, seed: 11 }));
scene.add(ridge({ z: -440, width: 1100, height: 104, base: 6, color: 0x7fb592, seed: 23 }));
scene.add(ridge({ z: -300, width: 820, height: 60, base: 3, color: 0x5fa56c, seed: 37 }));

/* -------------------------------------------------------------------- road */

const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(1600, 1600),
  new THREE.MeshLambertMaterial({ color: 0x7ccf4f, reflectivity: 0 })
);
noBend(ground.material);
ground.rotation.x = -Math.PI / 2;
ground.position.set(0, -0.08, -400);
ground.receiveShadow = true;
scene.add(ground);

function asphaltTexture() {
  const surface = document.createElement('canvas');
  surface.width = 256;
  surface.height = 256;
  const ctx = surface.getContext('2d');
  ctx.fillStyle = '#5b6169';
  ctx.fillRect(0, 0, 256, 256);

  const random = mulberry32(5);
  for (let i = 0; i < 5200; i += 1) {
    const value = 26 + Math.floor(random() * 40);
    ctx.fillStyle = `rgba(${value},${value + 2},${value + 6},${0.18 + random() * 0.4})`;
    ctx.fillRect(random() * 256, random() * 256, 1.7, 1.7);
  }
  ctx.strokeStyle = 'rgba(25,28,33,0.45)';
  ctx.lineWidth = 1.4;
  for (let i = 0; i < 7; i += 1) {
    let cx = random() * 256;
    let cy = random() * 256;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    for (let k = 0; k < 6; k += 1) {
      cx += (random() - 0.5) * 34;
      cy += random() * 22;
      ctx.lineTo(cx, cy);
    }
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(40,44,50,0.22)';
  for (let i = 0; i < 4; i += 1) ctx.fillRect(random() * 200, random() * 200, 30 + random() * 40, 20 + random() * 30);

  const texture = new THREE.CanvasTexture(surface);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(3, 40);
  texture.anisotropy = Math.min(renderer.capabilities.getMaxAnisotropy(), 4);
  return texture;
}

const road = new THREE.Mesh(
  new THREE.PlaneGeometry(ROAD_HALF_WIDTH * 2, ROAD_LENGTH, 1, 128),
  new THREE.MeshStandardMaterial({ map: asphaltTexture(), roughness: 0.95, metalness: 0.02 })
);
road.rotation.x = -Math.PI / 2;
road.position.set(0, 0, -ROAD_LENGTH / 2 + 60);
road.receiveShadow = true;
scene.add(road);

for (const side of [-1, 1]) {
  const shoulder = new THREE.Mesh(
    new THREE.PlaneGeometry(2.0, ROAD_LENGTH, 1, 128),
    new THREE.MeshLambertMaterial({ color: 0xb89a6a, reflectivity: 0 })
  );
  shoulder.rotation.x = -Math.PI / 2;
  shoulder.position.set(side * (ROAD_HALF_WIDTH + 1.0), 0.004, -ROAD_LENGTH / 2 + 60);
  shoulder.receiveShadow = true;
  scene.add(shoulder);
  const curb = new THREE.Mesh(
    new THREE.BoxGeometry(0.32, 0.14, ROAD_LENGTH, 1, 1, 128),
    new THREE.MeshLambertMaterial({ color: 0xd9dde2, reflectivity: 0 })
  );
  curb.position.set(side * (ROAD_HALF_WIDTH + 0.16), 0.07, -ROAD_LENGTH / 2 + 60);
  curb.receiveShadow = true;
  scene.add(curb);
}

const paint = new THREE.MeshStandardMaterial({ color: 0xe9eef4, roughness: 0.72, metalness: 0 });

for (const side of [-1, 1]) {
  const edge = new THREE.Mesh(new THREE.PlaneGeometry(0.22, ROAD_LENGTH, 1, 128), paint);
  edge.rotation.x = -Math.PI / 2;
  edge.position.set(side * (ROAD_HALF_WIDTH - 0.45), 0.012, -ROAD_LENGTH / 2 + 60);
  scene.add(edge);
}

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

scene.add(new THREE.HemisphereLight(0xf2fbff, 0x8dc760, 1.7));

const sun = new THREE.DirectionalLight(0xfff0d0, 2.3);
sun.position.set(-12, 22, 10);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, { left: -9, right: 9, top: 9, bottom: -9, near: 1, far: 60 });
sun.shadow.normalBias = 0.04;
scene.add(sun.target);
scene.add(sun);

const rim = new THREE.DirectionalLight(0x9dc6ff, 0.85);
rim.position.set(26, 12, 30);
scene.add(rim);

/* ------------------------------------------------------- roadside scenery */

const lam = (color) => new THREE.MeshLambertMaterial({ color, flatShading: true, reflectivity: 0 });
const trunkMat = lam(0x9a6238);
const roundMats = [lam(0x36a848), lam(0x50bd45)];
const pineMats = [lam(0x1f8f5a), lam(0x2aa566)];
const wallMat = lam(0xf5d89b);
const roofMat = lam(0xdf674b);
const doorMat = lam(0x875136);
const winMat = lam(0x74c9dc);
const soilMat = lam(0x85502f);
const cropMat = lam(0x4a9d38);
const cropLightMat = lam(0x77bd43);

const trunkGeo = new THREE.CylinderGeometry(0.2, 0.3, 1.3, 8);
const blobGeo = new THREE.IcosahedronGeometry(1, 1);
const coneGeo = new THREE.ConeGeometry(1, 1.5, 9);
const houseBodyGeo = new THREE.BoxGeometry(1.9, 1.45, 1.7);
const houseRoofGeo = new THREE.ConeGeometry(1.5, 1.1, 4);
const houseDoorGeo = new THREE.BoxGeometry(0.42, 0.88, 0.08);
const houseWinGeo = new THREE.BoxGeometry(0.3, 0.3, 0.06);
const soilGeo = new THREE.BoxGeometry(2.8, 0.12, 2.8);
const stemGeo = new THREE.CylinderGeometry(0.055, 0.085, 0.55, 6);
const leafGeo = new THREE.SphereGeometry(0.16, 8, 6);

function part(group, geo, mat, pos, scl = [1, 1, 1], rotY = 0) {
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(...pos);
  mesh.scale.set(...scl);
  mesh.rotation.y = rotY;
  group.add(mesh);
  return mesh;
}

function makeTree(kindName) {
  const tree = new THREE.Group();
  part(tree, trunkGeo, trunkMat, [0, 0.65, 0]);
  if (kindName === 'round') {
    part(tree, blobGeo, roundMats[0], [0, 2.0, 0], [1.15, 1.1, 1.15]);
    part(tree, blobGeo, roundMats[1], [0.6, 1.75, 0.35], [0.72, 0.68, 0.72]);
    part(tree, blobGeo, roundMats[1], [-0.4, 2.7, 0.1], [0.68, 0.62, 0.68]);
  } else {
    part(tree, coneGeo, pineMats[0], [0, 1.6, 0], [1.2, 1, 1.2]);
    part(tree, coneGeo, pineMats[1], [0, 2.4, 0], [0.95, 0.9, 0.95]);
    part(tree, coneGeo, pineMats[0], [0, 3.1, 0], [0.66, 0.8, 0.66]);
  }
  return tree;
}

function makeHouse() {
  const house = new THREE.Group();
  part(house, houseBodyGeo, wallMat, [0, 0.725, 0]);
  part(house, houseRoofGeo, roofMat, [0, 1.7, 0], [1, 1, 1], Math.PI / 4);
  part(house, houseDoorGeo, doorMat, [0, 0.44, 0.89]);
  part(house, houseWinGeo, winMat, [-0.58, 0.95, 0.89]);
  part(house, houseWinGeo, winMat, [0.58, 0.95, 0.89]);
  return house;
}

function makeFarm() {
  const farm = new THREE.Group();
  part(farm, soilGeo, soilMat, [0, 0.07, 0]);
  for (let row = 0; row < 4; row += 1) {
    for (let col = 0; col < 4; col += 1) {
      const x = -0.9 + col * 0.6;
      const z = -0.9 + row * 0.6;
      part(farm, stemGeo, cropMat, [x, 0.42, z]);
      part(farm, leafGeo, cropLightMat, [x - 0.1, 0.7, z], [0.72, 0.6, 1.2]);
      part(farm, leafGeo, cropMat, [x + 0.1, 0.78, z], [0.72, 0.66, 1.2]);
    }
  }
  return farm;
}

const PROP_COUNT = 44;
const PROP_TOTAL = 640;
const props = [];
{
  const random = mulberry32(77);
  for (let i = 0; i < PROP_COUNT; i += 1) {
    const side = random() < 0.5 ? -1 : 1;
    let object;
    let dist;
    if (i % 11 === 3) {
      object = makeHouse();
      object.scale.setScalar(1.5);
      object.rotation.y = side < 0 ? Math.PI / 2 : -Math.PI / 2;
      dist = 16 + random() * 8;
    } else if (i % 15 === 7) {
      object = makeFarm();
      dist = 17 + random() * 8;
    } else {
      object = makeTree(i % 2 === 0 ? 'round' : 'pine');
      object.scale.setScalar(0.95 + random() * 0.45);
      object.rotation.y = random() * 6.28;
      dist = 16 + random() * 24;
    }
    object.position.x = side * dist;
    scene.add(object);
    props.push({ object, base: i * (PROP_TOTAL / PROP_COUNT) + random() * 8 });
  }
}

const lampMat = new THREE.MeshStandardMaterial({ color: 0x7e8a99, roughness: 0.5, metalness: 0.6 });
const lampGlow = new THREE.MeshBasicMaterial({ color: 0xfff3c4 });
const lampPoleGeo = new THREE.CylinderGeometry(0.07, 0.1, 6, 8);
const lampArmGeo = new THREE.BoxGeometry(1.6, 0.08, 0.08);
const lampHeadGeo = new THREE.BoxGeometry(0.55, 0.1, 0.28);
const lamps = [];
for (let i = 0; i < 12; i += 1) {
  const side = i % 2 === 0 ? -1 : 1;
  const lamp = new THREE.Group();
  part(lamp, lampPoleGeo, lampMat, [0, 3, 0]);
  part(lamp, lampArmGeo, lampMat, [-side * 0.75, 6.0, 0]);
  part(lamp, lampHeadGeo, lampGlow, [-side * 1.4, 5.94, 0]);
  lamp.position.x = side * 6.4;
  scene.add(lamp);
  lamps.push({ object: lamp, base: i * (PROP_TOTAL / 12) });
}

/* ------------------------------------------------------ Polad billboards */

const boardCanvases = [];
let logoImage = null;

const SLOGANS = [
  ['فولاد سیکلت', 'سریع و پر قدرت'],
  ['فولاد موټرسایکل', 'د سړکونو سلطان'],
  ['فولاد سیکلت', ''],
];

function rrect(x, ax, ay, w, h, r) {
  x.beginPath();
  x.moveTo(ax + r, ay);
  x.arcTo(ax + w, ay, ax + w, ay + h, r);
  x.arcTo(ax + w, ay + h, ax, ay + h, r);
  x.arcTo(ax, ay + h, ax, ay, r);
  x.arcTo(ax, ay, ax + w, ay, r);
  x.closePath();
}

function star(x, cx, cy, outer, inner) {
  x.beginPath();
  for (let i = 0; i < 10; i += 1) {
    const radius = i % 2 === 0 ? outer : inner;
    const angle = -Math.PI / 2 + (i * Math.PI) / 5;
    x.lineTo(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius);
  }
  x.closePath();
}

function drawBoard(canvasEl, variant) {
  const x = canvasEl.getContext('2d');
  const [title, sub] = SLOGANS[variant];
  x.clearRect(0, 0, 1024, 512);

  rrect(x, 4, 4, 1016, 504, 56);
  x.fillStyle = '#071f52';
  x.fill();
  const gold = x.createLinearGradient(0, 0, 0, 512);
  gold.addColorStop(0, '#fff0a0');
  gold.addColorStop(0.35, '#ffc21a');
  gold.addColorStop(0.7, '#f08c00');
  gold.addColorStop(1, '#ffd75a');
  rrect(x, 16, 16, 992, 480, 46);
  x.fillStyle = gold;
  x.fill();
  const blue = x.createLinearGradient(0, 0, 0, 512);
  blue.addColorStop(0, '#46a3ff');
  blue.addColorStop(0.5, '#1c63d6');
  blue.addColorStop(1, '#0a3a94');
  rrect(x, 38, 38, 948, 436, 34);
  x.fillStyle = blue;
  x.fill();

  x.save();
  rrect(x, 38, 38, 948, 436, 34);
  x.clip();
  x.translate(512, 230);
  x.fillStyle = 'rgba(255,255,255,0.10)';
  for (let i = 0; i < 16; i += 1) {
    const a = (i * Math.PI) / 8;
    x.beginPath();
    x.moveTo(0, 0);
    x.arc(0, 0, 900, a, a + Math.PI / 16);
    x.closePath();
    x.fill();
  }
  x.translate(-512, -230);
  const gloss = x.createLinearGradient(0, 38, 0, 250);
  gloss.addColorStop(0, 'rgba(255,255,255,0.45)');
  gloss.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = gloss;
  x.fillRect(38, 38, 948, 220);
  x.restore();

  for (const [sx, sy, sr] of [[96, 98, 40], [928, 98, 40], [150, 330, 22], [874, 330, 22]]) {
    star(x, sx, sy, sr, sr * 0.45);
    x.fillStyle = '#ffd23f';
    x.fill();
    x.lineWidth = 6;
    x.strokeStyle = '#7a3d00';
    x.lineJoin = 'round';
    x.stroke();
  }

  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.lineJoin = 'round';
  const outlined = (text, y, size, fill, maxWidth) => {
    let px = size;
    x.font = `800 ${px}px Tahoma, Arial, sans-serif`;
    while (x.measureText(text).width > maxWidth && px > 40) {
      px -= 6;
      x.font = `800 ${px}px Tahoma, Arial, sans-serif`;
    }
    x.lineWidth = px * 0.15;
    x.strokeStyle = '#06204f';
    x.shadowColor = 'rgba(0,0,0,0.45)';
    x.shadowOffsetY = 8;
    x.strokeText(text, 512, y);
    x.shadowColor = 'transparent';
    x.shadowOffsetY = 0;
    x.fillStyle = fill;
    x.fillText(text, 512, y);
  };
  outlined(title, sub ? 160 : 205, 190, '#ffffff', 800);
  if (sub) outlined(sub, 285, 110, '#ffd23f', 760);

  x.beginPath();
  x.moveTo(60, 372);
  x.lineTo(964, 372);
  x.lineTo(936, 424);
  x.lineTo(964, 476);
  x.lineTo(60, 476);
  x.lineTo(88, 424);
  x.closePath();
  const ribbon = x.createLinearGradient(0, 372, 0, 476);
  ribbon.addColorStop(0, '#ff6a55');
  ribbon.addColorStop(1, '#c4142b');
  x.fillStyle = ribbon;
  x.fill();
  x.lineWidth = 8;
  x.strokeStyle = '#6a0a1a';
  x.stroke();
  x.fillStyle = 'rgba(255,255,255,0.22)';
  x.fillRect(100, 380, 824, 22);
  x.font = '800 72px Arial, sans-serif';
  x.lineWidth = 10;
  x.strokeStyle = '#6a0a1a';
  x.strokeText('POLAD', 512, 428);
  x.fillStyle = '#ffffff';
  x.fillText('POLAD', 512, 428);
  if (logoImage) {
    x.fillStyle = '#ffffff';
    x.beginPath();
    x.arc(160, 424, 38, 0, Math.PI * 2);
    x.fill();
    const fit = Math.min(64 / logoImage.width, 64 / logoImage.height);
    const w = logoImage.width * fit;
    const h = logoImage.height * fit;
    x.drawImage(logoImage, 160 - w / 2, 424 - h / 2, w, h);
  }
}

function makeBoardTexture(variant) {
  const surface = document.createElement('canvas');
  surface.width = 1024;
  surface.height = 512;
  drawBoard(surface, variant);
  const texture = new THREE.CanvasTexture(surface);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  boardCanvases.push({ surface, variant, texture });
  return texture;
}

const boardTextures = [makeBoardTexture(0), makeBoardTexture(1), makeBoardTexture(2)];
const darkMaterial = new THREE.MeshBasicMaterial({ color: 0x1b2430 });
const goldEdge = new THREE.MeshStandardMaterial({ color: 0xe0a21c, roughness: 0.35, metalness: 0.6 });
const poleMaterial = new THREE.MeshStandardMaterial({ color: 0x8a96a6, roughness: 0.5, metalness: 0.6 });
const poleGeometry = new THREE.CylinderGeometry(0.12, 0.12, 3.9, 8);
const boardGeometry = new THREE.BoxGeometry(8.4, 4.2, 0.3);
const boards = [];

for (let i = 0; i < BOARD_COUNT; i += 1) {
  const face = new THREE.MeshBasicMaterial({ map: boardTextures[i % 3] });
  face.toneMapped = false;
  const group = new THREE.Group();
  const board = new THREE.Mesh(boardGeometry, [goldEdge, goldEdge, goldEdge, goldEdge, face, darkMaterial]);
  board.position.y = 5.9;
  group.add(board);
  for (const px of [-2.6, 2.6]) {
    const pole = new THREE.Mesh(poleGeometry, poleMaterial);
    pole.position.set(px, 1.95, -0.1);
    group.add(pole);
  }
  const side = i % 2 === 0 ? -1 : 1;
  group.position.x = side * (ROAD_HALF_WIDTH + 5.8);
  group.rotation.y = -side * 0.45;
  scene.add(group);
  boards.push(group);
}

if (LOGO_URL) {
  const img = new Image();
  img.onload = () => {
    logoImage = img;
    for (const entry of boardCanvases) {
      drawBoard(entry.surface, entry.variant);
      entry.texture.needsUpdate = true;
    }
  };
  img.onerror = () => {};
  img.src = LOGO_URL;
}

/* ---------------------------------------------------------- finish gantry */

function finishGantry() {
  const surface = document.createElement('canvas');
  surface.width = 512;
  surface.height = 128;
  const x = surface.getContext('2d');
  for (let r = 0; r < 4; r += 1) {
    for (let c = 0; c < 32; c += 1) {
      x.fillStyle = (r + c) % 2 === 0 ? '#ffffff' : '#111111';
      x.fillRect(c * 16, r * 32, 16, 32);
    }
  }
  x.fillStyle = '#0b3d91';
  x.fillRect(96, 20, 320, 88);
  x.fillStyle = '#ffffff';
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.font = '700 52px Tahoma, Arial, sans-serif';
  x.fillText('پایان · FINISH', 256, 66);

  const texture = new THREE.CanvasTexture(surface);
  texture.colorSpace = THREE.SRGBColorSpace;
  const bannerMaterial = new THREE.MeshBasicMaterial({ map: texture, side: THREE.DoubleSide });
  bannerMaterial.toneMapped = false;

  const group = new THREE.Group();
  const banner = new THREE.Mesh(new THREE.PlaneGeometry(ROAD_HALF_WIDTH * 2 + 0.8, 1.7), bannerMaterial);
  banner.position.y = 5.9;
  group.add(banner);
  for (const side of [-1, 1]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.4, 6.8, 0.4), darkMaterial);
    post.position.set(side * (ROAD_HALF_WIDTH + 0.2), 3.4, 0);
    group.add(post);
  }
  group.visible = false;
  return group;
}

const finish = finishGantry();
scene.add(finish);

const startLine = new THREE.Mesh(new THREE.PlaneGeometry(ROAD_HALF_WIDTH * 2, 0.6), paint);
startLine.rotation.x = -Math.PI / 2;
startLine.position.y = 0.018;
startLine.visible = false;
scene.add(startLine);

/* ----------------------------------------------------------------- traffic */

const paintMaterials = [0xe03b3b, 0xffc21a, 0xf2f2f2, 0x1fa5a0, 0xff7a1a, 0x8fa2b8, 0x2f6fe0, 0x3aa655].map(
  (color) => new THREE.MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.45 })
);
const glassMat = new THREE.MeshStandardMaterial({ color: 0x1c3550, roughness: 0.1, metalness: 0.7 });
const tyreMat = new THREE.MeshLambertMaterial({ color: 0x15181c, reflectivity: 0 });
const hubMat = new THREE.MeshStandardMaterial({ color: 0xcfd6de, roughness: 0.3, metalness: 0.8 });
const tailMat = new THREE.MeshBasicMaterial({ color: 0xff2a2a });
const plateMat = new THREE.MeshLambertMaterial({ color: 0xf3f3f3, reflectivity: 0 });
const bumperMat = new THREE.MeshStandardMaterial({ color: 0x2a2f36, roughness: 0.6, metalness: 0.3 });
const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf5f5f5, roughness: 0.5, metalness: 0.2 });
const poladBlueMat = new THREE.MeshStandardMaterial({ color: 0x0b3d91, roughness: 0.4, metalness: 0.3 });

const wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.28, 16);
wheelGeo.rotateZ(Math.PI / 2);
const hubGeo = new THREE.CylinderGeometry(0.17, 0.17, 0.3, 10);
hubGeo.rotateZ(Math.PI / 2);
const rb = (w, h, d, r) => new RoundedBoxGeometry(w, h, d, 3, r);
const sedanBody = rb(1.85, 0.6, 4.2, 0.2);
const sedanCabin = rb(1.5, 0.5, 2.1, 0.16);
const sedanRoof = rb(1.46, 0.07, 1.7, 0.03);
const bumperGeo = rb(1.8, 0.18, 0.14, 0.05);
const tailGeo = new THREE.BoxGeometry(0.38, 0.14, 0.05);
const plateGeo = new THREE.BoxGeometry(0.5, 0.14, 0.03);

function addWheels(group, halfTrack, zs) {
  for (const sx of [-1, 1]) {
    for (const z of zs) {
      const tyre = new THREE.Mesh(wheelGeo, tyreMat);
      tyre.position.set(sx * halfTrack, 0.36, z);
      const hub = new THREE.Mesh(hubGeo, hubMat);
      hub.position.set(sx * (halfTrack + 0.01), 0.36, z);
      group.add(tyre, hub);
    }
  }
}

function addRear(group, width, z, y) {
  for (const sx of [-1, 1]) {
    part(group, tailGeo, tailMat, [sx * width * 0.34, y, z + 0.01]);
  }
  part(group, plateGeo, plateMat, [0, y - 0.2, z + 0.015]);
}

function makeVehicle() {
  const roll = Math.random();
  const group = new THREE.Group();
  const paint = paintMaterials[Math.floor(Math.random() * paintMaterials.length)];
  let hw = 0.95;
  let hl = 2.1;
  const mesh = (geo, mat, pos) => part(group, geo, mat, pos);

  if (roll < 0.55) {
    mesh(sedanBody, paint, [0, 0.68, 0]);
    mesh(sedanCabin, glassMat, [0, 1.2, 0.1]);
    mesh(sedanRoof, paint, [0, 1.47, 0.1]);
    mesh(bumperGeo, bumperMat, [0, 0.45, 2.12]);
    addRear(group, 1.85, 2.11, 0.82);
    addWheels(group, 0.93, [-1.3, 1.3]);
  } else if (roll < 0.85) {
    hl = 2.4;
    mesh(rb(1.9, 0.5, 4.6, 0.15), paint, [0, 0.62, 0]);
    mesh(rb(1.55, 0.55, 1.6, 0.15), glassMat, [0, 1.15, -0.55]);
    mesh(rb(1.5, 0.07, 1.4, 0.03), paint, [0, 1.43, -0.55]);
    mesh(new THREE.BoxGeometry(1.76, 0.1, 2.2), bumperMat, [0, 0.9, 1.2]);
    for (const sx of [-1, 1]) mesh(new THREE.BoxGeometry(0.08, 0.42, 2.2), paint, [sx * 0.86, 1.1, 1.2]);
    mesh(new THREE.BoxGeometry(1.8, 0.42, 0.08), paint, [0, 1.1, 2.27]);
    mesh(bumperGeo, bumperMat, [0, 0.45, 2.36]);
    addRear(group, 1.9, 2.32, 0.72);
    addWheels(group, 0.95, [-1.4, 1.5]);
  } else {
    hw = 1.1;
    hl = 2.8;
    mesh(rb(2.1, 2.2, 4.4, 0.12), whiteMat, [0, 1.75, 0.55]);
    mesh(rb(2.14, 0.3, 4.0, 0.05), poladBlueMat, [0, 1.15, 0.55]);
    mesh(rb(2.0, 1.5, 1.5, 0.2), paint, [0, 1.15, -2.0]);
    mesh(rb(1.7, 0.5, 0.2, 0.05), glassMat, [0, 1.55, -2.7]);
    mesh(bumperGeo, bumperMat, [0, 0.55, 2.8]);
    addRear(group, 2.1, 2.76, 0.78);
    addWheels(group, 1.0, [-2.0, 1.2, 2.0]);
  }

  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(hw * 2 + 1.2, hl * 2 + 1.2), blobMaterial);
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.03;
  group.add(shadow);
  return { mesh: group, hw, hl };
}

const obstacles = [];
let nextRow = 20;

function spawnRow() {
  const order = [0, 1, 2].sort(() => Math.random() - 0.5);
  const count = kind === 'obstacle' && travel > 400 && Math.random() < 0.35 ? 2 : 1;
  const speed = 7 + Math.random() * 5;
  for (let i = 0; i < count; i += 1) {
    const { mesh, hw, hl } = makeVehicle();
    const x = LANES[order[i]] + (Math.random() - 0.5) * 0.4;
    mesh.position.set(x, 0, SPAWN_Z);
    scene.add(mesh);
    obstacles.push({ mesh, x, z: SPAWN_Z, speed, hw, hl });
  }
}

function clearObstacles() {
  for (const o of obstacles) scene.remove(o.mesh);
  obstacles.length = 0;
}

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

/* ------------------------------------------------------------------- rider */

// Tune these if the rider sits too high/low or too far forward/back (fractions of bike size).
const RIDER = { seat: 0.66, seatZ: 0.10, barY: 0.93, barZ: -0.22, pegY: 0.28, pegZ: 0.04 };
const UP = new THREE.Vector3(0, 1, 0);

function limb(a, b, radius, material, sx = 1, sz = 1) {
  const length = Math.max(a.distanceTo(b) - radius * 1.8, 0.01);
  const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(radius, length, 4, 12), material);
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(UP, b.clone().sub(a).normalize());
  mesh.scale.set(sx, 1, sz);
  mesh.castShadow = true;
  return mesh;
}

function ball(position, radius, material, scale = [1, 1, 1]) {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 16, 12), material);
  mesh.position.copy(position);
  mesh.scale.set(...scale);
  mesh.castShadow = true;
  return mesh;
}

// two-bone IK: returns the elbow/knee position
function ik(start, end, a, b, pole) {
  const d = end.clone().sub(start);
  const dist = Math.max(Math.min(d.length(), a + b - 0.001), 0.01);
  const dir = d.clone().normalize();
  const x = (a * a - b * b + dist * dist) / (2 * dist);
  const h = Math.sqrt(Math.max(a * a - x * x, 0));
  const mid = start.clone().addScaledVector(dir, x);
  const perp = pole.clone().sub(dir.clone().multiplyScalar(pole.dot(dir))).normalize();
  return mid.addScaledVector(perp, h);
}

const soft = (color, extra = {}) => new THREE.MeshLambertMaterial({ color, reflectivity: 0, ...extra });

function buildRider(model, jacketHex = 0x1259c3, helmetHex = 0xf4f6f8) {
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const cz = (box.min.z + box.max.z) / 2;
  const u = size.y / 1.55; // metres -> model units
  const O = (x, y, z) => new THREE.Vector3(x * u, y * u, z * u);
  const suit = soft(jacketHex);
  const amber = soft(0xffb400);
  const pants = soft(0x1d222c);
  const glove = soft(0x14171c);
  const helmet = new THREE.MeshStandardMaterial({ color: helmetHex, roughness: 0.25, metalness: 0.2 });
  const visor = new THREE.MeshStandardMaterial({ color: 0x0a1018, roughness: 0.05, metalness: 0.9 });
  const group = new THREE.Group();

  const seat = new THREE.Vector3(0, box.min.y + RIDER.seat * size.y, cz + RIDER.seatZ * size.z);
  const hip = seat.clone().add(O(0, 0.08, 0));
  const shoulder = hip.clone().add(O(0, 0.42, -0.34));
  const head = shoulder.clone().add(O(0, 0.16, -0.12));

  group.add(limb(hip, shoulder, 0.125 * u, suit, 1.3, 0.8));
  group.add(ball(hip, 0.12 * u, pants, [1.15, 0.9, 1]));
  group.add(limb(shoulder.clone().add(O(0, 0.02, -0.02)), head.clone().add(O(0, -0.07, 0)), 0.05 * u, suit));

  const shellScale = [0.95, 1.02, 1.2];
  group.add(ball(head, 0.125 * u, helmet, shellScale));
  const visorMesh = new THREE.Mesh(
    new THREE.SphereGeometry(0.1278 * u, 20, 8, Math.PI * 1.5 - 0.85, 1.7, Math.PI * 0.34, Math.PI * 0.2),
    visor
  );
  visorMesh.position.copy(head);
  visorMesh.scale.set(...shellScale);
  group.add(visorMesh);
  group.add(ball(head.clone().add(O(0, -0.085, -0.085)), 0.058 * u, helmet, [1.1, 0.8, 1]));
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.016 * u, 0.006 * u, 0.22 * u), amber);
  stripe.position.copy(head).add(O(0, 0.127, -0.01));
  group.add(stripe);

  for (const side of [-1, 1]) {
    const sh = shoulder.clone().add(O(side * 0.18, -0.03, 0.02));
    const hand = new THREE.Vector3(side * 0.29 * u, box.min.y + RIDER.barY * size.y, cz + RIDER.barZ * size.z);
    const elbow = ik(sh, hand, 0.29 * u, 0.26 * u, O(side * 0.5, -0.4, 0.25));
    group.add(ball(sh, 0.065 * u, suit));
    group.add(limb(sh, elbow, 0.048 * u, suit), limb(elbow, hand, 0.04 * u, suit));
    group.add(ball(elbow.clone().lerp(hand, 0.85), 0.043 * u, amber, [1, 0.6, 1]));
    group.add(ball(hand, 0.045 * u, glove, [1, 0.85, 1.3]));

    const hipSide = hip.clone().add(O(side * 0.09, -0.02, 0));
    const foot = new THREE.Vector3(side * 0.2 * u, box.min.y + RIDER.pegY * size.y, cz + RIDER.pegZ * size.z);
    const knee = ik(hipSide, foot, 0.42 * u, 0.42 * u, O(side * 0.15, 0.2, -1));
    group.add(limb(hipSide, knee, 0.072 * u, pants), limb(knee, foot, 0.056 * u, pants));
    const boot = new THREE.Mesh(new RoundedBoxGeometry(0.095 * u, 0.1 * u, 0.26 * u, 3, 0.03 * u), glove);
    boot.position.copy(foot).add(O(0, -0.02, -0.05));
    boot.castShadow = true;
    group.add(boot);
  }
  return group;
}

/* ------------------------------------------------------------------ wheels */

let playerWheels = null;
let bikeDebug = '';
let wheelAngle = 0;
let prevKmh = 0;
let bumpT = 0;
let pitch = 0;

// The bike is one solid mesh. Cut the two wheels out of it so they can spin.
function buildWheels(root) {
  bikeDebug = 'wheels: skipped';
  try {
    let mesh = null;
    let biggest = 0;
    root.traverse((o) => {
      const attr = o.isMesh && o.geometry ? o.geometry.getAttribute('position') : null;
      if (attr && attr.count > biggest) {
        biggest = attr.count;
        mesh = o;
      }
    });
    if (!mesh || Array.isArray(mesh.material) || biggest > 400000) return null;
    const geo = mesh.geometry;
    const P = geo.getAttribute('position').array;
    const n = biggest;
    const indexAttr = geo.getIndex();
    const index = indexAttr ? indexAttr.array : null;
    const triCount = Math.floor((index ? index.length : n) / 3);
    const vi = (t, k) => (index ? index[t * 3 + k] : t * 3 + k);

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < n; i += 1) {
      const x = P[i * 3];
      const y = P[i * 3 + 1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const L = maxX - minX;
    const H = maxY - minY;
    const midX = (minX + maxX) / 2;
    const endMin = (pick) => {
      let m = Infinity;
      for (let i = 0; i < n; i += 1) if (pick(P[i * 3]) && P[i * 3 + 1] < m) m = P[i * 3 + 1];
      return m;
    };
    const isFront = (x) => x < midX - 0.2 * L;
    const isRear = (x) => x > midX + 0.2 * L;
    const fMin = endMin(isFront);
    const rMin = endMin(isRear);
    let fx = 0;
    let fz = 0;
    let fn = 0;
    let rx = 0;
    let rz = 0;
    let rn = 0;
    for (let i = 0; i < n; i += 1) {
      const x = P[i * 3];
      const y = P[i * 3 + 1];
      if (isFront(x) && y < fMin + 0.02) {
        fx += x;
        fz += P[i * 3 + 2];
        fn += 1;
      } else if (isRear(x) && y < rMin + 0.02) {
        rx += x;
        rz += P[i * 3 + 2];
        rn += 1;
      }
    }
    if (!fn || !rn) return null;
    const xf = fx / fn;
    const zf = fz / fn;
    const xr = rx / rn;
    const zr = rz / rn;
    const R = 0.236 * (xr - xf);
    if (!(R > 0.15 && R < 0.6)) return null;

    // weld vertices and find connected pieces
    const ids = new Map();
    const wid = new Int32Array(n);
    let wc = 0;
    for (let i = 0; i < n; i += 1) {
      const key = `${Math.round(P[i * 3] * 2000)},${Math.round(P[i * 3 + 1] * 2000)},${Math.round(P[i * 3 + 2] * 2000)}`;
      let id = ids.get(key);
      if (id === undefined) {
        id = wc;
        wc += 1;
        ids.set(key, id);
      }
      wid[i] = id;
    }
    ids.clear();
    const parent = new Int32Array(wc);
    for (let i = 0; i < wc; i += 1) parent[i] = i;
    const find = (a) => {
      let r = a;
      while (parent[r] !== r) {
        parent[r] = parent[parent[r]];
        r = parent[r];
      }
      return r;
    };
    for (let t = 0; t < triCount; t += 1) {
      const a = find(wid[vi(t, 0)]);
      const b = find(wid[vi(t, 1)]);
      const c = find(wid[vi(t, 2)]);
      if (a !== b) parent[b] = a;
      const a2 = find(a);
      if (a2 !== c) parent[c] = a2;
    }
    const triRoot = new Int32Array(triCount);
    const comps = new Map();
    for (let t = 0; t < triCount; t += 1) {
      const root0 = find(wid[vi(t, 0)]);
      triRoot[t] = root0;
      let b = comps.get(root0);
      if (!b) {
        b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
        comps.set(root0, b);
      }
      for (let k = 0; k < 3; k += 1) {
        const v = vi(t, k);
        for (let d = 0; d < 3; d += 1) {
          const value = P[v * 3 + d];
          if (value < b[d]) b[d] = value;
          if (value > b[d + 3]) b[d + 3] = value;
        }
      }
    }

    const D = 2 * R;
    const pickTyre = (cx, cy, cz) => {
      let found = null;
      let bestDist = 0.14;
      for (const b of comps.values()) {
        const dx = b[3] - b[0];
        const dy = b[4] - b[1];
        const dz = b[5] - b[2];
        if (dz > 0.22 || dx < 0.8 * D || dx > 1.3 * D || dy < 0.8 * D || dy > 1.3 * D) continue;
        const dist = Math.hypot((b[0] + b[3]) / 2 - cx, (b[1] + b[4]) / 2 - cy, (b[2] + b[5]) / 2 - cz);
        if (dist < bestDist) {
          bestDist = dist;
          found = b;
        }
      }
      return found;
    };

    const flag = new Uint8Array(triCount);
    const wheels = [
      { id: 1, name: 'wheelF', cx: xf, cy: fMin + R, cz: zf },
      { id: 2, name: 'wheelR', cx: xr, cy: rMin + R, cz: zr },
    ];
    for (const w of wheels) {
      const tyre = pickTyre(w.cx, w.cy, w.cz);
      if (tyre) {
        const lo = [tyre[0] - 0.012, tyre[1] - 0.012, tyre[2] - 0.02];
        const hi = [tyre[3] + 0.012, tyre[4] + 0.012, tyre[5] + 0.02];
        const inside = new Set();
        for (const [root0, b] of comps) {
          if (b[0] >= lo[0] && b[1] >= lo[1] && b[2] >= lo[2] && b[3] <= hi[0] && b[4] <= hi[1] && b[5] <= hi[2]) {
            inside.add(root0);
          }
        }
        for (let t = 0; t < triCount; t += 1) if (inside.has(triRoot[t])) flag[t] = w.id;
        w.cx = (tyre[0] + tyre[3]) / 2;
        w.cy = (tyre[1] + tyre[4]) / 2;
        w.cz = (tyre[2] + tyre[5]) / 2;
        w.mode = 'pieces';
      } else {
        for (let t = 0; t < triCount; t += 1) {
          const a = vi(t, 0);
          const b = vi(t, 1);
          const c = vi(t, 2);
          const mx = (P[a * 3] + P[b * 3] + P[c * 3]) / 3;
          const my = (P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3;
          const mz = (P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3;
          if (Math.hypot(mx - w.cx, my - w.cy) <= R * 1.05 && Math.abs(mz - w.cz) <= 0.055) flag[t] = w.id;
        }
        w.mode = 'radial';
      }
    }
    const counts = [0, 0, 0, 0];
    for (let t = 0; t < triCount; t += 1) counts[flag[t]] += 1;
    const wheelsOk = counts[1] >= 40 && counts[2] >= 40 && counts[1] + counts[2] <= triCount * 0.6;
    if (!wheelsOk) for (let t = 0; t < triCount; t += 1) flag[t] = 0;

    // remove the stand under the bike: low pieces between the two wheels
    const standX0 = xf + R * 1.1;
    const standX1 = xr - R * 1.1;
    const standRoots = new Set();
    for (const [root0, b] of comps) {
      if (b[1] < minY + 0.05 * H && b[4] - b[1] < 0.45 * H && b[0] > xf + R * 0.9 && b[3] < xr - R * 0.9) {
        standRoots.add(root0);
      }
    }
    let removed = 0;
    for (let t = 0; t < triCount; t += 1) {
      if (flag[t] !== 0) continue;
      let drop = standRoots.has(triRoot[t]);
      if (!drop) {
        const a = vi(t, 0);
        const b = vi(t, 1);
        const c = vi(t, 2);
        const mx = (P[a * 3] + P[b * 3] + P[c * 3]) / 3;
        const my = (P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3;
        drop = my < minY + 0.1 * H && mx > standX0 && mx < standX1;
      }
      if (drop) {
        flag[t] = 3;
        removed += 1;
      }
    }
    if (removed > triCount * 0.12) {
      for (let t = 0; t < triCount; t += 1) if (flag[t] === 3) flag[t] = 0;
      removed = 0;
    }
    bikeDebug = `wheels ${wheels.map((w) => w.mode).join('/')} ${counts[1]}/${counts[2]} ok=${wheelsOk} stand-removed ${removed} R${R.toFixed(2)}`;
    console.info('[bike]', bikeDebug);

    if (wheelsOk) {
      const attrs = Object.entries(geo.attributes);
      for (const w of wheels) {
        const remap = new Int32Array(n).fill(-1);
        const verts = [];
        const idx = [];
        for (let t = 0; t < triCount; t += 1) {
          if (flag[t] !== w.id) continue;
          for (let k = 0; k < 3; k += 1) {
            const v = vi(t, k);
            let m = remap[v];
            if (m < 0) {
              m = verts.length;
              remap[v] = m;
              verts.push(v);
            }
            idx.push(m);
          }
        }
        const g = new THREE.BufferGeometry();
        for (const [name, attr] of attrs) {
          const size = attr.itemSize;
          const out = new attr.array.constructor(verts.length * size);
          for (let i = 0; i < verts.length; i += 1) {
            for (let d = 0; d < size; d += 1) out[i * size + d] = attr.array[verts[i] * size + d];
          }
          if (name === 'position') {
            for (let i = 0; i < verts.length; i += 1) {
              out[i * 3] -= w.cx;
              out[i * 3 + 1] -= w.cy;
              out[i * 3 + 2] -= w.cz;
            }
          }
          g.setAttribute(name, new THREE.BufferAttribute(out, size, attr.normalized));
        }
        g.setIndex(new THREE.BufferAttribute(Uint32Array.from(idx), 1));
        g.computeBoundingSphere();
        const wheelMesh = new THREE.Mesh(g, mesh.material);
        wheelMesh.frustumCulled = false;
        const pivot = new THREE.Group();
        pivot.name = w.name;
        pivot.position.set(w.cx, w.cy, w.cz);
        pivot.add(wheelMesh);
        mesh.add(pivot);
      }
    }
    if (wheelsOk || removed > 0) {
      const keep = [];
      for (let t = 0; t < triCount; t += 1) {
        if (flag[t] === 0) keep.push(vi(t, 0), vi(t, 1), vi(t, 2));
      }
      geo.setIndex(new THREE.BufferAttribute(Uint32Array.from(keep), 1));
      geo.clearGroups();
    }
    return wheelsOk ? { R } : null;
  } catch (error) {
    bikeDebug = `wheel split error: ${error.message}`;
    console.warn('[bike] wheel split failed', error);
    return null;
  }
}

/* ----------------------------------------------------------------- racers */

const PLAYER_GRID_X = 1.1;
const RACER_DEFS = [
  { name: 'نادر', lane: -3.3, top: 148, accel: 0.95, jacket: 0xd93636, helmet: 0xf4f6f8 },
  { name: 'فرهاد', lane: -1.1, top: 158, accel: 1.0, jacket: 0x2f9e5b, helmet: 0x1a1d22 },
  { name: 'بلال', lane: 3.3, top: 166, accel: 1.05, jacket: 0xf2a900, helmet: 0xff7a1a },
];
const racers = [];
const racerGroup = new THREE.Group();
racerGroup.visible = false;
scene.add(racerGroup);

function initRacers(model) {
  RACER_DEFS.forEach((def, index) => {
    const group = new THREE.Group();
    const tilt = new THREE.Group();
    const copy = model.clone(true);
    tilt.add(copy);
    tilt.add(buildRider(copy, def.jacket, def.helmet));
    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 3.8), blobMaterial);
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.02;
    group.add(shadow, tilt);
    racerGroup.add(group);
    racers.push({
      ...def,
      group,
      tilt,
      wf: copy.getObjectByName('wheelF'),
      wr: copy.getObjectByName('wheelR'),
      travel: 0,
      kmh: 0,
      x: def.lane,
      finishT: null,
      angle: 0,
      phase: index * 2.1,
    });
  });
}

const loader = new GLTFLoader();
loader.load(
  MODEL_URL,
  (gltf) => {
    const model = gltf.scene;
    alignFrontAssembly(model);
    const wheelInfo = buildWheels(model);
    infoEl.textContent = bikeDebug;
    model.scale.setScalar(MODEL_SCALE);
    model.updateWorldMatrix(true, true);

    const box = new THREE.Box3().setFromObject(model);
    model.position.y -= box.min.y;

    model.traverse((object) => {
      if (!object.isMesh) return;
      object.frustumCulled = false;
      object.castShadow = true;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) {
        if (material && material.isMeshStandardMaterial) {
          material.metalness = Math.min(material.metalness, 0.3);
          material.roughness = Math.max(material.roughness, 0.5);
          material.metalnessMap = null;
          material.roughnessMap = null;
          material.envMap = scene.environment;
          material.envMapIntensity = 0.5;
          material.needsUpdate = true;
        }
      }
    });

    bikeTilt.add(model);
    bikeTilt.add(buildRider(model));
    if (wheelInfo) {
      playerWheels = { f: model.getObjectByName('wheelF'), r: model.getObjectByName('wheelR'), R: wheelInfo.R };
    }
    initRacers(model);
    loadingBar.style.width = '100%';
    loadingEl.classList.add('is-hidden');
  },
  (event) => {
    if (!event.total) {
      loadingBar.style.width = '55%';
      loadingTitle.textContent = `در حال بارگذاری موتر… ${(event.loaded / 1048576).toFixed(1)} MB`;
      return;
    }
    const ratio = clamp(event.loaded / event.total, 0, 1);
    loadingTitle.textContent = `در حال بارگذاری موتر… ${Math.round(ratio * 100)}%`;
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
const NO_INPUT = { gas: false, brake: false, left: false, right: false };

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
        /* best effort */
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

const svgIcon = (body) =>
  `<svg viewBox="0 0 48 48" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
pads.left.innerHTML = svgIcon('<path d="M30 8 14 24l16 16"/>');
pads.right.innerHTML = svgIcon('<path d="M18 8l16 16-16 16"/>');
pads.gas.innerHTML = svgIcon('<path d="M12 22 24 10l12 12M12 36l12-12 12 12"/>') + '<b>گاز</b>';
pads.brake.innerHTML =
  svgIcon('<circle cx="24" cy="24" r="15" stroke-width="5"/><circle cx="24" cy="24" r="4" fill="#fff" stroke="none"/>') +
  '<b>ترمز</b>';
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

/* ------------------------------------------------------------------- sound */

let soundOn = store('polad.sound') !== 'off';
let audio = null;
const GEAR_EDGES = [0, 22, 48, 80, 120, 180];

function initAudio() {
  if (audio) {
    if (audio.ctx.state === 'suspended') audio.ctx.resume();
    return;
  }
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    const real = new Float32Array(64);
    const imag = new Float32Array(64);
    for (let n = 1; n < 64; n += 1) real[n] = Math.exp(-n / 16);
    const thumpOsc = ctx.createOscillator();
    thumpOsc.setPeriodicWave(ctx.createPeriodicWave(real, imag));
    thumpOsc.frequency.value = 12.5;
    const hum = ctx.createOscillator();
    hum.type = 'sawtooth';
    hum.frequency.value = 25;

    const body = ctx.createBiquadFilter();
    body.type = 'lowpass';
    body.frequency.value = 220;
    body.Q.value = 3;
    const crack = ctx.createBiquadFilter();
    crack.type = 'bandpass';
    crack.frequency.value = 1100;
    crack.Q.value = 1;
    const crackGain = ctx.createGain();
    crackGain.gain.value = 0.25;
    const humFilter = ctx.createBiquadFilter();
    humFilter.type = 'lowpass';
    humFilter.frequency.value = 400;
    const humGain = ctx.createGain();
    humGain.gain.value = 0.16;

    const noiseBuffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const noiseData = noiseBuffer.getChannelData(0);
    for (let i = 0; i < noiseData.length; i += 1) noiseData[i] = Math.random() * 2 - 1;
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuffer;
    noise.loop = true;
    const noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = 'bandpass';
    noiseFilter.frequency.value = 1700;
    noiseFilter.Q.value = 0.8;
    const noiseGain = ctx.createGain();
    noiseGain.gain.value = 0;

    const master = ctx.createGain();
    master.gain.value = 0;
    const compressor = ctx.createDynamicsCompressor();

    thumpOsc.connect(body);
    body.connect(master);
    thumpOsc.connect(crack);
    crack.connect(crackGain);
    crackGain.connect(master);
    hum.connect(humFilter);
    humFilter.connect(humGain);
    humGain.connect(master);
    noise.connect(noiseFilter);
    noiseFilter.connect(noiseGain);
    noiseGain.connect(master);
    master.connect(compressor);
    compressor.connect(ctx.destination);
    thumpOsc.start();
    hum.start();
    noise.start();
    audio = { ctx, thumpOsc, hum, body, humFilter, noiseGain, master };
    fetch(new URL('./engine.wav', import.meta.url))
      .then((response) => {
        if (!response.ok) throw new Error('no sample');
        return response.arrayBuffer();
      })
      .then((data) => ctx.decodeAudioData(data))
      .then((buffer) => {
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.loop = true;
        const gain = ctx.createGain();
        gain.gain.value = 0;
        source.connect(gain);
        gain.connect(compressor);
        source.start();
        audio.sample = { src: source, gain };
      })
      .catch(() => {});
  } catch {
    audio = null;
  }
}

function engineSound(gas) {
  if (!audio) return;
  const t = audio.ctx.currentTime;
  let gear = 4;
  let frac = 1;
  for (let g = 0; g < 5; g += 1) {
    if (kmh < GEAR_EDGES[g + 1]) {
      gear = g;
      frac = (kmh - GEAR_EDGES[g]) / (GEAR_EDGES[g + 1] - GEAR_EDGES[g]);
      break;
    }
  }
  const on = soundOn && !paused && (state === 'play' || state === 'crash' || state === 'ready');
  let rpm = 1500 + frac * 6500;
  if (state === 'play' && gas) rpm += kmh < 1 ? 2500 : 600;
  if (state === 'crash') rpm = 1500;
  rpm = Math.min(rpm, 9500);
  if (audio.sample) {
    audio.sample.src.playbackRate.setTargetAtTime(0.35 + rpm * 0.00011, t, 0.06);
    audio.sample.gain.gain.setTargetAtTime(on ? (gas ? 1 : 0.7) : 0, t, 0.08);
    audio.master.gain.setTargetAtTime(0, t, 0.08);
    return;
  }
  const fire = rpm / 120;
  audio.thumpOsc.frequency.setTargetAtTime(fire, t, 0.05);
  audio.hum.frequency.setTargetAtTime(fire * 2, t, 0.05);
  audio.body.frequency.setTargetAtTime(180 + rpm * 0.035, t, 0.08);
  audio.humFilter.frequency.setTargetAtTime(300 + rpm * 0.12, t, 0.08);
  audio.noiseGain.gain.setTargetAtTime(on ? 0.015 + (gas ? 0.05 : 0) + kmh * 0.0004 : 0, t, 0.1);
  audio.master.gain.setTargetAtTime(on ? (gas ? 0.75 : 0.5) : 0, t, 0.08);
}

function thud(strength = 0.5) {
  if (!audio || !soundOn) return;
  const { ctx } = audio;
  const length = Math.floor(ctx.sampleRate * 0.4);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i += 1) {
    data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, 2);
  }
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  const gain = ctx.createGain();
  gain.gain.value = strength;
  source.connect(gain);
  gain.connect(ctx.destination);
  source.start();
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    releaseAll();
    if (audio) audio.ctx.suspend();
  } else if (audio && state !== 'menu') {
    audio.ctx.resume();
  }
});

/* ---------------------------------------------------------------------- ui */

const style = document.createElement('style');
style.textContent = `
#polad-ui{position:absolute;inset:0;pointer-events:none;z-index:40;direction:rtl;color:#fff;
font-family:Vazirmatn,Tahoma,"Segoe UI",system-ui,sans-serif}
.pl-hud{position:absolute;top:max(12px,env(safe-area-inset-top));left:50%;transform:translateX(-50%);
min-width:150px;padding:8px 18px;border-radius:12px;background:rgba(7,17,31,.72);
border-bottom:3px solid #ffb400;text-align:center;font-weight:700;font-size:20px;display:none}
.pl-hud small{display:block;font-size:12px;font-weight:400;opacity:.8}
.pl-bar{height:5px;margin-top:6px;border-radius:3px;background:rgba(255,255,255,.2);overflow:hidden;display:none}
.pl-bar i{display:block;height:100%;width:0;background:#ffb400}
.pl-flash{position:absolute;inset:0;background:rgba(220,30,30,.4);opacity:0;transition:opacity .3s}
.pl-flash.on{opacity:1;transition:none}
.pl-panel{position:absolute;inset:0;display:none;align-items:center;justify-content:center;
background:rgba(5,12,24,.74);pointer-events:auto;padding:16px;box-sizing:border-box}
.pl-card{width:min(90vw,360px);background:#0a1a33;border-top:6px solid #ffb400;border-radius:14px;
padding:22px 20px 18px;box-shadow:0 18px 50px rgba(0,0,0,.5)}
.pl-title{margin:0;font-size:46px;line-height:1.1;font-weight:800}
.pl-sub{margin:4px 0 14px;opacity:.75;font-size:14px}
.pl-btn{display:block;width:100%;margin-top:10px;padding:13px 14px;border:0;border-radius:10px;
background:#1259c3;color:#fff;font:700 18px Vazirmatn,Tahoma,sans-serif;text-align:right;cursor:pointer}
.pl-btn span{display:block;margin-top:2px;font-size:13px;font-weight:400;opacity:.8}
.pl-btn.alt{background:#1d2d47}
.pl-stat{margin:10px 0 0;font-size:15px;line-height:1.7}
.pl-stat b{color:#ffb400}
#app .pads{gap:10px}
#app .pad{width:80px;height:80px;border-radius:50%;border:4px solid #06204f;padding:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;color:#fff;font:800 13px Vazirmatn,Tahoma,sans-serif;letter-spacing:0;line-height:1;text-shadow:0 2px 0 rgba(0,0,0,.45);background:radial-gradient(circle at 50% 26%,#7ccaff,#1c63d6 55%,#0a3a94);box-shadow:0 6px 0 #041737,0 10px 14px rgba(0,0,0,.35),inset 0 3px 0 rgba(255,255,255,.55)}
#app .pad svg{width:38px;height:38px;filter:drop-shadow(0 2px 0 rgba(0,0,0,.4))}
#app .pad.gas{border-color:#0b4a17;background:radial-gradient(circle at 50% 26%,#a8f57a,#2fae3a 55%,#16732a);box-shadow:0 6px 0 #083712,0 10px 14px rgba(0,0,0,.35),inset 0 3px 0 rgba(255,255,255,.55)}
#app .pad.brake{border-color:#5c0a16;background:radial-gradient(circle at 50% 26%,#ffa99b,#e03b3b 55%,#9c1222);box-shadow:0 6px 0 #3a0610,0 10px 14px rgba(0,0,0,.35),inset 0 3px 0 rgba(255,255,255,.55)}
#app .pad.is-down{transform:translateY(5px);filter:none;box-shadow:0 1px 0 #041737,0 3px 6px rgba(0,0,0,.35),inset 0 3px 0 rgba(255,255,255,.4)}
.pl-exit{position:absolute;top:calc(max(14px,env(safe-area-inset-top)) + 84px);right:max(14px,env(safe-area-inset-right));width:46px;height:46px;border-radius:50%;border:3px solid #5c0a16;background:radial-gradient(circle at 50% 26%,#ffa99b,#e03b3b 55%,#9c1222);color:#fff;font:800 22px Arial,sans-serif;display:none;align-items:center;justify-content:center;pointer-events:auto;box-shadow:0 4px 0 #3a0610;padding:0}
.pl-info{display:none;position:absolute;left:10px;top:calc(max(14px,env(safe-area-inset-top)) + 64px);font-size:10px;opacity:.7;direction:ltr;text-shadow:0 1px 2px #000;pointer-events:none;max-width:70vw}
#pl-menu{flex-direction:column;justify-content:space-between;align-items:stretch;background:linear-gradient(to top,rgba(5,12,24,.9),rgba(5,12,24,0) 36%);padding:max(14px,env(safe-area-inset-top)) 14px max(14px,env(safe-area-inset-bottom))}
.pl-menu-top{text-align:center;pointer-events:none}
.pl-logo{margin:0;font-size:50px;line-height:1.05;font-weight:800;color:#fff;-webkit-text-stroke:2px #06204f;paint-order:stroke fill;text-shadow:0 4px 0 #06204f}
.pl-menu-top span{display:block;font-weight:800;letter-spacing:.3em;color:#ffb400;text-shadow:0 2px 0 #06204f}
.pl-menu-bottom .pl-stat{margin:0 0 8px;text-align:center;font-size:13px;text-shadow:0 1px 3px #000}
.pl-row{display:flex;gap:10px}
.pl-tile{flex:1;padding:12px 8px;border:0;border-bottom:5px solid #08306e;border-radius:16px;background:linear-gradient(#4aa0ff,#0b4fb3);color:#fff;font:800 17px Vazirmatn,Tahoma,sans-serif;text-align:center}
.pl-tile span{display:block;margin-top:2px;font-size:12px;font-weight:600;opacity:.9}
#pl-go-race{background:linear-gradient(#ffd75a,#f29a00);border-bottom-color:#a35f00;color:#4a2800}
.pl-tile.small{flex:0 0 66px;background:linear-gradient(#3a4a66,#1d2a40);border-bottom-color:#0d1626;font-size:22px}
.pl-count{position:absolute;inset:0;display:none;align-items:center;justify-content:center;pointer-events:none;font-size:120px;font-weight:800;color:#fff;-webkit-text-stroke:4px #06204f;paint-order:stroke fill;text-shadow:0 8px 0 #06204f}
`;
document.head.appendChild(style);

const ui = document.createElement('div');
ui.id = 'polad-ui';
ui.innerHTML = `
<div class="pl-flash" id="pl-flash"></div>
<div class="pl-count" id="pl-count"></div>
<div class="pl-info" id="pl-info"></div>
<button class="pl-exit" id="pl-exit" aria-label="خروج">✕</button>
<div class="pl-panel" id="pl-pause"><div class="pl-card"><h1 class="pl-title" style="font-size:28px">از بازی خارج می‌شوی؟</h1>
<button class="pl-btn" id="pl-resume">ادامهٔ بازی</button><button class="pl-btn alt" id="pl-leave">خروج به منو</button></div></div>
<div class="pl-hud" id="pl-hud"><div id="pl-hud-main"></div><small id="pl-hud-sub"></small>
<div class="pl-bar" id="pl-bar"><i id="pl-bar-fill"></i></div></div>
<div class="pl-panel" id="pl-menu"><div class="pl-menu-top"><h1 class="pl-logo">فولاد</h1><span>POLAD</span></div>
<div class="pl-menu-bottom"><p class="pl-stat" id="pl-best"></p>
<div class="pl-row"><button class="pl-tile" id="pl-go-obstacle">مسابقهٔ موانع<span>به موترها نخور</span></button>
<button class="pl-tile" id="pl-go-race">مسابقهٔ سرعت<span>۲ کیلومتر</span></button>
<button class="pl-tile small" id="pl-sound"></button></div></div></div>
<div class="pl-panel" id="pl-over"><div class="pl-card">
<h1 class="pl-title" id="pl-over-title" style="font-size:36px"></h1>
<p class="pl-stat" id="pl-over-stat"></p>
<button class="pl-btn" id="pl-again">دوباره</button>
<button class="pl-btn alt" id="pl-menu-btn">منو</button>
</div></div>`;
app.appendChild(ui);

const el = (id) => document.getElementById(id);
const hud = el('pl-hud');
const hudMain = el('pl-hud-main');
const hudSub = el('pl-hud-sub');
const hudBar = el('pl-bar');
const hudBarFill = el('pl-bar-fill');
const menuPanel = el('pl-menu');
const overPanel = el('pl-over');
const countEl = el('pl-count');
const infoEl = el('pl-info');
const exitBtn = el('pl-exit');
const padGroups = document.querySelectorAll('.pads');
const setPads = (on) => padGroups.forEach((g) => { g.style.display = on ? 'flex' : 'none'; });
const pausePanel = el('pl-pause');
exitBtn.addEventListener('click', () => {
  paused = true;
  releaseAll();
  pausePanel.style.display = 'flex';
});
el('pl-resume').addEventListener('click', () => {
  paused = false;
  pausePanel.style.display = 'none';
});
el('pl-leave').addEventListener('click', () => {
  paused = false;
  pausePanel.style.display = 'none';
  showMenu();
});

function refreshMenu() {
  const bestDist = Number(store('polad.bestDist')) || 0;
  const bestTime = Number(store('polad.bestTime')) || 0;
  el('pl-best').innerHTML =
    `بهترین فاصله: <b>${bestDist} متر</b> · بهترین زمان: <b>${bestTime ? bestTime.toFixed(1) + ' ثانیه' : '—'}</b>`;
  el('pl-sound').textContent = soundOn ? '🔊' : '🔇';
}

el('pl-sound').addEventListener('click', () => {
  soundOn = !soundOn;
  store('polad.sound', soundOn ? 'on' : 'off');
  refreshMenu();
});
el('pl-go-obstacle').addEventListener('click', () => startGame('obstacle'));
el('pl-go-race').addEventListener('click', () => startGame('race'));
el('pl-again').addEventListener('click', () => startGame(kind));
el('pl-menu-btn').addEventListener('click', showMenu);

function flash() {
  const node = el('pl-flash');
  node.classList.add('on');
  setTimeout(() => node.classList.remove('on'), 120);
}

/* -------------------------------------------------------------- simulation */

let state = 'menu'; // menu | play | crash | over
const look = new THREE.Vector3(0, 1, -8);
let menuAngle = 0;
let readyStart = 0;
let readyT = 0;
const READY_TIME = 3.6;
let paused = false;
let heading = 0;
let kind = 'obstacle'; // obstacle | race
let kmh = 0;
let travel = 0;
let bikeX = 0;
let steerVisual = 0;
let fov = 58;
let speedShown = -1;
let gearShown = '';
let elapsed = 0;
let invul = 0;
let crashTime = 0;
let tipDir = 1;
let hudShown = '';

function gearFor(speed) {
  if (speed < 1) return 'N';
  if (speed < 22) return '1';
  if (speed < 48) return '2';
  if (speed < 80) return '3';
  if (speed < 120) return '4';
  return '5';
}

function resetRun() {
  kmh = 0;
  travel = 0;
  bikeX = 0;
  heading = 0;
  steerVisual = 0;
  elapsed = 0;
  invul = 0;
  crashTime = 0;
  nextRow = 20;
  clearObstacles();
  bikeTilt.rotation.set(0, 0, 0);
  bikeTilt.visible = true;
  releaseAll();
}

function showMenu() {
  state = 'menu';
  resetRun();
  racerGroup.visible = false;
  hud.style.display = 'none';
  overPanel.style.display = 'none';
  countEl.style.display = 'none';
  exitBtn.style.display = 'none';
  setPads(false);
  refreshMenu();
  menuPanel.style.display = 'flex';
}

function startGame(mode) {
  const fromMenu = state === 'menu';
  kind = mode;
  resetRun();
  initAudio();
  racerGroup.visible = mode === 'race';
  if (mode === 'race') {
    bikeX = PLAYER_GRID_X;
    for (const r of racers) {
      r.travel = 0;
      r.kmh = 0;
      r.x = r.lane;
      r.finishT = null;
      r.angle = 0;
    }
  }
  readyStart = fromMenu ? menuAngle % (Math.PI * 2) : 0;
  readyT = 0;
  state = 'ready';
  menuPanel.style.display = 'none';
  overPanel.style.display = 'none';
  hud.style.display = 'none';
  hudBar.style.display = mode === 'race' ? 'block' : 'none';
  hudSub.textContent = mode === 'race' ? 'مسابقهٔ سرعت' : 'مسابقهٔ موانع';
  countEl.textContent = '3';
  countEl.style.display = 'flex';
  exitBtn.style.display = 'flex';
  setPads(true);
}

function beginRun() {
  state = 'play';
  hud.style.display = 'block';
  countEl.textContent = 'برو!';
  setTimeout(() => {
    if (state !== 'ready') countEl.style.display = 'none';
  }, 700);
}

function endGame(won) {
  state = 'over';
  hud.style.display = 'none';
  countEl.style.display = 'none';
  exitBtn.style.display = 'none';
  let title;
  let stat;
  if (kind === 'obstacle') {
    const dist = Math.floor(travel);
    const best = Number(store('polad.bestDist')) || 0;
    const record = dist > best;
    if (record) store('polad.bestDist', dist);
    title = 'تصادف!';
    stat = `فاصله: <b>${dist} متر</b><br>` + (record ? 'رکورد تازه!' : `بهترین: <b>${best} متر</b>`);
  } else {
    const best = Number(store('polad.bestTime')) || 0;
    const record = !best || elapsed < best;
    if (record) store('polad.bestTime', elapsed.toFixed(2));
    const order = [
      { name: 'تو', t: elapsed, travel, me: true },
      ...racers.map((r) => ({ name: r.name, t: r.finishT, travel: r.travel })),
    ];
    order.sort((a, b) => {
      if (a.t !== null && b.t !== null) return a.t - b.t;
      if (a.t !== null) return -1;
      if (b.t !== null) return 1;
      return b.travel - a.travel;
    });
    const rank = order.findIndex((o) => o.me) + 1;
    title = ['نفر اول! 🏆', 'نفر دوم', 'نفر سوم', 'نفر چهارم'][rank - 1] || 'پایان';
    const names = ['اول', 'دوم', 'سوم', 'چهارم'];
    stat =
      order
        .map((o, i) => `${names[i]}: ${o.me ? '<b>تو</b>' : o.name}${o.t !== null ? ` — ${o.t.toFixed(1)} ثانیه` : ''}`)
        .join('<br>') + (record ? '<br>بهترین زمان تازه!' : '');
  }
  el('pl-over-title').textContent = title;
  el('pl-over-stat').innerHTML = stat;
  overPanel.style.display = 'flex';
}

function hit(obstacle) {
  thud(0.55);
  flash();
  if (navigator.vibrate) navigator.vibrate(kind === 'obstacle' ? 220 : 90);
  if (kind === 'obstacle') {
    state = 'crash';
    crashTime = 0;
    tipDir = obstacle.x > bikeX ? -1 : 1;
  } else {
    kmh *= 0.3;
    invul = 1.5;
  }
}

function update(dt) {
  const inp = state === 'play' ? input : NO_INPUT;

  if (state === 'ready') {
    readyT += dt;
    const left = READY_TIME - readyT;
    const label = left > 2.4 ? '3' : left > 1.2 ? '2' : '1';
    if (countEl.textContent !== label) countEl.textContent = label;
    if (left <= 0) beginRun();
  }

  if (state === 'play') {
    if (inp.brake) kmh = Math.max(0, kmh - BRAKE_DECEL * dt);
    else if (inp.gas) kmh = Math.min(MAX_KMH, kmh + GAS_ACCEL * (1 - (kmh / MAX_KMH) * 0.6) * dt);
    else kmh = Math.max(0, kmh - COAST_DRAG * dt);
    elapsed += dt;
  } else if (state === 'menu') {
    kmh = 0;
  } else {
    kmh = Math.max(0, kmh - (state === 'crash' ? 110 : BRAKE_DECEL) * dt);
  }

  if (state !== 'menu') travel += (kmh / 3.6) * dt;
  const curvy = kind === 'race' && state !== 'menu';
  bendUniforms.uTravel.value = travel;
  bendUniforms.uAmp.value = curvy ? 1 : 0;
  bendUniforms.uSlope.value = (trackX(travel + 1) - trackX(travel - 1)) / 2;
  invul = Math.max(0, invul - dt);

  const steer = (inp.left ? 1 : 0) - (inp.right ? 1 : 0);
  steerVisual += (steer - steerVisual) * Math.min(1, dt * 9);
  const grip = clamp(kmh / 22, 0, 1);

  if (!curvy) {
    heading = 0;
    bikeX = clamp(bikeX - steer * STEER_RATE * grip * dt, -LANE_LIMIT, LANE_LIMIT);
  }
  if (curvy && (state === 'play' || state === 'crash')) {
    // the road turns under you: without steering the bike runs wide, you must steer through every bend
    const kappa = (trackX(travel + 4) - 2 * trackX(travel) + trackX(travel - 4)) / 16;
    const v = kmh / 3.6;
    const target = -steer * Math.asin(clamp(6.5 / Math.max(v, 6.5), 0, 1)) * grip;
    heading += ((target - heading) * 3 - kappa * v) * dt;
    heading = clamp(heading, -1, 1);
    bikeX += v * Math.sin(heading) * dt;
    if (Math.abs(bikeX) > LANE_LIMIT) {
      bikeX = clamp(bikeX, -LANE_LIMIT, LANE_LIMIT);
      heading *= 0.85;
      kmh = Math.max(0, kmh - 35 * dt);
    }
  }
  bike.position.x = bikeX;

  if (state === 'crash') {
    crashTime += dt;
    bikeTilt.rotation.z += (tipDir * 1.3 - bikeTilt.rotation.z) * Math.min(1, dt * 6);
    if (crashTime > 0.9) endGame(false);
  } else {
    bikeTilt.rotation.z = steerVisual * 0.26 * grip;
    bikeTilt.rotation.y = curvy ? -heading : steerVisual * 0.12 * grip;
    bikeTilt.position.y = Math.sin(travel * 1.6) * 0.015 * grip;
    const accel = (kmh - prevKmh) / Math.max(dt, 0.001);
    pitch += (clamp(accel * 0.0007, -0.06, 0.05) - pitch) * Math.min(1, dt * 6);
    bikeTilt.rotation.x = pitch;
  }
  if (playerWheels) {
    wheelAngle += ((kmh / 3.6) * dt) / (playerWheels.R * MODEL_SCALE);
    playerWheels.f.rotation.z = wheelAngle;
    playerWheels.r.rotation.z = wheelAngle;
  }
  prevKmh = kmh;
  bikeTilt.visible = invul <= 0 || Math.floor(invul * 12) % 2 === 0;

  /* traffic */
  if (state === 'play') {
    const stopSpawn = kind === 'race';
    if (!stopSpawn && travel >= nextRow) {
      spawnRow();
      nextRow = travel + (kind === 'race' ? 55 : Math.max(26, 60 - travel / 60));
    }
  }

  for (let i = obstacles.length - 1; i >= 0; i -= 1) {
    const o = obstacles[i];
    o.z += (kmh / 3.6 - o.speed) * dt;
    o.mesh.position.z = o.z;
    if (o.z > 14 || o.z < -420) {
      scene.remove(o.mesh);
      obstacles.splice(i, 1);
      continue;
    }
    if (state === 'play' && invul <= 0 && Math.abs(o.z) < o.hl + 0.9 && Math.abs(o.x - bikeX) < o.hw + 0.4) {
      hit(o);
    }
  }

  /* race opponents */
  if (kind === 'race' && racers.length && state !== 'menu') {
    const now = performance.now();
    for (const r of racers) {
      if (state === 'play' && r.finishT === null) {
        const gap = travel - r.travel;
        const top = r.top + clamp(gap * 0.04, -8, 8) + Math.sin(now / 1500 + r.phase) * 5;
        if (r.kmh < top) r.kmh = Math.min(top, r.kmh + GAS_ACCEL * (1 - (r.kmh / MAX_KMH) * 0.6) * r.accel * dt);
        else r.kmh = Math.max(top, r.kmh - COAST_DRAG * dt);
        r.travel += (r.kmh / 3.6) * dt;
        if (r.travel >= RACE_LENGTH) r.finishT = elapsed;
      } else if (state === 'play' || state === 'over') {
        r.kmh = Math.max(0, r.kmh - 40 * dt);
        r.travel += (r.kmh / 3.6) * dt;
      }
      const targetX = r.lane + (state === 'play' ? Math.sin(now / 1200 + r.phase) * 0.45 : 0);
      const prevX = r.x;
      r.x += (targetX - r.x) * Math.min(1, dt * 2);
      r.group.position.set(r.x, 0, travel - r.travel);
      r.tilt.rotation.z = clamp(((prevX - r.x) / Math.max(dt, 0.001)) * 0.12, -0.3, 0.3);
      if (r.wf && r.wr && playerWheels) {
        r.angle += ((r.kmh / 3.6) * dt) / (playerWheels.R * MODEL_SCALE);
        r.wf.rotation.z = r.angle;
        r.wr.rotation.z = r.angle;
      }
      if (state === 'play' && bumpT <= 0 && Math.abs(travel - r.travel) < 1.5 && Math.abs(r.x - bikeX) < 0.8) {
        bumpT = 0.5;
        kmh *= 0.9;
        bikeX = clamp(bikeX + Math.sign(bikeX - r.x || 1) * 0.35, -LANE_LIMIT, LANE_LIMIT);
        thud(0.25);
      }
    }
    bumpT = Math.max(0, bumpT - dt);
  }

  /* finish line */
  finish.visible = kind === 'race' && state !== 'menu';
  finish.position.z = -(RACE_LENGTH - travel);
  startLine.visible = kind === 'race' && state !== 'menu';
  startLine.position.z = travel - 1.6;
  if (state === 'play' && kind === 'race' && travel >= RACE_LENGTH) endGame(true);

  /* world scroll */
  dashGroup.position.z = travel % DASH_SPACING;
  const total = BOARD_COUNT * BOARD_SPACING;
  for (let i = 0; i < boards.length; i += 1) {
    boards[i].position.z = ((i * BOARD_SPACING + travel) % total) - (total - 40);
  }

  for (const prop of props) {
    prop.object.position.z = ((prop.base + travel) % PROP_TOTAL) - (PROP_TOTAL - 40);
  }
  for (const lamp of lamps) {
    lamp.object.position.z = ((lamp.base + travel) % PROP_TOTAL) - (PROP_TOTAL - 40);
  }
  sun.position.set(bikeX - 12, 22, 10);
  sun.target.position.set(bikeX, 0, 0);

  /* camera */
  const fast = clamp(kmh / MAX_KMH, 0, 1);
  const ease = 1 - Math.pow(0.0001, dt);
  const roadOff = (a) => (curvy ? trackX(travel + a) - trackX(travel) - bendUniforms.uSlope.value * a : 0);
  let tx;
  let ty;
  let tz;
  let lx;
  let ly;
  let lz;
  if (state === 'menu') {
    menuAngle = performance.now() / 2600;
    tx = Math.sin(menuAngle) * 4.4;
    ty = 1.4;
    tz = Math.cos(menuAngle) * 4.4;
    lx = 0;
    ly = 0.15;
    lz = 0;
  } else if (state === 'ready') {
    const k = clamp(readyT / READY_TIME, 0, 1);
    const e = k * k * (3 - 2 * k);
    const ang = readyStart + (Math.PI * 2 - readyStart) * e;
    const r = 4.4 + 1.0 * e;
    tx = Math.sin(ang) * r;
    ty = 1.4 + 0.65 * e;
    tz = Math.cos(ang) * r;
    lx = 0;
    ly = 0.15 + 0.85 * e;
    lz = -8 * e;
  } else {
    tx = bikeX * 0.72;
    ty = 2.05 + fast * 0.22;
    tz = 5.4 + fast * 1.1;
    lx = bikeX * 0.5 + roadOff(8 + fast * 6) + 0.3 * roadOff(40);
    ly = 1.0;
    lz = -8 - fast * 6;
  }
  camera.position.x += (tx - camera.position.x) * ease;
  camera.position.y += (ty - camera.position.y) * ease;
  camera.position.z += (tz - camera.position.z) * ease;
  look.x += (lx - look.x) * ease;
  look.y += (ly - look.y) * ease;
  look.z += (lz - look.z) * ease;
  camera.lookAt(look);

  const nextFov = 58 + fast * 7;
  if (Math.abs(nextFov - fov) > 0.15) {
    fov = nextFov;
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }

  /* hud */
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
  if (state === 'play' || state === 'crash') {
    const text = kind === 'race' ? `${elapsed.toFixed(1)} ثانیه` : `${Math.floor(travel)} متر`;
    if (text !== hudShown) {
      hudShown = text;
      hudMain.textContent = text;
    }
    if (kind === 'race') {
      hudBarFill.style.width = `${clamp((travel / RACE_LENGTH) * 100, 0, 100)}%`;
      const rank = 1 + racers.filter((r) => r.travel > travel).length;
      const rankText = `رتبه ${rank} از ${racers.length + 1}`;
      if (hudSub.textContent !== rankText) hudSub.textContent = rankText;
    }
  }

  engineSound(inp.gas);
}

/* -------------------------------------------------------------------- size */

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

/* ------------------------------------------------------------------- frame */

let last = performance.now();
let sampledSeconds = 0;
let sampledFrames = 0;
let adapted = false;

showMenu();

renderer.setAnimationLoop(() => {
  const now = performance.now();
  const dt = paused ? 0 : Math.min((now - last) / 1000, 0.05);
  last = now;

  update(dt);
  renderer.render(scene, camera);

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
