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

/* fixed target: occupancy of the whole bike mirrored about z = 0 */
const CELL = 0.025;
const occ = new Set();
const ck = (i,j,k) => i * 1000000 + j * 1000 + k;
for (let i = 0; i < count; i++) {
  const x = P[i*3], y = P[i*3+1], z = -P[i*3+2];
  occ.add(ck(Math.floor(x/CELL), Math.floor(y/CELL), Math.floor(z/CELL)));
}

/* front assembly sample: parts that steer */
const pts = [];
for (let i = 0; i < count; i++) {
  const x = P[i*3], y = P[i*3+1], z = P[i*3+2];
  if (x < -0.32 || (y > 0.33 && x < -0.05)) pts.push([x,y,z]);
}
const sample = pts.filter((_, i) => i % 6 === 0);
console.log(`front points ${pts.length} (sample ${sample.length}); occupancy cells ${occ.size}`);

function missRate(list) {
  let miss = 0;
  for (const [x,y,z] of list) {
    if (!occ.has(ck(Math.floor(x/CELL), Math.floor(y/CELL), Math.floor(z/CELL)))) miss++;
  }
  return miss / list.length;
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
const P0 = [-0.30, 0.381, 0];
console.log(`as posed: miss ${(missRate(pts)*100).toFixed(1)}%`);

let best = { miss: 1 };
for (const rakeDeg of [0,10,20,25,30,35,40,45,50,60]) {
  const r = rakeDeg*Math.PI/180;
  const axis = [Math.sin(r), Math.cos(r), 0];
  for (let a = -90; a <= 90; a += 2.5) {
    const miss = missRate(rotateList(sample, P0, axis, a*Math.PI/180));
    if (miss < best.miss) best = { rakeDeg, angle: a, miss };
  }
}
console.log(`coarse best: rake ${best.rakeDeg} deg, angle ${best.angle} deg, miss ${(best.miss*100).toFixed(1)}%`);

/* fine: rake + angle + pivot offset, full point set */
function pivotFor(rakeDeg, d) {
  const r = rakeDeg*Math.PI/180;
  return [P0[0] + Math.cos(r)*d, P0[1] - Math.sin(r)*d, 0];
}
let fine = { miss: 1 };
for (let rakeDeg = best.rakeDeg-8; rakeDeg <= best.rakeDeg+8; rakeDeg += 1) {
  const r = rakeDeg*Math.PI/180;
  const axis = [Math.sin(r), Math.cos(r), 0];
  for (let d = -0.10; d <= 0.1001; d += 0.01) {
    const pivot = pivotFor(rakeDeg, d);
    for (let a = best.angle-4; a <= best.angle+4; a += 0.25) {
      const miss = missRate(rotateList(sample, pivot, axis, a*Math.PI/180));
      if (miss < fine.miss) fine = { rakeDeg, d, angle: a, miss };
    }
  }
}
const rBest = fine.rakeDeg*Math.PI/180;
const axisBest = [Math.sin(rBest), Math.cos(rBest), 0];
const pivotBest = pivotFor(fine.rakeDeg, fine.d);
console.log(`fine best:   rake ${fine.rakeDeg} deg, offset ${fine.d.toFixed(2)}, angle ${fine.angle.toFixed(2)} deg, miss ${(fine.miss*100).toFixed(2)}%`);

/* validate with full resolution + geometry of the corrected front end */
const moved = rotateList(pts, pivotBest, axisBest, fine.angle*Math.PI/180);
console.log(`full-set miss after: ${(missRate(moved)*100).toFixed(2)}%  (was ${(missRate(pts)*100).toFixed(2)}%)`);
let zlo = Infinity, zhi = -Infinity, ylo = Infinity, xlo = Infinity, xhi = -Infinity;
for (const [x,y,z] of moved) { zlo=Math.min(zlo,z); zhi=Math.max(zhi,z); ylo=Math.min(ylo,y); xlo=Math.min(xlo,x); xhi=Math.max(xhi,x); }
console.log(`corrected front end: lateral span ${((zhi-zlo)*1000).toFixed(0)} mm centred at ${(((zlo+zhi)/2)*1000).toFixed(1)} mm, lowest y ${ylo.toFixed(3)}, x ${xlo.toFixed(3)}..${xhi.toFixed(3)}`);
console.log(`axis=[${axisBest.map(v=>v.toFixed(4))}] pivot=[${pivotBest.map(v=>v.toFixed(4))}] angle=${fine.angle}`);
