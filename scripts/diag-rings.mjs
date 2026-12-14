import { readFileSync } from 'node:fs';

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
const prim = json.meshes[0].primitives[0];
function readAccessor(index) {
  const acc = json.accessors[index];
  const bv = json.bufferViews[acc.bufferView];
  const comps = { SCALAR: 1, VEC3: 3 }[acc.type];
  const Type = { 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }[acc.componentType];
  const start = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const total = acc.count * comps;
  const copy = new Type(total);
  new Uint8Array(copy.buffer).set(bin.subarray(start, start + total * Type.BYTES_PER_ELEMENT));
  return copy;
}
const P = readAccessor(prim.attributes.POSITION);
const I = readAccessor(prim.indices);
const count = P.length / 3;
const triCount = I.length / 3;

/* weld vertices by position so triangle connectivity is real */
const weldKey = new Map();
const weld = new Int32Array(count);
for (let i = 0; i < count; i++) {
  const k = `${P[i*3].toFixed(5)},${P[i*3+1].toFixed(5)},${P[i*3+2].toFixed(5)}`;
  let id = weldKey.get(k);
  if (id === undefined) weldKey.set(k, id = weldKey.size);
  weld[i] = id;
}
const nWeld = weldKey.size;
const parent = new Int32Array(nWeld);
for (let i = 0; i < nWeld; i++) parent[i] = i;
function find(x) { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; }
function union(a, b) { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; }
for (let t = 0; t < triCount; t++) {
  const a = weld[I[t*3]], b = weld[I[t*3+1]], c = weld[I[t*3+2]];
  union(a, b); union(b, c);
}
const groups = new Map();
for (let i = 0; i < count; i++) {
  const r = find(weld[i]);
  let g = groups.get(r);
  if (!g) groups.set(r, g = []);
  g.push(i);
}
console.log(`welded ${nWeld} verts, ${groups.size} components`);

/* 3x3 symmetric eigen (Jacobi) */
function eigen3(m) {
  let a = m.map(r => r.slice());
  const v = [[1,0,0],[0,1,0],[0,0,1]];
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0;
    for (let p = 0; p < 3; p++) for (let q = p+1; q < 3; q++) off += a[p][q]*a[p][q];
    if (off < 1e-22) break;
    for (let p = 0; p < 3; p++) for (let q = p+1; q < 3; q++) {
      if (Math.abs(a[p][q]) < 1e-20) continue;
      const theta = (a[q][q] - a[p][p]) / (2*a[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta*theta + 1));
      const c = 1/Math.sqrt(t*t + 1), s = t*c;
      for (let k = 0; k < 3; k++) {
        const akp = a[k][p], akq = a[k][q];
        a[k][p] = c*akp - s*akq; a[k][q] = s*akp + c*akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p][k], aqk = a[q][k];
        a[p][k] = c*apk - s*aqk; a[q][k] = s*apk + c*aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k][p], vkq = v[k][q];
        v[k][p] = c*vkp - s*vkq; v[k][q] = s*vkp + c*vkq;
      }
    }
  }
  const idx = [0,1,2].sort((x,y) => a[y][y] - a[x][x]);
  return idx.map(i => ({ value: a[i][i], vec: [v[0][i], v[1][i], v[2][i]] }));
}

const rings = [];
for (const [id, list] of groups) {
  if (list.length < 400) continue;
  const c = [0,0,0];
  for (const i of list) { c[0]+=P[i*3]; c[1]+=P[i*3+1]; c[2]+=P[i*3+2]; }
  c[0]/=list.length; c[1]/=list.length; c[2]/=list.length;
  const m = [[0,0,0],[0,0,0],[0,0,0]];
  for (const i of list) {
    const d = [P[i*3]-c[0], P[i*3+1]-c[1], P[i*3+2]-c[2]];
    for (let r = 0; r < 3; r++) for (let s = 0; s < 3; s++) m[r][s] += d[r]*d[s];
  }
  for (let r = 0; r < 3; r++) for (let s = 0; s < 3; s++) m[r][s] /= list.length;
  const e = eigen3(m);
  const [l1, l2, l3] = e.map(x => Math.max(x.value, 0));
  if (l2 <= 1e-12) continue;
  const flat = l3 / l2;
  const round = l2 / l1;
  if (flat > 0.30 || round < 0.45) continue;
  const normal = e[2].vec;
  const rad = Math.sqrt(l1);
  rings.push({ id, n: list.length, c, normal, rad, flat, round, l1, l2, l3 });
}
rings.sort((a, b) => b.n - a.n);
console.log('\nring-like components (tyre / rim candidates):');
for (const r of rings.slice(0, 12)) {
  const ax = Math.abs(r.normal[0]), ay = Math.abs(r.normal[1]), az = Math.abs(r.normal[2]);
  const offLat = Math.acos(Math.min(1, az)) * 180/Math.PI;
  console.log(`  pts ${String(r.n).padStart(5)}  centre (${r.c.map(v=>v.toFixed(3)).join(', ')})  radius ${r.rad.toFixed(3)}  flat ${r.flat.toFixed(3)} round ${r.round.toFixed(2)}  normal (${r.normal.map(v=>v.toFixed(3)).join(', ')})  offLateral ${offLat.toFixed(1)} deg`);
}
