import { readFileSync } from 'node:fs';

/* Rotating a line about an axis keeps it parallel to that axis, so the fork legs'
 * direction cannot tell "straight" from "turned". Their POSITION can: if the steering
 * assembly is turned, the two legs stop being symmetric about the centreline (z=0)
 * and their x positions differ. Measure that per height slab. */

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

function stats(list) {
  if (!list.length) return null;
  let x = 0, y = 0, z = 0;
  for (const p of list) { x += p[0]; y += p[1]; z += p[2]; }
  return { n: list.length, x: x / list.length, y: y / list.length, z: z / list.length };
}

console.log('FORK LEG PAIRS per height slab (points with |z| 30..90 mm, x -0.58..-0.26)');
console.log('  a straight fork has both legs at the same x; a turned one does not\n');
for (const [y0, y1] of [[-0.28, -0.20], [-0.20, -0.12], [-0.12, -0.04], [-0.04, 0.04], [0.04, 0.12]]) {
  const slab = pts.filter(
    (p) => p[1] >= y0 && p[1] < y1 && p[0] > -0.58 && p[0] < -0.26 && Math.abs(p[2]) > 0.03 && Math.abs(p[2]) < 0.09
  );
  const right = slab.filter((p) => p[2] > 0);
  const left = slab.filter((p) => p[2] < 0);
  const a = stats(right);
  const b = stats(left);
  if (!a || !b) { console.log(`  y ${y0.toFixed(2)}..${y1.toFixed(2)}  insufficient data`); continue; }
  console.log(
    `  y ${y0.toFixed(2)}..${y1.toFixed(2)}  ` +
      `right n=${String(a.n).padStart(4)} x=${a.x.toFixed(3)} z=${a.z.toFixed(3)}   ` +
      `left n=${String(b.n).padStart(4)} x=${b.x.toFixed(3)} z=${b.z.toFixed(3)}   ` +
      `dx=${((a.x - b.x) * 1000).toFixed(1)} mm  midz=${(((a.z + b.z) / 2) * 1000).toFixed(1)} mm`
  );
}

/* Where does the steering axis sit at these heights? axis through the front axle,
 * rake measured from the wheels. */
const axle = [-0.6823, -0.3500, -0.0299];
const axisDir = [0.6351, 0.7713, 0.0414];
console.log('\nsteering axis position (x) at each slab centre, for comparison:');
for (const y of [-0.24, -0.16, -0.08, 0.0, 0.08]) {
  const t = (y - axle[1]) / axisDir[1];
  console.log(`  y=${y.toFixed(2)}  axis x=${(axle[0] + t * axisDir[0]).toFixed(3)}  axis z=${(axle[2] + t * axisDir[2]).toFixed(3)}`);
}

/* the front fender: is it centred on z=0 (straight) or pushed aside (turned)? */
const fender = pts.filter((p) => p[0] > -0.82 && p[0] < -0.55 && p[1] > -0.30 && p[1] < -0.16 && Math.abs(p[2]) < 0.12);
const f = stats(fender);
if (f) console.log(`\nfront fender/upper-wheel region: n=${f.n} centre x=${f.x.toFixed(3)} z=${(f.z * 1000).toFixed(1)} mm`);
