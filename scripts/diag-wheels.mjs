import { readFileSync } from 'node:fs';

const glbPath = '/workspace/Folad-3d/public/model-light.glb';
const buffer = readFileSync(glbPath);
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
const N = readAccessor(prim.attributes.NORMAL);
const I = readAccessor(prim.indices);
const count = P.length / 3;
const min = [Infinity, Infinity, Infinity];
const max = [-Infinity, -Infinity, -Infinity];
for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) { const v = P[i*3+k]; if (v<min[k]) min[k]=v; if (v>max[k]) max[k]=v; }
console.log('local bounds', min.map(v=>v.toFixed(3)), max.map(v=>v.toFixed(3)));
const L = max[0]-min[0];
const frontLimit = min[0] + L*0.30;
const rearLimit = max[0] - L*0.30;

function kasaFit(points) {
  // solve x^2+y^2 = a x + b y + c
  let Sxx=0,Sxy=0,Syy=0,Sx=0,Sy=0,Sz=0,Sxz=0,Syz=0,n=points.length;
  for (const [x,y] of points) { const z=x*x+y*y; Sxx+=x*x; Sxy+=x*y; Syy+=y*y; Sx+=x; Sy+=y; Sz+=z; Sxz+=x*z; Syz+=y*z; }
  // normal equations
  const A=[[Sxx,Sxy,Sx],[Sxy,Syy,Sy],[Sx,Sy,n]];
  const B=[Sxz,Syz,Sz];
  // gaussian elimination
  for (let c=0;c<3;c++){
    let p=c; for (let r=c+1;r<3;r++) if (Math.abs(A[r][c])>Math.abs(A[p][c])) p=r;
    [A[c],A[p]]=[A[p],A[c]]; [B[c],B[p]]=[B[p],B[c]];
    for (let r=0;r<3;r++){ if (r===c) continue; const f=A[r][c]/A[c][c]; for (let k=c;k<3;k++) A[r][k]-=f*A[c][k]; B[r]-=f*B[c]; }
  }
  const a=B[0]/A[0][0], b=B[1]/A[1][1], cc=B[2]/A[2][2];
  return { cx: a/2, cy: b/2, r: Math.sqrt(cc + (a*a+b*b)/4) };
}

function pcaSmallest(list) {
  let cx=0,cy=0,cz=0; for (const i of list){cx+=P[i*3];cy+=P[i*3+1];cz+=P[i*3+2];}
  cx/=list.length;cy/=list.length;cz/=list.length;
  let xx=0,xy=0,xz=0,yy=0,yz=0,zz=0;
  for (const i of list){const dx=P[i*3]-cx,dy=P[i*3+1]-cy,dz=P[i*3+2]-cz;xx+=dx*dx;xy+=dx*dy;xz+=dx*dz;yy+=dy*dy;yz+=dy*dz;zz+=dz*dz;}
  const n=list.length;
  const M=[[xx/n,xy/n,xz/n],[xy/n,yy/n,yz/n],[xz/n,yz/n,zz/n]];
  // jacobi
  const V=[[1,0,0],[0,1,0],[0,0,1]];
  const A=M.map(r=>r.slice());
  for (let s=0;s<50;s++){
    if (Math.abs(A[0][1])+Math.abs(A[0][2])+Math.abs(A[1][2])<1e-15) break;
    for (const [p,q] of [[0,1],[0,2],[1,2]]) {
      if (Math.abs(A[p][q])<1e-18) continue;
      const th=0.5*Math.atan2(2*A[p][q], A[q][q]-A[p][p]);
      const c=Math.cos(th), sn=Math.sin(th);
      const app=A[p][p],aqq=A[q][q],apq=A[p][q];
      A[p][p]=c*c*app-2*sn*c*apq+sn*sn*aqq;
      A[q][q]=sn*sn*app+2*sn*c*apq+c*c*aqq;
      A[p][q]=0;A[q][p]=0;
      for (let k=0;k<3;k++){ if(k===p||k===q)continue; const akp=A[k][p],akq=A[k][q]; A[k][p]=c*akp-sn*akq;A[p][k]=A[k][p];A[k][q]=sn*akp+c*akq;A[q][k]=A[k][q]; }
      for (let k=0;k<3;k++){ const vkp=V[k][p],vkq=V[k][q]; V[k][p]=c*vkp-sn*vkq;V[k][q]=sn*vkp+c*vkq; }
    }
  }
  const vals=[A[0][0],A[1][1],A[2][2]];
  let s=0; for (let i=1;i<3;i++) if (vals[i]<vals[s]) s=i;
  return { center:[cx,cy,cz], normal:[V[0][s],V[1][s],V[2][s]], values: vals };
}

