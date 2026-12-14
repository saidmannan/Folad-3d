import { readFileSync } from 'node:fs';

/* Robust wheel measurement + a structural profile of the bike, so the split between
 * "steering assembly" and "frame" can be chosen from the model instead of guessed.
 * Local axes: x = length (front at -x), y = up, z = lateral (mirror plane z = 0). */

const glbPath = '/workspace/Folad-3d/public/model-light.glb';
const buffer = readFileSync(glbPath);
const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
let offset = 12, json = null, bin = null;
while (offset < buffer.byteLength) {
  const length = view.getUint32(offset, true);
  const type = view.getUint32(offset + 4, true);
  const start = offset + 8;
  if (type === 0x4e4f534a) json = JSON.parse(buffer.subarray(start, start + length).toString('utf8'));
  if (type === 0x004e4942) bin = buffer.subarray(start, start + length);
  offset = start + length + ((4 - (length % 4)) % 4);
}
const accessor = json.accessors[json.meshes[0].primitives[0].attributes.POSITION];
const bv = json.bufferViews[accessor.bufferView];
const base = (bv.byteOffset || 0) + (accessor.byteOffset || 0);
const stride = bv.byteStride || 12;
const pts = [];
for (let i = 0; i < accessor.count; i++) {
  pts.push([
    bin.readFloatLE(base + i * stride),
    bin.readFloatLE(base + i * stride + 4),
    bin.readFloatLE(base + i * stride + 8),
  ]);
}

function solve3(m, rhs) {
  const a = m.map((row, i) => [...row, rhs[i]]);
  for (let c = 0; c < 3; c++) {
    let piv = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(a[r][c]) > Math.abs(a[piv][c])) piv = r;
    if (Math.abs(a[piv][c]) < 1e-14) return null;
    [a[c], a[piv]] = [a[piv], a[c]];
    for (let r = 0; r < 3; r++) {
      if (r === c) continue;
      const f = a[r][c] / a[c][c];
      for (let k = c; k < 4; k++) a[r][k] -= f * a[c][k];
    }
  }
  return [a[0][3] / a[0][0], a[1][3] / a[1][1], a[2][3] / a[2][2]];
}

function circleFit(points, ia, ib) {
  let n = points.length;
  if (n < 8) return null;
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0, sz = 0;
  for (const p of points) {
    const x = p[ia], y = p[ib], z = x * x + y * y;
    sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
    sxz += x * z; syz += y * z; sz += z;
  }
  const sol = solve3([[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]], [sxz, syz, sz]);
  if (!sol) return null;
  const [A, B, C] = sol;
  const cx = A / 2, cy = B / 2;
  const r2 = C + cx * cx + cy * cy;
  if (!(r2 > 0)) return null;
  return { cx, cy, r: Math.sqrt(r2) };
}

function jacobi(m) {
  const a = m.map((r) => r.slice());
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0;
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 3; q++) off += a[p][q] * a[p][q];
    if (off < 1e-22) break;
    for (let p = 0; p < 3; p++) {
      for (let q = p + 1; q < 3; q++) {
        if (Math.abs(a[p][q]) < 1e-20) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < 3; k++) { const kp = a[k][p], kq = a[k][q]; a[k][p] = c * kp - s * kq; a[k][q] = s * kp + c * kq; }
        for (let k = 0; k < 3; k++) { const pk = a[p][k], qk = a[q][k]; a[p][k] = c * pk - s * qk; a[q][k] = s * pk + c * qk; }
        for (let k = 0; k < 3; k++) { const kp = v[k][p], kq = v[k][q]; v[k][p] = c * kp - s * kq; v[k][q] = s * kp + c * kq; }
      }
    }
  }
  return { values: [a[0][0], a[1][1], a[2][2]], vectors: [0, 1, 2].map((i) => [v[0][i], v[1][i], v[2][i]]) };
}

