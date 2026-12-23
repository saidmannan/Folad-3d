import { readFileSync } from 'node:fs';

/*
 * Part-level view of the asset: weld coincident vertices, split into connected
 * components and list the big ones with their centroid, bounding box and (for
 * ring-like parts such as tyres) the plane normal from a PCA fit.
 *
 * Local axes: x = length (front at -x), y = up, z = lateral (mirror plane z = 0).
 */

const glbPath = '/workspace/Folad-3d/public/model-light.glb';
const buffer = readFileSync(glbPath);
const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
let offset = 12, json = null, bin = null;
while (offset < buffer.byteLength) {
  const length = view.getUint32(offset, true);
  const type = view.getUint32(offset + 4, true);
  const start = offset + 8;
  if (type === 0x4e4f534a) json = JSON.parse(buffer.slice(start, start + length).toString('utf8'));
  else if (type === 0x004e4942) bin = buffer.slice(start, start + length);
  offset = start + length;
}
const primitive = json.meshes[0].primitives[0];
const readAccessor = (index) => {
  const accessor = json.accessors[index];
  const viewDef = json.bufferViews[accessor.bufferView];
  const stride = viewDef.byteStride || 12;
  const base = (viewDef.byteOffset || 0) + (accessor.byteOffset || 0);
  const out = new Float32Array(accessor.count * 3);
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  for (let i = 0; i < accessor.count; i += 1) {
    out[i * 3] = dv.getFloat32(base + i * stride, true);
    out[i * 3 + 1] = dv.getFloat32(base + i * stride + 4, true);
    out[i * 3 + 2] = dv.getFloat32(base + i * stride + 8, true);
  }
  return out;
};
const positions = readAccessor(primitive.attributes.POSITION);
const indexAccessor = json.accessors[primitive.indices];
const indexView = json.bufferViews[indexAccessor.bufferView];
const indexDv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
const idxBase = (indexView.byteOffset || 0) + (indexAccessor.byteOffset || 0);
const index = new Uint32Array(indexAccessor.count);
for (let i = 0; i < indexAccessor.count; i += 1) {
  index[i] = indexAccessor.componentType === 5125 ? indexDv.getUint32(idxBase + i * 4, true)
    : indexAccessor.componentType === 5123 ? indexDv.getUint16(idxBase + i * 2, true)
    : indexDv.getUint8(idxBase + i);
}

/* weld coincident vertices so connectivity reflects the surface, not the vertex split */
const key = (x, y, z) => `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
const weld = new Map();
const rep = new Uint32Array(positions.length / 3);
for (let i = 0; i < rep.length; i += 1) {
  const k = key(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
  if (!weld.has(k)) weld.set(k, i);
  rep[i] = weld.get(k);
}
const parent = new Uint32Array(positions.length / 3);
for (let i = 0; i < parent.length; i += 1) parent[i] = i;
const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };
for (let t = 0; t < index.length; t += 3) {
  union(rep[index[t]], rep[index[t + 1]]);
  union(rep[index[t]], rep[index[t + 2]]);
}

const groups = new Map();
for (let i = 0; i < rep.length; i += 1) {
  const root = find(rep[i]);
  if (!groups.has(root)) groups.set(root, []);
  groups.get(root).push(i);
}

const parts = [...groups.values()].map((verts) => {
  let cx = 0, cy = 0, cz = 0;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const i of verts) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    cx += x; cy += y; cz += z;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const n = verts.length;
  /* PCA of the component */
  const cov = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  cx /= n; cy /= n; cz /= n;
  for (const i of verts) {
    const dx = positions[i * 3] - cx, dy = positions[i * 3 + 1] - cy, dz = positions[i * 3 + 2] - cz;
    cov[0] += dx * dx; cov[1] += dx * dy; cov[2] += dx * dz;
    cov[4] += dy * dy; cov[5] += dy * dz; cov[8] += dz * dz;
  }
  cov[3] = cov[1]; cov[6] = cov[2]; cov[7] = cov[5];
  for (let k = 0; k < 9; k += 1) cov[k] /= n;
  /* Jacobi eigen decomposition (3x3, symmetric) */
  const m = [cov.slice(0, 3), cov.slice(3, 6), cov.slice(6, 9)];
  const vecs = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 24; sweep += 1) {
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(m[p][q]) < 1e-14) continue;
      const theta = 0.5 * Math.atan2(2 * m[p][q], m[q][q] - m[p][p]);
      const c = Math.cos(theta), s = Math.sin(theta);
      for (let k = 0; k < 3; k += 1) {
        const mp = m[k][p], mq = m[k][q];
        m[k][p] = c * mp - s * mq; m[k][q] = s * mp + c * mq;
      }
      for (let k = 0; k < 3; k += 1) {
        const mp = m[p][k], mq = m[q][k];
        m[p][k] = c * mp - s * mq; m[q][k] = s * mp + c * mq;
      }
      for (let k = 0; k < 3; k += 1) {
        const vp = vecs[k][p], vq = vecs[k][q];
        vecs[k][p] = c * vp - s * vq; vecs[k][q] = s * vp + c * vq;
      }
    }
  }
  const evals = [m[0][0], m[1][1], m[2][2]];
  let minIdx = 0;
  for (let k = 1; k < 3; k += 1) if (evals[k] < evals[minIdx]) minIdx = k;
  let nx = vecs[0][minIdx], ny = vecs[1][minIdx], nz = vecs[2][minIdx];
  const len = Math.hypot(nx, ny, nz) || 1;
  nx /= len; ny /= len; nz /= len;
  if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
  return {
    n, cx, cy, cz,
    minX, maxX, minY, maxY, minZ, maxZ,
    evals: evals.map((v) => v / Math.max(evals[0], evals[1], evals[2], 1e-12)),
    normal: [nx, ny, nz],
  };
});

parts.sort((a, b) => b.n - a.n);
console.log(`components: ${parts.length}`);
console.log('idx  verts   centroid (x,y,z)          bbox x                bbox y               bbox z              offLat  evals');
parts.slice(0, 70).forEach((p, i) => {
  const offLat = Math.acos(Math.min(1, Math.abs(p.normal[2]))) * 180 / Math.PI;
  console.log(
    `${String(i).padStart(3)} ${String(p.n).padStart(6)}  ` +
    `${p.cx.toFixed(3).padStart(7)} ${p.cy.toFixed(3).padStart(7)} ${p.cz.toFixed(3).padStart(7)}   ` +
    `${p.minX.toFixed(2).padStart(6)}..${p.maxX.toFixed(2).padStart(6)}   ` +
    `${p.minY.toFixed(2).padStart(6)}..${p.maxY.toFixed(2).padStart(6)}   ` +
    `${p.minZ.toFixed(2).padStart(6)}..${p.maxZ.toFixed(2).padStart(6)}   ` +
    `${offLat.toFixed(1).padStart(6)}  ${p.evals.map((v) => v.toFixed(3)).join('/')}`
  );
});