function measureEnd(label, filter) {
  const all = [];
  for (let i=0;i<count;i++) if (filter(P[i*3], P[i*3+1], P[i*3+2])) all.push(i);
  // circle fit in x,y on lower part
  let pts = all.filter(i => P[i*3+1] < min[1] + 0.45).map(i => [P[i*3], P[i*3+1]]);
  let fit = kasaFit(pts);
  for (let it=0; it<5; it++) {
    const keep = pts.filter(([x,y]) => Math.abs(Math.hypot(x-fit.cx, y-fit.cy) - fit.r) < 0.05);
    if (keep.length < 100) break;
    pts = keep;
    fit = kasaFit(pts);
  }
  // tread band iteration
  let n = [0,0,1];
  let band = [];
  for (let it=0; it<6; it++) {
    band = [];
    for (const i of all) {
      const dx = P[i*3]-fit.cx, dy = P[i*3+1]-fit.cy;
      const rad = Math.hypot(dx, dy);
      if (rad < fit.r*0.86 || rad > fit.r*1.03) continue;
      const along = (P[i*3]-fit.cx)*n[0] + (P[i*3+1]-fit.cy)*n[1] + (P[i*3+2])*n[2];
      if (Math.abs(along) > 0.09) continue;
      band.push(i);
    }
    if (band.length < 100) break;
    const res = pcaSmallest(band);
    n = res.normal;
    if (n[2] < 0) n = n.map(v=>-v);
  }
  // width along the axle
  let lo=Infinity, hi=-Infinity;
  for (const i of band) { const along = (P[i*3]-fit.cx)*n[0] + (P[i*3+1]-fit.cy)*n[1] + P[i*3+2]*n[2]; if(along<lo)lo=along; if(along>hi)hi=along; }
  const angle = Math.acos(Math.min(1, Math.abs(n[2])))*180/Math.PI;
  const yaw = Math.atan2(-n[0], n[2])*180/Math.PI;  // rotation about y (up)
  const roll = Math.atan2(n[1], n[2])*180/Math.PI;  // rotation about x (length)
  console.log(`${label}: centre=(${fit.cx.toFixed(3)}, ${fit.cy.toFixed(3)}) R=${fit.r.toFixed(3)} bandPts=${band.length}`);
  console.log(`   normal=(${n.map(v=>v.toFixed(3)).join(', ')}) angleOffLateral=${angle.toFixed(2)} deg  yaw=${yaw.toFixed(2)} roll=${roll.toFixed(2)}  treadWidth=${((hi-lo)*1000).toFixed(0)} mm`);
  // lateral extents of the band
  let zlo=Infinity, zhi=-Infinity;
  for (const i of band) { if(P[i*3+2]<zlo)zlo=P[i*3+2]; if(P[i*3+2]>zhi)zhi=P[i*3+2]; }
  console.log(`   band lateral z: ${(zlo*1000).toFixed(0)} .. ${(zhi*1000).toFixed(0)} mm (centre ${((zlo+zhi)/2*1000).toFixed(0)} mm)`);
  return { n, fit, band };
}

const front = measureEnd('FRONT', (x,y,z) => x < frontLimit && Math.abs(z) < 0.30);
const rear = measureEnd('REAR', (x,y,z) => x > rearLimit && Math.abs(z) < 0.30);
console.log('angle between wheel planes:', (Math.acos(Math.min(1,Math.abs(front.n[0]*rear.n[0]+front.n[1]*rear.n[1]+front.n[2]*rear.n[2])))*180/Math.PI).toFixed(2), 'deg');