function measureWheel(lo, hi) {
  const band = pts.filter((p) => p[0] >= lo && p[0] <= hi && Math.abs(p[2]) < 0.22);
  if (band.length < 100) return null;
  let yMin = Infinity;
  for (const p of band) yMin = Math.min(yMin, p[1]);
  const lower = band.filter((p) => p[1] < yMin + 0.30);
  let inliers = lower.length > 80 ? lower : band;
  let fit = null;
  for (let iter = 0; iter < 10; iter++) {
    fit = circleFit(inliers, 0, 1);
    if (!fit) return null;
    const tol = iter < 3 ? 0.012 : 0.006;
    const kept = inliers.filter((p) => Math.abs(Math.hypot(p[0] - fit.cx, p[1] - fit.cy) - fit.r) < tol);
    if (kept.length < 60) break;
    const same = kept.length === inliers.length;
    inliers = kept;
    if (same) break;
  }
  const mean = [0, 0, 0];
  for (const p of inliers) { mean[0] += p[0] / inliers.length; mean[1] += p[1] / inliers.length; mean[2] += p[2] / inliers.length; }
  const cov = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of inliers) {
    const d = [p[0] - mean[0], p[1] - mean[1], p[2] - mean[2]];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) cov[r][c] += d[r] * d[c];
  }
  const { values, vectors } = jacobi(cov);
  let smallest = 0;
  for (let i = 1; i < 3; i++) if (values[i] < values[smallest]) smallest = i;
  let normal = vectors[smallest];
  if (normal[2] < 0) normal = normal.map((x) => -x);
  const nl = Math.hypot(...normal);
  normal = normal.map((x) => x / nl);
  let lowY = Infinity;
  for (const p of inliers) lowY = Math.min(lowY, p[1]);
  const patch = inliers.filter((p) => p[1] < lowY + 0.012);
  const patchZ = patch.reduce((s, p) => s + p[2], 0) / Math.max(1, patch.length);
  return { normal, radius: fit.r, axle: [fit.cx, fit.cy, mean[2]], patchZ, inliers: inliers.length };
}

const front = measureWheel(-0.95, -0.4);
const rear = measureWheel(0.4, 0.95);
const deg = (r) => (r * 180) / Math.PI;
const off = (n) => deg(Math.acos(Math.min(1, Math.abs(n[2]))));
const between = (a, b) => deg(Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))));

console.log('ROBUST WHEEL FITS');
console.log(`  front: axle (${front.axle.map((v) => v.toFixed(4)).join(', ')}) R ${front.radius.toFixed(4)} ` +
  `normal (${front.normal.map((v) => v.toFixed(3)).join(', ')}) offLateral ${off(front.normal).toFixed(2)} deg, inliers ${front.inliers}`);
console.log(`  rear : axle (${rear.axle.map((v) => v.toFixed(4)).join(', ')}) R ${rear.radius.toFixed(4)} ` +
  `normal (${rear.normal.map((v) => v.toFixed(3)).join(', ')}) offLateral ${off(rear.normal).toFixed(2)} deg, inliers ${rear.inliers}`);
console.log(`  angle between wheel planes: ${between(front.normal, rear.normal).toFixed(2)} deg`);
console.log(`  contact patch lateral: front ${(front.patchZ * 1000).toFixed(1)} mm, rear ${(rear.patchZ * 1000).toFixed(1)} mm`);

console.log('\nLENGTH PROFILE (25 mm slices): lateral half-width and height range');
let yMinAll = Infinity, yMaxAll = -Infinity;
for (const p of pts) { yMinAll = Math.min(yMinAll, p[1]); yMaxAll = Math.max(yMaxAll, p[1]); }
for (let l = -0.95; l < 0.95; l += 0.05) {
  const slice = pts.filter((p) => p[0] >= l && p[0] < l + 0.05);
  if (!slice.length) continue;
  let zMin = Infinity, zMax = -Infinity, yMin = Infinity, yMax = -Infinity;
  for (const p of slice) {
    zMin = Math.min(zMin, p[2]); zMax = Math.max(zMax, p[2]);
    yMin = Math.min(yMin, p[1]); yMax = Math.max(yMax, p[1]);
  }
  const bar = '#'.repeat(Math.round((zMax - zMin) * 100));
  console.log(`  x ${l.toFixed(2)}..${(l + 0.05).toFixed(2)}  n=${String(slice.length).padStart(5)}  ` +
    `halfwidth ${((zMax - zMin) / 2 * 1000).toFixed(0).padStart(3)} mm  y ${yMin.toFixed(2)}..${yMax.toFixed(2)}  ${bar}`);
}
console.log(`\noverall y ${yMinAll.toFixed(3)}..${yMaxAll.toFixed(3)}`);
