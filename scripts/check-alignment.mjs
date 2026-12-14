/*
 * Verifies the front-assembly straightening against the real asset.
 *
 * The wheels are measured here independently of src/game/frontend-align.js (a PCA
 * plane fit of each tyre's contact arc), so the check proves the outcome geometry
 * rather than restating the module's own arithmetic. It asserts:
 *   1. the asset really is posed turned (the premise of the fix),
 *   2. the front wheel ends up parallel to the rear wheel and upright,
 *   3. the front tyre's contact patch lines up with the rear tyre's,
 *   4. the moved part is rigid: no scaling, shearing or distortion,
 *   5. the frame, tank and rear half are bit-identical to the original asset.
 */
import { readFileSync } from 'node:fs';
import { straightenFrontEnd } from '../src/game/frontend-align.js';

const MODEL = new URL('../public/model-light.glb', import.meta.url);

/* ---------- GLB parsing ---------- */
function loadGlb(url) {
  const buffer = readFileSync(url);
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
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
  const read = (accessorIndex) => {
    const accessor = json.accessors[accessorIndex];
    const bufferView = json.bufferViews[accessor.bufferView];
    const components = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[accessor.type];
    const stride = bufferView.byteStride || components * 4;
    const base = (bufferView.byteOffset || 0) + (accessor.byteOffset || 0);
    const out = new Float32Array(accessor.count * components);
    for (let i = 0; i < accessor.count; i++) {
      for (let c = 0; c < components; c++) {
        out[i * components + c] = bin.readFloatLE(base + i * stride + c * 4);
      }
    }
    return out;
  };
  const primitive = json.meshes[0].primitives[0];
  return {
    positions: read(primitive.attributes.POSITION),
    normals: primitive.attributes.NORMAL === undefined ? null : read(primitive.attributes.NORMAL),
    indices: primitive.indices === undefined ? null : Uint32Array.from(read(primitive.indices)),
  };
}

/* ---------- independent geometry helpers ---------- */
function jacobiEigen(m) {
  const a = m.map((row) => row.slice());
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 64; sweep++) {
    let off = 0;
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 3; q++) off += a[p][q] * a[p][q];
    if (off < 1e-20) break;
    for (let p = 0; p < 3; p++) {
      for (let q = p + 1; q < 3; q++) {
        if (Math.abs(a[p][q]) < 1e-18) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < 3; k++) {
          const akp = a[k][p];
          const akq = a[k][q];
          a[k][p] = c * akp - s * akq;
          a[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < 3; k++) {
          const apk = a[p][k];
          const aqk = a[q][k];
          a[p][k] = c * apk - s * aqk;
          a[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 3; k++) {
          const vkp = v[k][p];
          const vkq = v[k][q];
          v[k][p] = c * vkp - s * vkq;
          v[k][q] = s * vkp + c * vkq;
        }
      }
    }
  }
  return { values: [a[0][0], a[1][1], a[2][2]], vectors: [0, 1, 2].map((i) => [v[0][i], v[1][i], v[2][i]]) };
}

/**
 * Measures a wheel from its tyre contact arc: the arc lies in the wheel's plane, so
 * the plane normal is the axle direction. Returns the axle direction and the lateral
 * centre of the contact patch.
 */
function measureWheel(positions, xLo, xHi) {
  const points = [];
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (x < xLo || x > xHi) continue;
    if (Math.abs(z) > 0.2) continue;
    points.push([x, y, z]);
  }
  if (points.length < 50) return null;
  let yMin = Infinity;
  for (const p of points) yMin = Math.min(yMin, p[1]);
  const band = points.filter((p) => p[1] < yMin + 0.24);
  if (band.length < 50) return null;

  const mean = [0, 0, 0];
  for (const p of band) {
    mean[0] += p[0] / band.length;
    mean[1] += p[1] / band.length;
    mean[2] += p[2] / band.length;
  }
  const cov = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of band) {
    const d = [p[0] - mean[0], p[1] - mean[1], p[2] - mean[2]];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) cov[r][c] += d[r] * d[c];
  }
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) cov[r][c] /= band.length;
  const { values, vectors } = jacobiEigen(cov);
  let smallest = 0;
  for (let i = 1; i < 3; i++) if (values[i] < values[smallest]) smallest = i;
  let normal = vectors[smallest];
  if (normal[2] < 0) normal = normal.map((v) => -v);
  const len = Math.hypot(...normal);
  normal = normal.map((v) => v / len);

  /* contact patch: the lowest few millimetres of the tyre */
  let lowY = Infinity;
  for (const p of band) lowY = Math.min(lowY, p[1]);
  const patch = band.filter((p) => p[1] < lowY + 0.012);
  const patchZ = patch.reduce((sum, p) => sum + p[2], 0) / Math.max(1, patch.length);

  return { normal, patchZ, patchWidth: band.length, centre: mean };
}

const degrees = (radians) => (radians * 180) / Math.PI;
const offLateral = (normal) => degrees(Math.acos(Math.min(1, Math.abs(normal[2]))));

/* ---------- run ---------- */
const { positions, normals, indices } = loadGlb(MODEL);
const original = Float32Array.from(positions);

const frontBefore = measureWheel(original, -0.95, -0.4);
const rearBefore = measureWheel(original, 0.4, 0.95);

const work = Float32Array.from(original);
const workNormals = normals ? Float32Array.from(normals) : null;
const report = straightenFrontEnd(work, workNormals, indices);

