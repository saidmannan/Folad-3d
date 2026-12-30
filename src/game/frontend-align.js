/**
 * Straightens the motorcycle's front assembly.
 *
 * Diagnosis (mesh-local axes of public/model-light.glb: length = X with the
 * front at -X, up = +Y, lateral = ±Z; the glTF node transform only maps this
 * frame onto the scene, so the scene adds no skew):
 *
 * The steering assembly is baked into the mesh posed mid-turn:
 *   - front tyre plane: PCA normal of its contact band (x < -0.40, lowest 11%
 *     of model height) = (0.338, -0.350, 0.874) -> 29.2 deg off the lateral
 *     axis (both steered and cambered),
 *   - rear tyre plane: same measurement (x > 0.40) = (0.005, -0.060, 0.998)
 *     -> 3.5 deg off lateral, i.e. effectively straight.
 *
 * Geometry of the correction:
 *   - The minimal rotation that maps the front tyre normal onto the rear tyre
 *     normal is 26.5 deg about the steering axis A = unit(nF x nR)
 *     (rake 41.8 deg from vertical). Rotating the front assembly about any
 *     line parallel to A by that angle makes the front wheel exactly parallel
 *     to the rear wheel and upright - this is how a real fork turns.
 *   - A rotation about a raked axis raises and slides the wheel sideways as a
 *     whole, so where the axis line sits matters. The module pivots the
 *     rotation a quarter of the way down the fork from the steering-head
 *     clamp (a compromise that keeps the neck near the frame AND the tyre
 *     near the rear tyre's track), then
 *       * restores the ground contact: the lowest point of the front tyre
 *         keeps its original height, so the bike stays upright on the road,
 *       * leaves the lateral shift where the rotation puts it (the neck is
 *         not pulled off the frame).
 *   - Only vertices of the front assembly move (forks, steering column,
 *     handlebars + grips + mirrors, nose/cowl, fender, front wheel). The
 *     transform is a single rigid motion, so the assembly is not stretched or
 *     scaled, and every vertex behind the steering head is left bit-identical.
 *
 * Exposed to main.js as straightenFrontEnd(positions, normals, indices).
 */

const DEG = Math.PI / 180;

/* ------------------------------------------------------------------ math -- */

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const length = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => {
  const l = length(a);
  return l > 1e-12 ? scale(a, 1 / l) : [0, 0, 1];
};
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Rodrigues rotation matrix (row-major 3x3) about a unit axis. */
function rotationMatrix(axis, angle) {
  const [x, y, z] = axis;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const t = 1 - c;
  return [
    [t * x * x + c, t * x * y - s * z, t * x * z + s * y],
    [t * x * y + s * z, t * y * y + c, t * y * z - s * x],
    [t * x * z - s * y, t * y * z + s * x, t * z * z + c],
  ];
}

const applyMatrix = (m, v) => [
  m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
  m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
  m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
];

/** Jacobi eigen decomposition of a symmetric 3x3 matrix. */
function eigenSymmetric3(matrix) {
  const a = matrix.map((row) => row.slice());
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0;
    for (let p = 0; p < 3; p++)
      for (let q = p + 1; q < 3; q++) off += a[p][q] * a[p][q];
    if (off < 1e-22) break;
    for (let p = 0; p < 3; p++) {
      for (let q = p + 1; q < 3; q++) {
        if (Math.abs(a[p][q]) < 1e-20) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < 3; k++) {
          const akp = a[k][p];
          const akq = a[k][q];
          a[k][p] = c * akp - s * akq;
          a[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < 3; k++) {
          const apk = a[p][k];
          const aqk = a[q][k];
          a[p][k] = c * apk - s * aqk;
          a[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 3; k++) {
          const vkp = v[k][p];
          const vkq = v[k][q];
          v[k][p] = c * vkp - s * vkq;
          v[k][q] = s * vkp + c * vkq;
        }
      }
    }
  }
  const order = [0, 1, 2].sort((i, j) => a[i][i] - a[j][j]);
  const values = order.map((i) => a[i][i]);
  const vectors = order.map((i) => [v[0][i], v[1][i], v[2][i]]);
  return { values, vectors };
}

/* ------------------------------------------------- tyre plane measurement -- */

