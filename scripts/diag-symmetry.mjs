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

/* mirrored point cloud of the WHOLE bike (fixed target) */
const target = [];
for (let i = 0; i < count; i++) target.push([P[i*3], P[i*3+1], -P[i*3+2]]);
const CELL = 0.05;
const hash = new Map();
const key = (i,j,k) => `${i},${j},${k}`;
for (const p of target) {
  const k = key(Math.floor(p[0]/CELL), Math.floor(p[1]/CELL), Math.floor(p[2]/CELL));
  let b = hash.get(k); if (!b) hash.set(k, b = []); b.push(p);
}
function nearest(q, cap) {
  const i0 = Math.floor(q[0]/CELL), j0 = Math.floor(q[1]/CELL), k0 = Math.floor(q[2]/CELL);
  let best = cap;
  for (let r = 0; r <= 2; r++) {
    for (let i = i0-r; i <= i0+r; i++) for (let j = j0-r; j <= j0+r; j++) for (let k = k0-r; k <= k0+r; k++) {
      const b = hash.get(key(i,j,k)); if (!b) continue;
      for (const p of b) { const d = Math.hypot(p[0]-q[0], p[1]-q[1], p[2]-q[2]); if (d < best) best = d; }
    }
    if (best < cap) break;
  }
  return best;
}

/* front assembly sample (parts that steer) */
const pts = [];
for (let i = 0; i < count; i++) {
  const x = P[i*3], y = P[i*3+1], z = P[i*3+2];
  if (x < -0.32 || (y > 0.33 && x < -0.05)) pts.push([x,y,z]);
}
const sample = pts.filter((_, i) => i % 4 === 0);
console.log(`front points ${pts.length} (sample ${sample.length}), target ${target.length}`);

function errorOf(rotated, list) {
  let total = 0, capped = 0;
  for (let i = 0; i < list.length; i++) {
    const d = nearest(rotated[i], 0.10);
    if (d >= 0.10) capped++;
    total += Math.min(d, 0.10);
  }
  return { mean: total / list.length, capped: capped / list.length };
}

function rotateList(list, pivot, axis, angle) {
  const c = Math.cos(angle), s = Math.sin(angle);
  const [ux, uy, uz] = axis;
  return list.map(([x,y,z]) => {
    const px = x-pivot[0], py = y-pivot[1], pz = z-pivot[2];
    const cx = uy*pz - uz*py, cy = uz*px - ux*pz, cz = ux*py - uy*px;
    const d = ux*px + uy*py + uz*pz;
    return [pivot[0]+px*c+cx*s+ux*d*(1-c), pivot[1]+py*c+cy*s+uy*d*(1-c), pivot[2]+pz*c+cz*s+uz*d*(1-c)];
  });
}

const baseline = errorOf(pts, pts);
console.log(`as posed: mean ${(baseline.mean*1000).toFixed(1)} mm, unmatched ${(baseline.capped*100).toFixed(0)}%`);

const P0 = [-0.30, 0.381, 0];
let best = { mean: Infinity };
for (const rakeDeg of [5,10,15,20,25,30,35,40,45]) {
  const r = rakeDeg*Math.PI/180;
  const axis = [Math.sin(r), Math.cos(r), 0];
  const perp = [Math.cos(r), -Math.sin(r), 0];
  for (const d of [-0.12,-0.08,-0.04,0,0.04,0.08,0.12]) {
    const pivot = [P0[0]+perp[0]*d, P0[1]+perp[1]*d, 0];
    for (let a = -45; a <= 45; a += 5) {
      const res = errorOf(rotateList(sample, pivot, axis, a*Math.PI/180), sample);
      if (res.mean < best.mean) best = { rakeDeg, d, angle: a, ...res };
    }
  }
}
console.log(`coarse best: rake ${best.rakeDeg} deg, offset ${best.d}, angle ${best.angle} deg -> ${(best.mean*1000).toFixed(1)} mm, unmatched ${(best.capped*100).toFixed(0)}%`);

/* refine */
let fine = { ...best };
for (let rakeDeg = best.rakeDeg-6; rakeDeg <= best.rakeDeg+6; rakeDeg += 1) {
  const r = rakeDeg*Math.PI/180;
  const axis = [Math.sin(r), Math.cos(r), 0];
  const perp = [Math.cos(r), -Math.sin(r), 0];
  for (let d = best.d-0.05; d <= best.d+0.05; d += 0.01) {
    const pivot = [P0[0]+perp[0]*d, P0[1]+perp[1]*d, 0];
    for (let a = best.angle-5; a <= best.angle+5; a += 0.5) {
      const res = errorOf(rotateList(pts, pivot, axis, a*Math.PI/180), pts);
      if (res.mean < fine.mean) fine = { rakeDeg, d, angle: a, ...res };
    }
  }
}
console.log(`fine best:   rake ${fine.rakeDeg} deg, offset ${fine.d.toFixed(2)}, angle ${fine.angle.toFixed(1)} deg -> ${(fine.mean*1000).toFixed(1)} mm, unmatched ${(fine.capped*100).toFixed(0)}%`);

/* verify the winning pose: front wheel plane and contact patch */
const r = fine.rakeDeg*Math.PI/180;
const axis = [Math.sin(r), Math.cos(r), 0];
const perp = [Math.cos(r), -Math.sin(r), 0];
const pivot = [P0[0]+perp[0]*fine.d, P0[1]+perp[1]*fine.d, 0];
const moved = rotateList(pts, pivot, axis, fine.angle*Math.PI/180);
let zlo = Infinity, zhi = -Infinity, ylo = Infinity;
for (const [x,y,z] of moved) { if (z<zlo) zlo=z; if (z>zhi) zhi=z; if (y<ylo) ylo=y; }
console.log(`winning pose: lateral span ${((zhi-zlo)*1000).toFixed(0)} mm centred at ${(((zlo+zhi)/2)*1000).toFixed(0)} mm, lowest y ${ylo.toFixed(3)}`);
console.log(`axis=${axis.map(v=>v.toFixed(3))} pivot=${pivot.map(v=>v.toFixed(3))}`);
