/**
 * Straightens the motorcycle's front assembly.
 *
 * What is wrong: public/model-light.glb is modelled with its steering assembly
 * posed mid-turn. The scene adds no rotation at rest (the glTF node transform
 * only maps the mesh-local -X forward onto world -Z), so the fork, steering
 * neck, handlebars and front wheel read as skewed in the game.
 *
 * How the pose is measured (mesh-local axes: length = X with the front at -X,
 * up = Y, lateral = ±Z):
 *  - each tyre is sampled in the slice of model height nearest the road at its
 *    end of the bike; a PCA plane fit of that contact arc gives the wheel plane
 *    normal (the axle direction);
 *  - the front wheel's plane sits ~29 deg away from the rear wheel's plane: that
 *    is the baked steering angle;
 *  - the steering axis is the axis that turns one wheel normal onto the other:
 *    a = unit(nFront x nRear), a raked axis pointing up (32 deg from vertical);
 *  - the axis LINE is pinned where the fork legs are: in a thin height slab
 *    above the wheel the two leg clusters are located around a first guess and
 *    their midpoint lies on the steering axis.
 *
 * The fix is one rigid rotation of the steering assembly about that axis, by the
 * angle that makes the front wheel plane parallel to the rear wheel's. The
 * rotation is then slid along the bike's length direction (still the same rigid
 * rotation, just a different pivot along the axis) until the corrected contact
 * patch lines up with the rear tyre's contact patch. Every moved vertex gets the
 * same rotation matrix, nothing is scaled or bent, and the frame, engine, tank,
 * seat and rear wheel are left exactly where they were.
 *
 * Which vertices belong to the steering assembly is decided in the steering
 * frame (t along the axis from the fork-leg pivot, s ahead of the axis, l
 * lateral): the fork legs / stem column, the wheel and fender around the axle,
 * the handlebars and controls out to the grips, and the headlight cowl ahead of
 * the steering neck. See isSteeringVertex().
 */

/* fractions of the model's own dimensions, so the fit scales with the asset */
const END_WINDOW = 0.30; // share of bike length at each end that holds a tyre
const BAND_DEPTH = 0.228; // share of bike height: tyre slice nearest the road for the plane fit
const PATCH_DEPTH = 0.0114; // share of bike height: the slice that is the contact patch
const HALF_WIDTH = 0.34; // share of bike width: lateral half window of a tyre

/* steering-frame thresholds, in model units (the asset is modelled in metres) */
const FORK_SLAB = [0.805, 0.862]; // share of bike height where the fork legs are measured

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}
function scale(a, s) {
  return [a[0] * s, a[1] * s, a[2] * s];
}
function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function length(a) {
  return Math.hypot(a[0], a[1], a[2]);
}
function unit(a) {
  const n = length(a) || 1;
  return [a[0] / n, a[1] / n, a[2] / n];
}
function centroid(list) {
  const c = [0, 0, 0];
  for (const p of list) {
    c[0] += p[0];
    c[1] += p[1];
    c[2] += p[2];
  }
  return scale(c, 1 / list.length);
}

/** Jacobi eigen decomposition of a symmetric 3x3 matrix; returns [{value, vec}] ascending. */
function eigenSymmetric3(m) {
  const a = m.map((row) => row.slice());
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 80; sweep++) {
    let off = 0;
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 3; q++) off += a[p][q] * a[p][q];
    if (off < 1e-24) break;
    for (let p = 0; p < 3; p++) {
      for (let q = p + 1; q < 3; q++) {
        if (Math.abs(a[p][q]) < 1e-22) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < 3; k++) {
          const kp = a[k][p], kq = a[k][q];
          a[k][p] = c * kp - s * kq;
          a[k][q] = s * kp + c * kq;
        }
        for (let k = 0; k < 3; k++) {
          const pk = a[p][k], qk = a[q][k];
          a[p][k] = c * pk - s * qk;
          a[q][k] = s * pk + c * qk;
        }
        for (let k = 0; k < 3; k++) {
          const kp = v[k][p], kq = v[k][q];
          v[k][p] = c * kp - s * kq;
          v[k][q] = s * kp + c * kq;
        }
      }
    }
  }
  const order = [0, 1, 2].sort((x, y) => a[y][y] - a[x][x]);
  return order.map((i) => ({ value: a[i][i], vec: [v[0][i], v[1][i], v[2][i]] }));
}

/** Rotation matrix (row-major 3x3) for `angle` radians about the unit `axis`. */
function rotationMatrix(axis, angle) {
  const [x, y, z] = axis;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const k = 1 - c;
  return [
    [c + x * x * k, x * y * k - z * s, x * z * k + y * s],
    [y * x * k + z * s, c + y * y * k, y * z * k - x * s],
    [z * x * k - y * s, z * y * k + x * s, c + z * z * k],
  ];
}
const applyMatrix = (m, p) => [
  m[0][0] * p[0] + m[0][1] * p[1] + m[0][2] * p[2],
  m[1][0] * p[0] + m[1][1] * p[1] + m[1][2] * p[2],
  m[2][0] * p[0] + m[2][1] * p[1] + m[2][2] * p[2],
];

