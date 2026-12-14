/**
 * Straightens the motorcycle's front assembly.
 *
 * The supplied asset (public/model-light.glb) is modelled with its steering
 * assembly posed mid-turn: measured from the tyre contact arcs, the front wheel's
 * axle sits 25.9 deg away from the rear wheel's, so the fork and steering neck read
 * as "tilted" even when the bike stands still. The frame, tank and rear wheel are
 * modelled straight, upright and mirror-symmetric, and the scene adds no rotation at
 * rest, so the deviation is baked into the model's pose rather than produced by the
 * game's transforms.
 *
 * This module undoes that pose with the one motion a real bike performs: a rigid
 * rotation of the steering assembly about its steering axis. Everything is measured
 * from the geometry itself - no hand-tuned angles, no scaling, no shearing:
 *
 *   1. The two wheels are located from their tyre contact arcs. A plane fit through
 *      an arc gives that wheel's axle direction; a circle fit gives its axle centre.
 *   2. The wheel that deviates from the other is the posed one. The steering axis is
 *      the direction perpendicular to both axle directions, oriented upward; the
 *      correction angle is the angle between the two axle directions.
 *   3. The axis is placed so the corrected wheel lands on the same track as the
 *      straight wheel, which is the geometric condition for a motorcycle standing
 *      straight.
 *   4. The steering assembly - the mesh parts in front of that axis - is rotated
 *      rigidly. The frame, tank, seat and rear wheel are left bit-identical.
 *
 * Pure JavaScript with no three.js dependency so it can also be checked in Node.
 */

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
function scale(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function length(a) { return Math.hypot(a[0], a[1], a[2]); }
function unit(a) { const n = length(a) || 1; return [a[0] / n, a[1] / n, a[2] / n]; }

/** Eigen-decomposition of a symmetric 3x3 matrix (cyclic Jacobi), sorted descending. */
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
 * Locates a wheel from the arc of its tyre that touches the ground.
 * The contact arc lies in the wheel's plane, so a plane fit gives the axle
 * direction and a circle fit gives the axle centre and tyre radius.
 */
function measureWheel(points, axisIndex, lateralIndex, upIndex, lo, hi, lateralCentre, halfWidth) {
  const band = [];
  let lowest = Infinity;
  for (const p of points) {
    const along = p[axisIndex];
    const lateral = p[lateralIndex] - lateralCentre;
    if (along >= lo && along <= hi && Math.abs(lateral) <= halfWidth && p[upIndex] < lowest) {
      lowest = p[upIndex];
    }
  }
  if (!Number.isFinite(lowest)) return null;
  for (const p of points) {
    const along = p[axisIndex];
    const lateral = p[lateralIndex] - lateralCentre;
    if (along >= lo && along <= hi && Math.abs(lateral) <= halfWidth && p[upIndex] < lowest + 0.13) {
      band.push(p);
    }
  }
  if (band.length < 60) return null;

  const centre = [0, 0, 0];
  for (const p of band) { centre[0] += p[0]; centre[1] += p[1]; centre[2] += p[2]; }
  for (let k = 0; k < 3; k++) centre[k] /= band.length;

  const cov = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of band) {
    const d = sub(p, centre);
    for (let r = 0; r < 3; r++) for (let s = 0; s < 3; s++) cov[r][s] += d[r] * d[s];
  }
  for (let r = 0; r < 3; r++) for (let s = 0; s < 3; s++) cov[r][s] /= band.length;
  const eigen = eigenSymmetric3(cov);
  let normal = unit(eigen[2].vec);              // smallest spread = plane normal = axle
  if (normal[lateralIndex] < 0) normal = scale(normal, -1);   // orient toward +lateral

  /* circle fit inside the wheel plane -> axle centre */
  const u = unit(eigen[0].vec);
  const w = unit(cross(normal, u));
  let Sx = 0, Sy = 0, Sxx = 0, Syy = 0, Sxy = 0, Sz = 0, Sxz = 0, Syz = 0;
  const flat = band.map((p) => {
    const d = sub(p, centre);
    const x = dot(d, u);
    const y = dot(d, w);
    const z = x * x + y * y;
    Sx += x; Sy += y; Sxx += x * x; Syy += y * y; Sxy += x * y;
    Sz += z; Sxz += x * z; Syz += y * z;
    return [x, y];
  });
  const n = flat.length;
  const A = [[Sxx, Sxy, Sx], [Sxy, Syy, Sy], [Sx, Sy, n]];
  const b = [-Sxz, -Syz, -Sz];
  const det3 = (m) =>
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
    m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
    m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const D = det3(A);
  let axle = add(centre, add(scale(u, 0), scale(w, 0)));
  if (Math.abs(D) > 1e-12) {
    const sol = [0, 1, 2].map((col) => {
      const m = A.map((row) => row.slice());
      for (let r = 0; r < 3; r++) m[r][col] = b[r];
      return det3(m) / D;
    });
    const cx = -sol[0] / 2;
    const cy = -sol[1] / 2;
    axle = add(centre, add(scale(u, cx), scale(w, cy)));
  }

  return { normal, axle, centre, lowest, count: band.length };
}

