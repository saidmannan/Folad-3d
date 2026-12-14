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
const count = P.length / 3;
const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) { const v = P[i*3+k]; if (v<min[k]) min[k]=v; if (v>max[k]) max[k]=v; }
console.log('bounds', min.map(v=>v.toFixed(3)), max.map(v=>v.toFixed(3)));

/* ---- spatial hash for nearest-neighbour queries ---- */
function makeHash(points, cell) {
  const map = new Map();
  const key = (i,j,k) => `${i},${j},${k}`;
  for (const p of points) {
    const i = Math.floor(p[0]/cell), j = Math.floor(p[1]/cell), k = Math.floor(p[2]/cell);
    const kk = key(i,j,k);
    let bucket = map.get(kk);
    if (!bucket) map.set(kk, bucket = []);
    bucket.push(p);
  }
  return { map, cell, key };
}
function nearestDist(hash, q, cap) {
  const { map, cell, key } = hash;
  const i0 = Math.floor(q[0]/cell), j0 = Math.floor(q[1]/cell), k0 = Math.floor(q[2]/cell);
  let best = cap;
  for (let r = 0; r <= 2; r++) {
    for (let i = i0-r; i <= i0+r; i++) for (let j = j0-r; j <= j0+r; j++) for (let k = k0-r; k <= k0+r; k++) {
      const bucket = map.get(key(i,j,k));
      if (!bucket) continue;
      for (const p of bucket) {
        const d = Math.hypot(p[0]-q[0], p[1]-q[1], p[2]-q[2]);
        if (d < best) best = d;
      }
    }
    if (best < cap) break;
  }
  return best;
}

/* ---- rotation about a raked steering axis through a pivot ---- */
function rotate(pts, pivot, axis, angle) {
  const c = Math.cos(angle), s = Math.sin(angle);
  const [ux, uy, uz] = axis;
  return pts.map(([x,y,z]) => {
    const px = x-pivot[0], py = y-pivot[1], pz = z-pivot[2];
    const cx = uy*pz - uz*py, cy = uz*px - ux*pz, cz = ux*py - uy*px;
    const d = ux*px + uy*py + uz*pz;
    return [pivot[0] + px*c + cx*s + ux*d*(1-c),
            pivot[1] + py*c + cy*s + uy*d*(1-c),
            pivot[2] + pz*c + cz*s + uz*d*(1-c)];
  });
}

/* ---- front assembly sample: fork, wheel, fender, headlight + handlebar cluster ---- */
const neckX = -0.30;
const frontPts = [];
for (let i = 0; i < count; i += 3) {
  const x = P[i*3], y = P[i*3+1], z = P[i*3+2];
  if (x < neckX || (y > 0.30 && x < -0.02)) frontPts.push([x,y,z]);
}
console.log('front sample points:', frontPts.length);

function symmetryError(pts) {
  const hash = makeHash(pts, 0.04);
  let total = 0, capped = 0;
  for (const p of pts) {
    const d = nearestDist(hash, [p[0], p[1], -p[2]], 0.12);
    if (d >= 0.12) capped++;
    total += Math.min(d, 0.12);
  }
  return { mean: total / pts.length, capped: capped / pts.length };
}

const base = symmetryError(frontPts);
console.log(`front assembly symmetry error as posed: mean ${(base.mean*1000).toFixed(1)} mm, ${(base.capped*100).toFixed(0)}% unmatched`);

const pivot = [neckX, 0.381, 0];
console.log('\n  rake |  best angle | mean err (mm) | unmatched %');
for (const rakeDeg of [30, 35, 40, 45, 50, 55, 60]) {
  const r = rakeDeg * Math.PI/180;
  const axis = [Math.sin(r), Math.cos(r), 0];   // raked back toward +x? sign swept by angle
  let best = { angle: 0, mean: Infinity, capped: 1 };
  for (let a = -45; a <= 45; a += 3) {
    const res = symmetryError(rotate(frontPts, pivot, axis, a*Math.PI/180));
    if (res.mean < best.mean) best = { angle: a, ...res };
  }
  console.log(`${String(rakeDeg).padStart(6)} | ${String(best.angle).padStart(11)} | ${(best.mean*1000).toFixed(1).padStart(13)} | ${(best.capped*100).toFixed(0)}`);
}