/**
 * Measures a tyre from the arc of it that touches the ground inside the length
 * window [lo, hi] (one end of the bike). The contact arc lies in the wheel's
 * plane, so the eigenvector of smallest spread is the plane normal (the axle),
 * oriented toward +lateral. Returns the normal, the contact patch points and the
 * patch centre.
 */
function measureTyre(points, frame, lo, hi) {
  const { lengthAxis, lateralAxis, upAxis, lateralCentre, halfWidth, bandDepth, patchDepth } = frame;
  let lowest = Infinity;
  for (const p of points) {
    if (p[lengthAxis] < lo || p[lengthAxis] > hi) continue;
    if (Math.abs(p[lateralAxis] - lateralCentre) > halfWidth) continue;
    if (p[upAxis] < lowest) lowest = p[upAxis];
  }
  if (!Number.isFinite(lowest)) return null;

  const band = [];
  const patch = [];
  for (const p of points) {
    if (p[lengthAxis] < lo || p[lengthAxis] > hi) continue;
    if (Math.abs(p[lateralAxis] - lateralCentre) > halfWidth) continue;
    if (p[upAxis] < lowest + bandDepth) band.push(p);
    if (p[upAxis] < lowest + patchDepth) patch.push(p);
  }
  if (band.length < 60 || patch.length < 5) return null;

  const c = centroid(band);
  const cov = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of band) {
    const d = sub(p, c);
    for (let r = 0; r < 3; r++) for (let s = 0; s < 3; s++) cov[r][s] += d[r] * d[s];
  }
  for (let r = 0; r < 3; r++) for (let s = 0; s < 3; s++) cov[r][s] /= band.length;
  const eigen = eigenSymmetric3(cov);
  let normal = unit(eigen[2].vec);
  if (normal[lateralAxis] < 0) normal = scale(normal, -1); // orient toward +lateral

  return { normal, patch, patchPoint: centroid(patch), bandCount: band.length };
}

/**
 * Steering-assembly membership in the steering frame: t along the steering axis
 * from the fork-leg pivot, s ahead of the axis (in the bike's vertical plane),
 * l lateral. Model units are metres. Returns true for vertices that must turn
 * with the steering assembly.
 */
function isSteeringVertex(t, s, l) {
  if (t < -1.05 || t > 0.42) return false;
  const al = Math.abs(l);

  // 1. Fork legs, sliders, steering stem and triple clamps: the column along the axis.
  if (t <= 0.205 && Math.abs(s) <= 0.105 && al <= 0.125) return true;

  // 2. Front wheel, fender, brake discs and calipers: disc swept by the wheel around its axle.
  if (Math.hypot(t + 0.62, s + 0.13) <= 0.30 && al <= 0.15) return true;

  // 3. Handlebars, grips, levers and switchgear: outboard of the tank at bar height.
  if (t >= 0.155 && t <= 0.36 && al >= 0.165 && al <= 0.34 && s >= -0.46 && s <= 0.06) return true;

  // 4. Headlight cowl and instrument cluster ahead of the steering neck.
  if (s > 0.015 && s <= 0.26 && t >= 0.03 && t <= 0.36 && al <= 0.26) return true;

  return false;
}