/**
 * Rotates the posed steering assembly of a motorcycle mesh back onto the frame.
 *
 * @param {Float32Array} positions  vertex positions, modified in place
 * @param {Float32Array|null} normals  vertex normals, modified in place (may be null)
 * @param {ArrayLike<number>|null} indices  triangle indices used for connectivity
 * @returns {{applied: boolean, turnedDeg: number, rakeDeg: number, movedVertices: number, deviationBefore: number, deviationAfter: number}}
 */
export function straightenFrontEnd(positions, normals, indices) {
  const report = {
    applied: false,
    turnedDeg: 0,
    rakeDeg: 0,
    movedVertices: 0,
    deviationBefore: 0,
    deviationAfter: 0,
  };
  const vertexCount = positions.length / 3;
  if (!vertexCount) return report;

  /* --- model axes: longest extent runs along the bike, shortest is lateral --- */
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < vertexCount; i++) {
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
  const lateralCentre = (min[lateralAxis] + max[lateralAxis]) / 2;
  const halfWidth = extent[lateralAxis] * 0.34;

  const points = new Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) {
    points[i] = [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
  }

  /* --- measure both wheels --- */
  const mid = (min[lengthAxis] + max[lengthAxis]) / 2;
  const lowHalf = measureWheel(points, lengthAxis, lateralAxis, upAxis, min[lengthAxis], mid, lateralCentre, halfWidth);
  const highHalf = measureWheel(points, lengthAxis, lateralAxis, upAxis, mid, max[lengthAxis], lateralCentre, halfWidth);
  if (!lowHalf || !highHalf) return report;

  /* the wheel that deviates from the other is the one modelled mid-turn */
  const deviation = (a, b) => Math.acos(clamp(Math.abs(dot(a, b)), -1, 1));
  const turnOfLow = deviation(lowHalf.normal, highHalf.normal);
  report.deviationBefore = turnOfLow;
  if (turnOfLow < 0.052) return report;                 // < 3 deg: already straight

  /* the straighter wheel is the reference */
  const straightRef = Math.abs(lowHalf.normal[lateralAxis]) >= Math.abs(highHalf.normal[lateralAxis]);
  const reference = straightRef ? lowHalf : highHalf;
  const posed = straightRef ? highHalf : lowHalf;

  /* --- steering axis: perpendicular to both axles, oriented upward --- */
  let axis = unit(cross(posed.normal, reference.normal));
  if (!Number.isFinite(axis[0]) || length(axis) < 0.5) return report;
  if (axis[upAxis] < 0) axis = scale(axis, -1);
  report.rakeDeg = Math.atan2(Math.abs(axis[lengthAxis]), axis[upAxis]);

  /* --- correction angle: rotate the posed axle onto the reference axle --- */
  const angle = Math.acos(clamp(dot(posed.normal, reference.normal), -1, 1));
  const plus = applyMatrix(rotationMatrix(axis, angle), posed.normal);
  const minus = applyMatrix(rotationMatrix(axis, -angle), posed.normal);
  const psi = length(sub(plus, reference.normal)) <= length(sub(minus, reference.normal)) ? angle : -angle;
  const rotation = rotationMatrix(axis, psi);

  /* --- place the axis so the corrected wheel sits on the straight wheel's track --- */
  const upDir = [0, 0, 0]; upDir[upAxis] = 1;
  const lengthDir = [0, 0, 0]; lengthDir[lengthAxis] = 1;
  let inPlane = unit(sub(scale(lengthDir, axis[lengthAxis]), scale(upDir, axis[upAxis])));
  inPlane = unit(sub(inPlane, scale(axis, dot(inPlane, axis))));   // keep it perpendicular to the axis

  const rotatedInPlane = applyMatrix(rotation, inPlane);
  const lateralGain = rotatedInPlane[lateralAxis] - inPlane[lateralAxis];
  const lateralAxisVec = [0, 0, 0]; lateralAxisVec[lateralAxis] = 1;
  let offset = 0;
  if (Math.abs(lateralGain) > 1e-3) {
    offset = (posed.axle[lateralAxis] - reference.axle[lateralAxis]) / lateralGain;
    offset = clamp(offset, -0.15, 0.15);
  }
  const pivot = add(posed.axle, scale(inPlane, offset));

  /* --- steering assembly: mesh parts in front of the axis --- */
  const frontSign = Math.sign(dot(sub(posed.axle, pivot), lengthDir)) || 1;
  const pivotAlong = dot(pivot, lengthDir);
  const pivotUp = dot(pivot, upDir);
  const margin = extent[lengthAxis] * 0.012;

  /* connected components from triangle connectivity, welded by position */
  const parent = new Int32Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) parent[i] = i;
  const find = (x) => {
    let root = x;
    while (parent[root] !== root) root = parent[root];
    while (parent[x] !== root) { const next = parent[x]; parent[x] = root; x = next; }
    return root;
  };
  const union = (a, b) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  if (indices && indices.length) {
    for (let t = 0; t + 2 < indices.length; t += 3) {
      union(indices[t], indices[t + 1]);
      union(indices[t + 1], indices[t + 2]);
    }
  } else {
    for (let i = 0; i + 2 < vertexCount; i += 3) { union(i, i + 1); union(i + 1, i + 2); }
  }

  const sums = new Map();
  for (let i = 0; i < vertexCount; i++) {
    const root = find(i);
    let entry = sums.get(root);
    if (!entry) sums.set(root, entry = { n: 0, l: 0, u: 0 });
    entry.n += 1;
    entry.l += dot(points[i], lengthDir);
    entry.u += dot(points[i], upDir);
  }

  const steers = new Set();
  /* the axis is raked, so "in front of the axis" must be tested at each part's own height */
  const axisSlope = axis[upAxis] > 1e-6 ? axis[lengthAxis] / axis[upAxis] : 0;
  for (const [root, entry] of sums) {
    const l = entry.l / entry.n;
    const u = entry.u / entry.n;
    const axisAlong = pivotAlong + (u - pivotUp) * axisSlope;
    if ((l - axisAlong) * frontSign > margin) steers.add(root);
  }

  /* --- apply one rigid rotation to the steering assembly --- */
  const translation = scale(sub(inPlane, rotatedInPlane), offset);
  let moved = 0;
  for (let i = 0; i < vertexCount; i++) {
    if (!steers.has(find(i))) continue;
    const p = points[i];
    const local = sub(p, posed.axle);
    const next = add(posed.axle, add(applyMatrix(rotation, local), translation));
    positions[i * 3] = next[0];
    positions[i * 3 + 1] = next[1];
    positions[i * 3 + 2] = next[2];
    if (normals && normals.length >= positions.length) {
      const n = applyMatrix(rotation, [normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2]]);
      normals[i * 3] = n[0];
      normals[i * 3 + 1] = n[1];
      normals[i * 3 + 2] = n[2];
    }
    moved += 1;
  }
  if (!moved) return report;

  report.applied = true;
  report.turnedDeg = (psi * 180) / Math.PI;
  report.movedVertices = moved;

  /* re-measure to report the residual */
  for (let i = 0; i < vertexCount; i++) {
    points[i][0] = positions[i * 3];
    points[i][1] = positions[i * 3 + 1];
    points[i][2] = positions[i * 3 + 2];
  }
  const after = measureWheel(points, lengthAxis, lateralAxis, upAxis, min[lengthAxis], mid, lateralCentre, halfWidth);
  if (after) report.deviationAfter = deviation(after.normal, reference.normal);
  return report;
}