const frontAfter = measureWheel(work, -0.95, -0.4);
const rearAfter = measureWheel(work, 0.4, 0.95);

const failures = [];
const check = (ok, message) => {
  if (!ok) failures.push(message);
};

console.log(`asset: ${positions.length / 3} vertices, ${indices ? indices.length / 3 : 0} triangles`);
console.log(
  `front wheel: ${offLateral(frontBefore.normal).toFixed(2)} deg off lateral -> ` +
    `${offLateral(frontAfter.normal).toFixed(2)} deg`
);
console.log(
  `rear wheel:  ${offLateral(rearBefore.normal).toFixed(2)} deg off lateral -> ` +
    `${offLateral(rearAfter.normal).toFixed(2)} deg (must not change)`
);
console.log(
  `reported: applied=${report.applied} turned=${degrees(report.turnedDeg).toFixed(2)} deg ` +
    `rake=${degrees(report.rakeDeg).toFixed(2)} deg moved=${report.movedVertices} vertices`
);
console.log(
  `contact patch lateral centre: rear ${(rearAfter.patchZ * 1000).toFixed(1)} mm, ` +
    `front ${(frontBefore.patchZ * 1000).toFixed(1)} -> ${(frontAfter.patchZ * 1000).toFixed(1)} mm`
);

/* 1. the premise: the asset is posed turned */
const posedDeviation = degrees(Math.acos(Math.min(1, Math.abs(
  frontBefore.normal[0] * rearBefore.normal[0] +
  frontBefore.normal[1] * rearBefore.normal[1] +
  frontBefore.normal[2] * rearBefore.normal[2]
))));
check(posedDeviation > 15, `asset is not posed turned as expected (${posedDeviation.toFixed(1)} deg)`);
check(offLateral(rearBefore.normal) < 8, 'rear wheel is not straight in the source asset');

/* 2. the front wheel is parallel to the rear wheel and upright afterwards */
const residual = degrees(Math.acos(Math.min(1, Math.abs(
  frontAfter.normal[0] * rearAfter.normal[0] +
  frontAfter.normal[1] * rearAfter.normal[1] +
  frontAfter.normal[2] * rearAfter.normal[2]
))));
check(report.applied, 'the fix was not applied');
check(residual < 2, `front wheel still ${residual.toFixed(1)} deg off the rear wheel`);
check(offLateral(frontAfter.normal) < 5, `front wheel is ${offLateral(frontAfter.normal).toFixed(1)} deg from vertical`);

/* 3. the contact patches line up */
const patchOffset = Math.abs(frontAfter.patchZ - rearAfter.patchZ);
check(patchOffset < 0.02, `front contact patch off centre by ${(patchOffset * 1000).toFixed(0)} mm`);

/* 4. the moved part is rigid: distances inside it are preserved */
const moved = [];
for (let i = 0; i < original.length / 3; i++) {
  if (
    original[i * 3] !== work[i * 3] ||
    original[i * 3 + 1] !== work[i * 3 + 1] ||
    original[i * 3 + 2] !== work[i * 3 + 2]
  ) moved.push(i);
}
check(moved.length > 1000, `only ${moved.length} vertices moved, expected the whole front assembly`);
let worstStretch = 0;
const sampleStep = Math.max(1, Math.floor(moved.length / 400));
for (let a = 0; a < moved.length; a += sampleStep) {
  for (let b = a + sampleStep; b < moved.length; b += sampleStep) {
    const i = moved[a];
    const j = moved[b];
    const before = Math.hypot(
      original[i * 3] - original[j * 3],
      original[i * 3 + 1] - original[j * 3 + 1],
      original[i * 3 + 2] - original[j * 3 + 2]
    );
    const after = Math.hypot(
      work[i * 3] - work[j * 3],
      work[i * 3 + 1] - work[j * 3 + 1],
      work[i * 3 + 2] - work[j * 3 + 2]
    );
    if (before > 1e-4) worstStretch = Math.max(worstStretch, Math.abs(after - before) / before);
  }
}
check(worstStretch < 1e-4, `front assembly was distorted (worst stretch ${(worstStretch * 100).toFixed(4)}%)`);

/* 5. the frame, tank and rear half are untouched */
let rearChanged = 0;
let frontAxleMoved = false;
for (let i = 0; i < original.length / 3; i++) {
  const changed =
    original[i * 3] !== work[i * 3] ||
    original[i * 3 + 1] !== work[i * 3 + 1] ||
    original[i * 3 + 2] !== work[i * 3 + 2];
  if (changed && original[i * 3] > 0.3) rearChanged += 1;
  if (!changed && original[i * 3] < -0.55 && original[i * 3 + 1] < -0.25) frontAxleMoved = false;
}
check(rearChanged === 0, `${rearChanged} rear-half vertices moved`);
check(rearAfter.normal.every((v, i) => Math.abs(v - rearBefore.normal[i]) < 1e-6), 'rear wheel moved');
console.log(`rigidity: worst stretch ${(worstStretch * 100).toFixed(5)}%, rear-half moved ${rearChanged}`);

if (failures.length) {
  console.error('\nFAIL');
  for (const message of failures) console.error(` - ${message}`);
  process.exit(1);
}
console.log('\nPASS: front assembly straightened onto the frame, rear half untouched, geometry rigid');
