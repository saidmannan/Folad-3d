/**
 * Verifies the front-assembly straightening against the real asset.
 *
 * Loads public/model-light.glb, runs the exact module the game uses
 * (src/game/frontend-align.js) and asserts:
 *   1. the front wheel's plane is brought onto the bike's lateral axis,
 *   2. the front tyre's contact patch ends up centred on the centreline,
 *   3. the frame / rear half of the bike is bit-identical (nothing was distorted).
 *
 * Run with: node scripts/check-alignment.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { straightenFrontEnd } from '../src/game/frontend-align.js';

const here = dirname(fileURLToPath(import.meta.url));
const glbPath = join(here, '..', 'public', 'model-light.glb');

function parseGlb(buffer) {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67) throw new Error('not a GLB file');
  let offset = 12;
  let json = null;
  let bin = null;
  while (offset < buffer.byteLength) {
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (type === 0x4e4f534a) json = JSON.parse(buffer.subarray(start, start + length).toString('utf8'));
    if (type === 0x004e4942) bin = buffer.subarray(start, start + length);
    offset = start + length + ((4 - (length % 4)) % 4);
  }
  if (!json || !bin) throw new Error('GLB is missing its JSON or BIN chunk');
  return { json, bin };
}

function readAccessor(gltf, bin, index) {
  const accessor = gltf.accessors[index];
  const bufferView = gltf.bufferViews[accessor.bufferView];
  const components = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[accessor.type];
  const Type = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }[accessor.componentType];
  const start = (bufferView.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const total = accessor.count * components;
  const bytes = bin.subarray(start, start + total * Type.BYTES_PER_ELEMENT);
  const copy = new Type(total);
  new Uint8Array(copy.buffer).set(bytes);
  return copy;
}

function discNormal(positions, list) {
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const i of list) {
    cx += positions[i * 3];
    cy += positions[i * 3 + 1];
    cz += positions[i * 3 + 2];
  }
  cx /= list.length;
  cy /= list.length;
  cz /= list.length;
  let xx = 0;
  let xy = 0;
  let xz = 0;
  let yy = 0;
  let yz = 0;
  let zz = 0;
  for (const i of list) {
    const dx = positions[i * 3] - cx;
    const dy = positions[i * 3 + 1] - cy;
    const dz = positions[i * 3 + 2] - cz;
    xx += dx * dx;
    xy += dx * dy;
    xz += dx * dz;
    yy += dy * dy;
    yz += dy * dz;
    zz += dz * dz;
  }
  const m = [
    [xx / list.length, xy / list.length, xz / list.length],
    [xy / list.length, yy / list.length, yz / list.length],
    [xz / list.length, yz / list.length, zz / list.length],
  ];
  // Power iteration on (trace*I - M) converges on the smallest eigenvector.
  const trace = m[0][0] + m[1][1] + m[2][2];
  const shifted = [
    [trace - m[0][0], -m[0][1], -m[0][2]],
    [-m[1][0], trace - m[1][1], -m[1][2]],
    [-m[2][0], -m[2][1], trace - m[2][2]],
  ];
  let v = [1, 0.3, 0.7];
  for (let step = 0; step < 400; step += 1) {
    const next = [
      shifted[0][0] * v[0] + shifted[0][1] * v[1] + shifted[0][2] * v[2],
      shifted[1][0] * v[0] + shifted[1][1] * v[1] + shifted[1][2] * v[2],
      shifted[2][0] * v[0] + shifted[2][1] * v[1] + shifted[2][2] * v[2],
    ];
    const length = Math.hypot(next[0], next[1], next[2]) || 1;
    v = [next[0] / length, next[1] / length, next[2] / length];
  }
  return v;
}

function bounds(positions) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length / 3; i += 1) {
    for (let k = 0; k < 3; k += 1) {
      const value = positions[i * 3 + k];
      if (value < min[k]) min[k] = value;
      if (value > max[k]) max[k] = value;
    }
  }
  return { min, max };
}

/** Local-space convention of this asset: x = length, y = up, z = lateral (width). */
const LAT = 2;
const UP = 1;
const LEN = 0;

const buffer = readFileSync(glbPath);
const { json, bin } = parseGlb(buffer);
const primitive = json.meshes[0].primitives[0];
const positions = readAccessor(json, bin, primitive.attributes.POSITION);
const normals = readAccessor(json, bin, primitive.attributes.NORMAL);
const indices = readAccessor(json, bin, primitive.indices);

const { min, max } = bounds(positions);
const frontLimit = min[LEN] + (max[LEN] - min[LEN]) * 0.28;
const rearLimit = max[LEN] - (max[LEN] - min[LEN]) * 0.28;
const bottomLimit = min[UP] + (max[UP] - min[UP]) * 0.23;