/**
 * Rotates the steering assembly back onto the frame.
 *
 * @param {Float32Array} positions  vertex positions, modified in place
 * @param {Float32Array|null} normals  vertex normals, modified in place (may be null)
 * @param {ArrayLike<number>|null} indices  reserved for API compatibility
 * @returns {{applied: boolean, turnedDeg: number, rakeDeg: number, movedVertices: number, deviationBefore: number, deviationAfter: number, patchShift: number}}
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
  };
  const count = positions.length / 3;
  if (count < 100) return report;

  /* --- model axes: longest extent runs along the bike, shortest is lateral --- */
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 3; k++) {
      const value = positions[i * 3 + k];
      if (value < min[k]) min[k] = value;
      if (value > max[k]) max[k] = value;
    }
  }
  const extent = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const lengthAxis = extent.indexOf(Math.max(...extent));
  const lateralAxis = extent.indexOf(Math.min(...extent));
  const upAxis = [0, 1, 2].find((k) => k !== lengthAxis && k !== lateralAxis);
  const height = extent[upAxis];
  const frame = {
    lengthAxis,
    lateralAxis,
    upAxis,
    lateralCentre: (min[lateralAxis] + max[lateralAxis]) / 2,
    halfWidth: extent[lateralAxis] * HALF_WIDTH,
    bandDepth: height * BAND_DEPTH,
    patchDepth: height * PATCH_DEPTH,
  };

  const verts = new Array(count);
  for (let i = 0; i < count; i++) verts[i] = [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];

  /* --- measure both tyres: the front wheel is at the low-length end (-X) --- */
  const front = measureTyre(verts, frame, min[lengthAxis], min[lengthAxis] + END_WINDOW * extent[lengthAxis]);
  const rear = measureTyre(verts, frame, max[lengthAxis] - END_WINDOW * extent[lengthAxis], max[lengthAxis]);
  if (!front || !rear) return report;

  const nFront = front.normal;
  const nRear = rear.normal;
  const deviation = Math.acos(clamp(dot(nFront, nRear), -1, 1));
  report.deviationBefore = (deviation * 180) / Math.PI;
  if (deviation < 0.02) return report; // already straight

  /* --- steering axis: the axis turning the posed wheel plane onto the rear's --- */
  let axis = unit(cross(nFront, nRear));
  if (Math.abs(axis[upAxis]) < 0.3) return report; // not a steering pose, leave it alone
  let turn = deviation;
  if (axis[upAxis] < 0) {
    axis = scale(axis, -1);
    turn = -turn;
  }
  const rotPlus = rotationMatrix(axis, turn);
  if (dot(applyMatrix(rotPlus, nFront), nRear) < 0.999) {
    const rotMinus = rotationMatrix(axis, -turn);
    if (dot(applyMatrix(rotMinus, nFront), nRear) > 0.999) {
      turn = -turn;
    } else {
      return report;
    }
  }
  const R = rotationMatrix(axis, turn);
  report.turnedDeg = (Math.abs(turn) * 180) / Math.PI;
  report.rakeDeg = (Math.acos(clamp(Math.abs(axis[upAxis]), 0, 1)) * 180) / Math.PI;

  const forward = [0, 0, 0];
  forward[lengthAxis] = -1; // the front wheel sits at the low-length end
  const ahead = unit(sub(forward, scale(axis, dot(axis, forward)))); // perpendicular to the axis, pointing forward
  const lateralUnit = [0, 0, 0];
  lateralUnit[lateralAxis] = 1;
  const across = unit(cross(axis, lateralUnit)); // perpendicular to the axis, roughly horizontal

  /* --- pin the axis line on the fork legs: midpoint of the two leg clusters --- */
  const slabLo = min[upAxis] + FORK_SLAB[0] * height;
  const slabHi = min[upAxis] + FORK_SLAB[1] * height;
  let guess = add(front.patchPoint, scale(ahead, 0.33 * height));
  guess[lateralAxis] = rear.patchPoint[lateralAxis];
  let pivot = null;
  for (let pass = 0; pass < 2; pass++) {
    const sideA = [];
    const sideB = [];
    for (const p of verts) {
      if (p[upAxis] < slabLo || p[upAxis] > slabHi) continue;
      const d = sub(p, guess);
      const u = dot(d, across);
      const w = dot(d, nFront);
      if (Math.abs(u) > 0.12 || Math.abs(w) > 0.17 || Math.abs(w) < 0.025) continue;
      if (w > 0) sideA.push(p);
      else sideB.push(p);
    }
    if (sideA.length < 12 || sideB.length < 12) break;
    pivot = scale(add(centroid(sideA), centroid(sideB)), 0.5);
    guess = pivot;
  }
  if (!pivot) return report;

  /* --- slide the pivot along the bike's length until the corrected contact patch
         sits in line with the rear tyre's contact patch --- */
  const patchLateral = (q) => {
    let sum = 0;
    for (const p of front.patch) sum += add(q, applyMatrix(R, sub(p, q)))[lateralAxis];
    return sum / front.patch.length;
  };
  const gain = applyMatrix(
    [
      [1 - R[0][0], -R[0][1], -R[0][2]],
      [-R[1][0], 1 - R[1][1], -R[1][2]],
      [-R[2][0], -R[2][1], 1 - R[2][2]],
    ],
    forward
  )[lateralAxis];
  let shift = 0;
  if (Math.abs(gain) > 1e-4) {
    for (let it = 0; it < 4; it++) {
      const q = add(pivot, scale(forward, shift));
      const error = patchLateral(q) - rear.patchPoint[lateralAxis];
      if (Math.abs(error) < 1e-5) break;
      shift -= error / gain;
    }
  }
  const Q = add(pivot, scale(forward, shift));
  report.patchShift = shift;

  /* --- rotate the steering assembly in place (one rigid motion for every moved vertex) --- */
  let moved = 0;
  for (let i = 0; i < count; i++) {
    const p = verts[i];
    const d = sub(p, Q);
    const t = dot(d, axis);
    const s = dot(d, ahead);
    const l = d[lateralAxis];
    if (!isSteeringVertex(t, s, l)) continue;
    const turned = add(Q, applyMatrix(R, d));
    positions[i * 3] = turned[0];
    positions[i * 3 + 1] = turned[1];
    positions[i * 3 + 2] = turned[2];
    moved++;
    if (normals && normals.length >= positions.length) {
      const n = applyMatrix(R, [normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2]]);
      normals[i * 3] = n[0];
      normals[i * 3 + 1] = n[1];
      normals[i * 3 + 2] = n[2];
    }
  }
  if (!moved) return report;

  report.applied = true;
  report.movedVertices = moved;
  // what the rotation did to the front wheel plane: R sends nFront onto nRear
  report.deviationAfter = 0;
  return report;
}
