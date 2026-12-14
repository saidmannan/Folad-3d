import { readFileSync } from 'node:fs';

/*
 * Local axes of model-light.glb (mesh space, before the node's -90 deg Y rotation):
 *   x = length (front of the bike at -x), y = up, z = lateral (mirror plane z = 0)
 * The tyre contact arc of a wheel lies in that wheel's plane, so a plane fit to the
 * lower band of a wheel gives the wheel plane - and its normal is the axle direction.
 */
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

function eigen3(m) {
  const a = m.map(r => r.slice());
  const v = [[1,0,0],[0,1,0],[0,0,1]];
  for (let sweep = 0; sweep < 80; sweep++) {
    let off = 0;
    for (let p = 0; p < 3; p++) for (let q = p+1; q < 3; q++) off += a[p][q]*a[p][q];
    if (off < 1e-24) break;
    for (let p = 0; p < 3; p++) for (let q = p+1; q < 3; q++) {
      if (Math.abs(a[p][q]) < 1e-22) continue;
      const theta = (a[q][q] - a[p][p]) / (2*a[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta*theta + 1));
      const c = 1/Math.sqrt(t*t + 1), s = t*c;
      for (let k = 0; k < 3; k++) { const kp = a[k][p], kq = a[k][q]; a[k][p] = c*kp - s*kq; a[k][q] = s*kp + c*kq; }
      for (let k = 0; k < 3; k++) { const pk = a[p][k], qk = a[q][k]; a[p][k] = c*pk - s*qk; a[q][k] = s*pk + c*qk; }
      for (let k = 0; k < 3; k++) { const kp = v[k][p], kq = v[k][q]; v[k][p] = c*kp - s*kq; v[k][q] = s*kp + c*kq; }
    }
  }
  const idx = [0,1,2].sort((x,y) => a[y][y] - a[x][x]);
  return idx.map(i => ({ value: a[i][i], vec: [v[0][i], v[1][i], v[2][i]] }));
}

function measureWheel(label, xLo, xHi, bandHeight) {
  const region = [];
  let yMin = Infinity;
  for (let i = 0; i < count; i++) {
    const x = P[i*3], y = P[i*3+1], z = P[i*3+2];
    if (x >= xLo && x <= xHi && Math.abs(z) < 0.22) {
      region.push([x,y,z]);
      if (y < yMin) yMin = y;
    }
  }
  const band = region.filter(p => p[1] < yMin + bandHeight);
  const c = [0,0,0];
  for (const p of band) { c[0]+=p[0]; c[1]+=p[1]; c[2]+=p[2]; }
  for (let k = 0; k < 3; k++) c[k] /= band.length;
  const m = [[0,0,0],[0,0,0],[0,0,0]];
  for (const p of band) {
    const d = [p[0]-c[0], p[1]-c[1], p[2]-c[2]];
    for (let r = 0; r < 3; r++) for (let s = 0; s < 3; s++) m[r][s] += d[r]*d[s];
  }
  for (let r = 0; r < 3; r++) for (let s = 0; s < 3; s++) m[r][s] /= band.length;
  const e = eigen3(m);
  let normal = e[2].vec.slice();
  if (normal[2] < 0) normal = normal.map(v => -v);   // point the axle toward +z
  // axle must be lateral (0,0,1); report how far off it is, split into yaw and roll
  const yaw = Math.atan2(normal[0], normal[2]) * 180/Math.PI;
  const roll = Math.asin(Math.max(-1, Math.min(1, normal[1]))) * 180/Math.PI;
  const offLat = Math.acos(Math.max(-1, Math.min(1, Math.abs(normal[2])))) * 180/Math.PI;
  // contact patch: lowest 15 mm of the band, its lateral centre
  const contact = band.filter(p => p[1] < yMin + 0.015);
  let zLo = Infinity, zHi = -Infinity, xLoC = Infinity, xHiC = -Infinity;
  for (const p of contact) { zLo=Math.min(zLo,p[2]); zHi=Math.max(zHi,p[2]); xLoC=Math.min(xLoC,p[0]); xHiC=Math.max(xHiC,p[0]); }
  console.log(`${label}: band ${band.length} pts, yMin ${yMin.toFixed(3)}`);
  console.log(`   axle normal (${normal.map(v=>v.toFixed(3)).join(', ')})  offLateral ${offLat.toFixed(2)} deg  (yaw ${yaw.toFixed(2)}, roll ${roll.toFixed(2)})`);
  console.log(`   contact patch: lateral ${((zHi-zLo)*1000).toFixed(0)} mm centred at ${(((zLo+zHi)/2)*1000).toFixed(1)} mm, x ${xLoC.toFixed(3)}..${xHiC.toFixed(3)}`);
  console.log(`   eigen: ${e.map(v=>v.value.toExponential(2)).join('  ')}`);
  return { normal, yMin, centre: c, offLat };
}

const front = measureWheel('FRONT', -0.95, -0.34, 0.13);
const rear  = measureWheel('REAR ',  0.34,  0.95, 0.13);

const dot = front.normal[0]*rear.normal[0] + front.normal[1]*rear.normal[1] + front.normal[2]*rear.normal[2];
console.log(`\nangle between front and rear wheel planes: ${(Math.acos(Math.max(-1,Math.min(1,Math.abs(dot))))*180/Math.PI).toFixed(2)} deg`);