const FRONT_WINDOW = [-0.95, -0.40];
const REAR_WINDOW = [0.40, 0.95];
const BAND_HALF_WIDTH = 0.20;
const BAND_DEPTH_FRACTION = 0.11; // of the model height
const PATCH_DEPTH = 0.012; // lowest 12 mm of the tyre = contact patch

/**
 * Fits the plane of one tyre from its contact band.
 * Vertices in the x-window closest to the ground form the band; its smallest
 * principal axis is the tyre plane normal (oriented toward +Z).
 */
function measureTyre(points, xLo, xHi, bandDepth) {
  let lowest = Infinity;
  for (const p of points) {
    if (p[0] < xLo || p[0] > xHi) continue;
    if (Math.abs(p[2]) > BAND_HALF_WIDTH) continue;
    if (p[1] < lowest) lowest = p[1];
  }
  if (!Number.isFinite(lowest)) return null;

  const band = [];
  for (const p of points) {
    if (p[0] < xLo || p[0] > xHi) continue;
    if (Math.abs(p[2]) > BAND_HALF_WIDTH) continue;
    if (p[1] <= lowest + bandDepth) band.push(p);
  }
  if (band.length < 40) return null;

  const centre = [0, 0, 0];
  for (const p of band) {
    centre[0] += p[0];
    centre[1] += p[1];
    centre[2] += p[2];
  }
  for (let k = 0; k < 3; k++) centre[k] /= band.length;

  const covariance = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (const p of band) {
    const d = sub(p, centre);
    for (let r = 0; r < 3; r++)
      for (let c = 0; c < 3; c++) covariance[r][c] += d[r] * d[c];
  }
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) covariance[r][c] /= band.length;

  const { values, vectors } = eigenSymmetric3(covariance);
  let normal = unit(vectors[0]); // smallest variance -> plane normal
  if (normal[2] < 0) normal = scale(normal, -1);

  const patch = band.filter((p) => p[1] <= lowest + PATCH_DEPTH);
  const patchMean = [0, 0, 0];
  for (const p of patch) {
    patchMean[0] += p[0];
    patchMean[1] += p[1];
    patchMean[2] += p[2];
  }
  for (let k = 0; k < 3; k++) patchMean[k] /= Math.max(1, patch.length);

  return { normal, band, patch, patchMean, lowest, flatness: values[1] };
}

/* ----------------------------------------------------- front assembly set -- */

/**
 * True for vertices belonging to the steering assembly (forks, steering
 * column + triple clamp, handlebars, grips, levers, mirrors, nose cowl,
 * front fender and front wheel), false for everything behind the steering
 * head. Thresholds come from the measured part boundaries of the asset.
 */
function isFrontAssembly(x, y, z) {
  const az = Math.abs(z);
  // everything ahead of the steering head below bar height
  if (x <= -0.33 && y <= 0.56 && az <= 0.31) return true;
  // handlebar cluster: grips and levers reach back and out to the sides
  if (x <= -0.16 && x >= -0.56 && y >= 0.385 && y <= 0.57 && az <= 0.36) return true;
  return false;
}

/* ------------------------------------------------------------- correction -- */

/**
 * Straightens the front assembly in place.
 * @param {Float32Array|number[]} positions vertex xyz triples (mesh-local)
 * @param {Float32Array|number[]} normals vertex normals (rotated with the part)
 * @param {Uint32Array|number[]} indices triangle indices (unused, kept for API)
 */