const frontList = [];
const rearList = [];
for (let i = 0; i < positions.length / 3; i += 1) {
  if (positions[i * 3 + UP] > bottomLimit) continue;
  if (Math.abs(positions[i * 3 + LAT]) > 0.18) continue;
  if (positions[i * 3 + LEN] < frontLimit) frontList.push(i);
  else if (positions[i * 3 + LEN] > rearLimit) rearList.push(i);
}

const lateralDeviation = (n) => (Math.acos(Math.min(1, Math.abs(n[LAT]))) * 180) / Math.PI;
const patchOf = (list) => {
  let lo = Infinity;
  let hi = -Infinity;
  for (const i of list) {
    const z = positions[i * 3 + LAT];
    if (z < lo) lo = z;
    if (z > hi) hi = z;
  }
  return { lo, hi, centre: (lo + hi) / 2, width: hi - lo };
};

const frontBefore = discNormal(positions, frontList);
const rearNormal = discNormal(positions, rearList);
const frontPatchBefore = patchOf(frontList);

// Vertices that must not move: everything in the rear half of the bike.
const rearSnapshot = [];
for (let i = 0; i < positions.length / 3; i += 1) {
  if (positions[i * 3 + LEN] > (min[LEN] + max[LEN]) / 2) rearSnapshot.push(i, positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
}

const report = straightenFrontEnd(positions, normals, indices);

const frontAfter = discNormal(positions, frontList);
const frontPatchAfter = patchOf(frontList);
const rearNormalAfter = discNormal(positions, rearList);

let rearMoved = 0;
for (let i = 0; i < rearSnapshot.length; i += 4) {
  const vertex = rearSnapshot[i];
  if (
    positions[vertex * 3] !== rearSnapshot[i + 1]
    || positions[vertex * 3 + 1] !== rearSnapshot[i + 2]
    || positions[vertex * 3 + 2] !== rearSnapshot[i + 3]
  ) rearMoved += 1;
}

const failures = [];
if (!report.applied) failures.push(`alignment did not run: ${report.reason}`);
if (report.applied && !(report.residualDeg < 3)) failures.push(`front wheel still ${report.residualDeg.toFixed(1)} deg off after correction`);
if (!(lateralDeviation(frontAfter) < 3)) failures.push(`front wheel plane ${lateralDeviation(frontAfter).toFixed(1)} deg off the lateral axis`);
if (!(Math.abs(frontPatchAfter.centre) < 0.03)) failures.push(`front contact patch off centre by ${frontPatchAfter.centre.toFixed(3)} m`);
if (!(Math.abs(frontPatchAfter.width - frontPatchBefore.width) < 0.05)) failures.push(`front tyre width changed ${frontPatchBefore.width.toFixed(3)} -> ${frontPatchAfter.width.toFixed(3)} m`);
if (rearMoved !== 0) failures.push(`${rearMoved} rear-half vertices moved`);
if (!(Math.abs(lateralDeviation(rearNormalAfter) - lateralDeviation(rearNormal)) < 0.01)) failures.push('rear wheel was rotated');

const deg = (v) => v.toFixed(2);
console.log('model:', glbPath);
console.log(`vertices: ${positions.length / 3}, triangles: ${indices.length / 3}`);
console.log(`rear wheel plane:  ${deg(lateralDeviation(rearNormal))} deg off lateral axis (reference)`);
console.log(`front wheel plane: ${deg(lateralDeviation(frontBefore))} deg before -> ${deg(lateralDeviation(frontAfter))} deg after`);
console.log(`front contact patch: centre ${deg(frontPatchBefore.centre * 1000)} mm -> ${deg(frontPatchAfter.centre * 1000)} mm, width ${deg(frontPatchBefore.width * 1000)} -> ${deg(frontPatchAfter.width * 1000)} mm`);
if (report.applied) {
  console.log(`correction: ${deg(report.correctionDeg)} deg about axis [${report.axis.map((v) => v.toFixed(3)).join(', ')}], pivot [${report.pivot.map((v) => v.toFixed(3)).join(', ')}]`);
  console.log(`moved: ${report.movedComponents}/${report.totalComponents} parts (${report.movedVertices} vertices), front end at ${report.frontEnd} length end`);
}
console.log(`rear-half vertices moved: ${rearMoved}`);

if (failures.length) {
  console.error('\nFAIL');
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}
console.log('\nPASS: front wheel is parallel to the lateral axis and centred; frame and rear wheel untouched.');
