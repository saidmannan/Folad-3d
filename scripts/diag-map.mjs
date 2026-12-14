import { readFileSync } from 'node:fs';

/* ASCII map of the front half of the bike in the (length, up) plane.
 * Each cell prints the lateral half-width of the geometry inside it, which shows
 * where the fork tubes, triple clamp, bars, head tube and fender sit. */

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

const xLo = -0.98, xHi = 0.02, yLo = -0.55, yHi = 0.56;
const cell = 0.04;
const cols = Math.round((xHi - xLo) / cell);
const rows = Math.round((yHi - yLo) / cell);
const grid = Array.from({ length: rows }, () => new Array(cols).fill(null));
for (const [x, y, z] of pts) {
  if (x < xLo || x >= xHi || y < yLo || y >= yHi) continue;
  const c = Math.min(cols - 1, Math.floor((x - xLo) / cell));
  const r = Math.min(rows - 1, Math.floor((y - yLo) / cell));
  const half = Math.abs(z) * 1000;
  if (!grid[r][c]) grid[r][c] = { half: 0, n: 0 };
  grid[r][c].half = Math.max(grid[r][c].half, half);
  grid[r][c].n += 1;
}

const symbol = (half) => {
  if (half === null) return ' ';
  if (half < 40) return '.';
  if (half < 70) return ':';
  if (half < 110) return 'o';
  if (half < 160) return 'O';
  if (half < 220) return 'X';
  return '#';
};

console.log('front half, length (x) horizontal -> right, height (y) vertical ^ up');
console.log("legend: . <40  : <70  o <110  O <160  X <220  # >=220  (lateral half-width, mm)");
let header = '      ';
for (let c = 0; c < cols; c += 2) header += (xLo + c * cell).toFixed(2).padStart(4, ' ');
console.log(header);
for (let r = rows - 1; r >= 0; r--) {
  let line = (yLo + r * cell).toFixed(2).padStart(6) + ' ';
  for (let c = 0; c < cols; c++) {
    const cellData = grid[r][c];
    line += symbol(cellData ? cellData.half : null);
  }
  console.log(line);
}