export function straightenFrontEnd(positions, normals, indices) {
  const report = {
    applied: false,
    turnedDeg: 0,
    rakeDeg: 0,
    movedVertices: 0,
    deviationBefore: 0,
    deviationAfter: 0,
    patchShift: 0,
    patchLateral: 0,
  };

  const count = Math.floor(positions.length / 3);
  if (count < 100) return report;

  const points = new Array(count);
  let yMin = Infinity;
  let yMax = -Infinity;
  for (let i = 0; i < count; i++) {
    const p = [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
    points[i] = p;
    if (p[1] < yMin) yMin = p[1];
    if (p[1] > yMax) yMax = p[1];
  }
  const height = yMax - yMin;
  if (!(height > 0.2)) return report;
  const bandDepth = BAND_DEPTH_FRACTION * height;

  const front = measureTyre(points, FRONT_WINDOW[0], FRONT_WINDOW[1], bandDepth);
  const rear = measureTyre(points, REAR_WINDOW[0], REAR_WINDOW[1], bandDepth);
  if (!front || !rear) return report;

  const nF = front.normal;
  const nR = rear.normal;
  const deviation = Math.acos(clamp(dot(nF, nR), -1, 1));
  report.deviationBefore = deviation;

  // Already straight? Leave the asset untouched.
  if (deviation < 0.5 * DEG) return report;

  // Minimal rotation taking the front tyre normal onto the rear tyre normal:
  // this is a turn about the steering axis, so the fork and wheel stay a
  // single rigid assembly.
  const axisCross = cross(nF, nR);
  const rakeAxis = unit(axisCross); // steering axis, raked forward
  let turn = Math.atan2(length(axisCross), dot(nF, nR));
  let R = rotationMatrix(rakeAxis, turn);
  if (dot(applyMatrix(R, nF), nR) < 0) {
    turn = -turn;
    R = rotationMatrix(rakeAxis, turn);
  }
  report.turnedDeg = Math.abs(turn) / DEG;
  report.rakeDeg = Math.acos(clamp(Math.abs(rakeAxis[1]), 0, 1)) / DEG;

  // Steering-head clamp: midline centroid of the triple clamp between the
  // fork tops (narrow lateral window excludes the grips).
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let n = 0;
  for (const p of points) {
    if (p[0] < -0.47 || p[0] > -0.27) continue;
    if (p[1] < 0.38 || p[1] > 0.52) continue;
    if (Math.abs(p[2]) > 0.12) continue;
    sx += p[0];
    sy += p[1];
    sz += p[2];
    n++;
  }
  const clampPoint = n >= 20 ? [sx / n, sy / n, sz / n] : [front.patchMean[0], front.patchMean[1] + 0.95, 0];

  // Direction in the bike's symmetry plane perpendicular to the steering
  // axis, pointing from the clamp toward the front wheel contact patch.
  const forward = [-1, 0, 0];
  const inPlane = unit(sub(forward, scale(rakeAxis, dot(rakeAxis, forward))));
  const reach = dot(inPlane, sub(front.patchMean, clampPoint));
  // Pivot a quarter of the way down the fork: the neck barely leaves the
  // frame and the wheel stays close to the rear tyre's track.
  const pivot = add(clampPoint, scale(inPlane, 0.25 * reach));

  // Rotate the front assembly about the pivot line (parallel to the steering
  // axis through `pivot`).
  const rotated = (p) => add(pivot, applyMatrix(R, sub(p, pivot)));

  // Ground contact: keep the lowest point of the front tyre at its original
  // height so the bike stays planted on the road.
  let lowBefore = Infinity;
  let lowAfter = Infinity;
  for (const p of front.patch) {
    if (p[1] < lowBefore) lowBefore = p[1];
    const q = rotated(p);
    if (q[1] < lowAfter) lowAfter = q[1];
  }
  const lift = [0, Number.isFinite(lowAfter) ? lowBefore - lowAfter : 0, 0];
  report.patchShift = lift[1];

  // Lateral shift is whatever the rotation about the raked axis produces at
  // the contact patch: the neck stays on the frame, the tyre track moves by
  // this amount relative to the rear tyre.
  const patchAfter = add(rotated(front.patchMean), lift);
  report.patchLateral = patchAfter[2] - rear.patchMean[2];

  // Apply the single rigid motion to the front assembly only.
  const hasNormals = normals && normals.length >= positions.length;
  let moved = 0;
  for (let i = 0; i < count; i++) {
    const p = points[i];
    if (!isFrontAssembly(p[0], p[1], p[2])) continue;
    const q = add(rotated(p), lift);
    positions[i * 3] = q[0];
    positions[i * 3 + 1] = q[1];
    positions[i * 3 + 2] = q[2];
    moved++;
    if (hasNormals) {
      const nrm = applyMatrix(R, [normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2]]);
      const l = length(nrm) || 1;
      normals[i * 3] = nrm[0] / l;
      normals[i * 3 + 1] = nrm[1] / l;
      normals[i * 3 + 2] = nrm[2] / l;
    }
  }
  if (!moved) return report;

  report.applied = true;
  report.movedVertices = moved;
  report.deviationAfter = Math.acos(clamp(dot(applyMatrix(R, nF), nR), -1, 1));
  return report;
}
