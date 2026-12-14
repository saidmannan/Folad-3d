import { readFileSync } from 'node:fs';

/*
 * Local axes: x = length (front at -x), y = up, z = lateral (mirror plane z = 0).
 * 1. Fit each wheel from its tyre contact arc (a plane fit gives the axle direction,
 *    a circle fit gives the axle centre and tyre radius).
 * 2. Solve the steering axis + angle that takes the front wheel onto the rear wheel.
 * 3. Report the resulting geometry.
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

const sub = (a,b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
const cross = (a,b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const dot = (a,b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const norm = (a) => Math.hypot(a[0],a[1],a[2]);
const unit = (a) => { const n = norm(a) || 1; return [a[0]/n, a[1]/n, a[2]/n]; };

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

function measureWheel(xLo, xHi) {
  const pts = [];
  let yMin = Infinity;
  for (let i = 0; i < count; i++) {
    const x = P[i*3], y = P[i*3+1], z = P[i*3+2];
    if (x >= xLo && x <= xHi && Math.abs(z) < 0.22) { pts.push([x,y,z]); if (y < yMin) yMin = y; }
  }
  const band = pts.filter(p => p[1] < yMin + 0.13);
  const c = [0,0,0];
  for (const p of band) { c[0]+=p[0]; c[1]+=p[1]; c[2]+=p[2]; }
  for (let k = 0; k < 3; k++) c[k] /= band.length;
  const m = [[0,0,0],[0,0,0],[0,0,0]];
  for (const p of band) { const d = sub(p, c); for (let r = 0; r < 3; r++) for (let s = 0; s < 3; s++) m[r][s] += d[r]*d[s]; }
  for (let r = 0; r < 3; r++) for (let s = 0; s < 3; s++) m[r][s] /= band.length;
  const e = eigen3(m);
  let normal = unit(e[2].vec);
  if (normal[2] < 0) normal = normal.map(v => -v);

  /* circle fit of the contact arc inside the wheel plane -> axle centre + radius */
  const u = unit(e[0].vec), w = unit(cross(normal, u));
  const pts2 = band.map(p => { const d = sub(p, c); return [dot(d, u), dot(d, w)]; });
  // algebraic (Kasa) fit: x^2 + y^2 + D x + E y + F = 0
  let Sx=0, Sy=0, Sxx=0, Syy=0, Sxy=0, Sz=0, Sxz=0, Syz=0, Szz=0;
  for (const [x,y] of pts2) {
    const z = x*x + y*y;
    Sx+=x; Sy+=y; Sxx+=x*x; Syy+=y*y; Sxy+=x*y; Sz+=z; Sxz+=x*z; Syz+=y*z; Szz+=z*z;
  }
  // solve normal equations for [D,E,F]
  const A = [[Sxx,Sxy,Sx],[Sxy,Syy,Sy],[Sx,Sy,pts2.length]];
  const b = [-Sxz,-Syz,-Sz];
  const det3 = (mm) => mm[0][0]*(mm[1][1]*mm[2][2]-mm[1][2]*mm[2][1])
                     - mm[0][1]*(mm[1][0]*mm[2][2]-mm[1][2]*mm[2][0])
                     + mm[0][2]*(mm[1][0]*mm[2][1]-mm[1][1]*mm[2][0]);
  const D = det3(A);
  const sol = [0,1,2].map(col => {
    const M = A.map(r => r.slice());
    for (let r = 0; r < 3; r++) M[r][col] = b[r];
    return det3(M) / D;
  });
  const [Dc, Ec, Fc] = sol;
  const cx2 = -Dc/2, cy2 = -Ec/2;
  const radius = Math.sqrt(Math.max(cx2*cx2 + cy2*cy2 - Fc, 0));
  const axle = [
    c[0] + u[0]*cx2 + w[0]*cy2,
    c[1] + u[1]*cx2 + w[1]*cy2,
    c[2] + u[2]*cx2 + w[2]*cy2,
  ];
  const residuals = pts2.map(([x,y]) => Math.abs(Math.hypot(x-cx2, y-cy2) - radius));
  residuals.sort((a,b) => a-b);
  return { normal, axle, radius, yMin, bandCount: band.length, residMedian: residuals[Math.floor(residuals.length/2)] };
}

const front = measureWheel(-0.95, -0.34);
const rear = measureWheel(0.34, 0.95);
for (const [label, m] of [['FRONT', front], ['REAR ', rear]]) {
  console.log(`${label} axle (${m.axle.map(v=>v.toFixed(4)).join(', ')})  R ${m.radius.toFixed(4)}  normal (${m.normal.map(v=>v.toFixed(3)).join(', ')})  resid ${(m.residMedian*1000).toFixed(1)} mm  band ${m.bandCount}`);
}

/* steering axis: perpendicular to both axle directions, tilted up-and-back */
let axis = unit(cross(front.normal, rear.normal));
if (axis[1] < 0) axis = axis.map(v => -v);
const angle = Math.acos(Math.max(-1, Math.min(1, dot(front.normal, rear.normal))));
console.log(`\nsteering axis ${axis.map(v=>v.toFixed(4)).join(', ')}  rake ${(Math.atan2(axis[0], axis[1])*180/Math.PI).toFixed(2)} deg from vertical`);
console.log(`front wheel turned ${(angle*180/Math.PI).toFixed(2)} deg`);

/* direction: rotating the front axle by +angle about axis must reach the rear axle */
function rotAxisAngle(v, a, th) {
  const c = Math.cos(th), s = Math.sin(th), d = dot(a, v);
  const ax = cross(a, v);
  return [v[0]*c + ax[0]*s + a[0]*d*(1-c), v[1]*c + ax[1]*s + a[1]*d*(1-c), v[2]*c + ax[2]*s + a[2]*d*(1-c)];
}
const plus = rotAxisAngle(front.normal, axis, angle);
const minus = rotAxisAngle(front.normal, axis, -angle);
const errPlus = norm(sub(plus, rear.normal));
const errMinus = norm(sub(minus, rear.normal));
const psi = errPlus < errMinus ? angle : -angle;
console.log(`rotation needed: ${(psi*180/Math.PI).toFixed(2)} deg (residual ${(Math.min(errPlus,errMinus)*1000).toFixed(2)}e-3)`);

/* pivot on the axis through the front axle: rotate, then report where things land */
const pivot = front.axle;
const movedAxle = rotAxisAngle(sub(front.axle, pivot), axis, psi).map((v,i) => v + pivot[i]);
const movedNormal = rotAxisAngle(front.normal, axis, psi);
console.log(`front axle after: (${movedAxle.map(v=>v.toFixed(4)).join(', ')})  normal after (${movedNormal.map(v=>v.toFixed(3)).join(', ')})`);
console.log(`axle lateral: front ${(front.axle[2]*1000).toFixed(1)} mm, rear ${(rear.axle[2]*1000).toFixed(1)} mm`);
console.log(`wheelbase: ${(rear.axle[0]-front.axle[0]).toFixed(3)} m, axle heights front ${front.axle[1].toFixed(3)} rear ${rear.axle[1].toFixed(3)}`);
console.log(`tyre radius: front ${front.radius.toFixed(4)} rear ${rear.radius.toFixed(4)}`);
