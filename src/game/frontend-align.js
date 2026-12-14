/**
 * Straightens the motorcycle's front assembly.
 *
 * The supplied asset (public/model-light.glb) is modelled with its steering
 * assembly posed mid-turn: the front wheel's plane sits ~18-20 deg away from the
 * rear wheel's, so the fork and steering neck read as "tilted" even when the bike
 * is standing still. The frame, tank and rear wheel are modelled straight and the
 * bike is upright, so the pose - not the scene - is what looks wrong.
 *
 * The correction is a single rigid rotation of the front assembly back about the
 * steering axis. That is exactly the motion steering itself performs, so nothing
 * is scaled, sheared or moved vertex-by-vertex: geometry is not distorted, and
 * the parts that do not steer (frame, tank, engine, rear wheel) never move.
 *
 * Everything here works in the mesh's own local space. Axis roles (length, up,
 * lateral) are detected from the bounding box, and the misaligned end is the end
 * whose wheel plane deviates most from the lateral axis, so no hard-coded
 * orientation is assumed.
 */

const RAD_TO_DEG = 180 / Math.PI;

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function normalize(v) {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}

function unit(index) {
  const v = [0, 0, 0];
  v[index] = 1;
  return v;
}

/** Jacobi eigen decomposition of a symmetric 3x3 matrix given as [xx, xy, xz, yy, yz, zz]. */
function eigenSymmetric3([xx, xy, xz, yy, yz, zz]) {
  const a = [[xx, xy, xz], [xy, yy, yz], [xz, yz, zz]];
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

  for (let sweep = 0; sweep < 32; sweep += 1) {
    if (Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]) < 1e-15) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(a[p][q]) < 1e-18) continue;
      const theta = 0.5 * Math.atan2(2 * a[p][q], a[q][q] - a[p][p]);
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      const app = a[p][p];
      const aqq = a[q][q];
      const apq = a[p][q];
      a[p][p] = c * c * app - 2 * s * c * apq + s * s * aqq;
      a[q][q] = s * s * app + 2 * s * c * apq + c * c * aqq;
      a[p][q] = 0;
      a[q][p] = 0;
      for (let k = 0; k < 3; k += 1) {
        if (k === p || k === q) continue;
        const akp = a[k][p];
        const akq = a[k][q];
        a[k][p] = c * akp - s * akq;
        a[p][k] = a[k][p];
        a[k][q] = s * akp + c * akq;
        a[q][k] = a[k][q];
      }
      for (let k = 0; k < 3; k += 1) {
        const vkp = v[k][p];
        const vkq = v[k][q];
        v[k][p] = c * vkp - s * vkq;
        v[k][q] = s * vkp + c * vkq;
      }
    }
  }

  return { values: [a[0][0], a[1][1], a[2][2]], vectors: v };
}

/** Plane normal of a vertex subset: the smallest-variance direction of a disc. */
function discNormal(positions, list) {
  const n = list.length;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const i of list) {
    cx += positions[i * 3];
    cy += positions[i * 3 + 1];
    cz += positions[i * 3 + 2];
  }
  cx /= n;
  cy /= n;
  cz /= n;

  let xx = 0;
  let xy = 0;
  let xz = 0;
  let yy = 0;
  let yz = 0;
  let zz = 0;
  for (const i of list) {
    const dx = positions[i * 3] - cx;
    const dy = positions[i * 3 + 1] - cy;
    const dz = positions[i * 3 + 2] - cz;
    xx += dx * dx;
    xy += dx * dy;
    xz += dx * dz;
    yy += dy * dy;
    yz += dy * dz;
    zz += dz * dz;
  }

  const { values, vectors } = eigenSymmetric3([xx / n, xy / n, xz / n, yy / n, yz / n, zz / n]);
  let smallest = 0;
  for (let i = 1; i < 3; i += 1) if (values[i] < values[smallest]) smallest = i;

  return {
    center: [cx, cy, cz],
    normal: normalize([vectors[0][smallest], vectors[1][smallest], vectors[2][smallest]]),
    values,
  };
}

function rotatePoints(positions, list, pivot, axis, angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const [ux, uy, uz] = axis;
  for (const i of list) {
    const px = positions[i * 3] - pivot[0];
    const py = positions[i * 3 + 1] - pivot[1];
    const pz = positions[i * 3 + 2] - pivot[2];
    const cx = uy * pz - uz * py;
    const cy = uz * px - ux * pz;
    const cz = ux * py - uy * px;
    const along = ux * px + uy * py + uz * pz;
    positions[i * 3] = pivot[0] + px * c + cx * s + ux * along * (1 - c);
    positions[i * 3 + 1] = pivot[1] + py * c + cy * s + uy * along * (1 - c);
    positions[i * 3 + 2] = pivot[2] + pz * c + cz * s + uz * along * (1 - c);
  }
}

function rotateDirections(normals, list, axis, angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const [ux, uy, uz] = axis;
  for (const i of list) {
    const px = normals[i * 3];
    const py = normals[i * 3 + 1];
    const pz = normals[i * 3 + 2];
    const cx = uy * pz - uz * py;
    const cy = uz * px - ux * pz;
    const cz = ux * py - uy * px;
    const along = ux * px + uy * py + uz * pz;
    normals[i * 3] = px * c + cx * s + ux * along * (1 - c);
    normals[i * 3 + 1] = py * c + cy * s + uy * along * (1 - c);
    normals[i * 3 + 2] = pz * c + cz * s + uz * along * (1 - c);
  }
}

/**
 * @param {Float32Array} positions  xyz per vertex, mutated in place
 * @param {Float32Array|null} normals  xyz per vertex, mutated in place
 * @param {ArrayLike<number>} indices  triangle indices
 * @param {{endRatio?: number, bottomRatio?: number, lateralLimitRatio?: number, minCorrectionDeg?: number}} [options]
 * @returns {object} report describing what was measured and moved
 */
export function straightenFrontEnd(positions, normals, indices, options = {}) {
  const {
    endRatio = 0.28,
    bottomRatio = 0.23,
    lateralLimitRatio = 0.46,
    minCorrectionDeg = 2,
  } = options;

  const count = positions.length / 3;
  if (!count || !indices || !indices.length) {
    return { applied: false, reason: 'no geometry' };
  }

  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i += 1) {
    for (let k = 0; k < 3; k += 1) {
      const value = positions[i * 3 + k];
      if (value < min[k]) min[k] = value;
      if (value > max[k]) max[k] = value;
    }
  }

  const extent = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const lateralAxis = extent.indexOf(Math.min(...extent));
  const lengthAxis = extent.indexOf(Math.max(...extent));
  const upAxis = 3 - lateralAxis - lengthAxis;
  const lateralUnit = unit(lateralAxis);
  const upUnit = unit(upAxis);
  const lengthUnit = unit(lengthAxis);

  const centre = [0, 1, 2].map((k) => (min[k] + max[k]) / 2);
  const lengthSpan = extent[lengthAxis];
  const upSpan = extent[upAxis];
  const lateralLimit = extent[lateralAxis] * lateralLimitRatio;
  const bottomLimit = min[upAxis] + upSpan * bottomRatio;

  /* The wheel of one end is a disc: its plane normal is the axle direction. */
  const measureEnd = (side) => {
    const list = [];
    for (let i = 0; i < count; i += 1) {
      if (Math.abs(positions[i * 3 + lateralAxis]) > lateralLimit) continue;
      if (positions[i * 3 + upAxis] > bottomLimit) continue;
      const along = positions[i * 3 + lengthAxis];
      const inEnd = side < 0
        ? along < min[lengthAxis] + lengthSpan * endRatio
        : along > max[lengthAxis] - lengthSpan * endRatio;
      if (inEnd) list.push(i);
    }
    if (list.length < 50) return null;
    const disc = discNormal(positions, list);
    const deviationDeg = Math.acos(Math.min(1, Math.abs(dot(disc.normal, lateralUnit)))) * RAD_TO_DEG;
    return { side, list, normal: disc.normal, center: disc.center, deviationDeg };
  };

  const ends = [measureEnd(-1), measureEnd(1)].filter(Boolean);
  if (ends.length < 2) {
    return { applied: false, reason: 'could not measure both wheels' };
  }

  ends.sort((a, b) => b.deviationDeg - a.deviationDeg);
  const front = ends[0];
  const rear = ends[1];

  if (front.deviationDeg < minCorrectionDeg) {
    return {
      applied: false,
      reason: 'front wheel already aligned',
      frontDeviationDeg: front.deviationDeg,
      rearDeviationDeg: rear.deviationDeg,
    };
  }

  /* Target: the front wheel plane parallel to the lateral axis (straight, upright). */
  const target = unit(lateralAxis);
  target[lateralAxis] = Math.sign(front.normal[lateralAxis]) || 1;

  /*
   * Steering axis: perpendicular to the (steering-invariant) axle and lying in the
   * up/length plane, i.e. raked back like a real head tube.
   */
  const normalUp = dot(front.normal, upUnit);
  const normalLength = dot(front.normal, lengthUnit);
  if (Math.abs(normalLength) < 1e-6) {
    return { applied: false, reason: 'degenerate steering axis' };
  }
  let axis = normalize([
    upUnit[0] * normalLength - lengthUnit[0] * normalUp,
    upUnit[1] * normalLength - lengthUnit[1] * normalUp,
    upUnit[2] * normalLength - lengthUnit[2] * normalUp,
  ]);
  if (axis[upAxis] < 0) axis = [-axis[0], -axis[1], -axis[2]];

  const angle = Math.atan2(dot(cross(front.normal, target), axis), dot(front.normal, target));

  /* Pivot on the steering axis, at the neck: the head tube stays put, the wheel swings back. */
  const neck = [];
  for (let i = 0; i < count; i += 1) {
    if (Math.abs(positions[i * 3 + lateralAxis]) > extent[lateralAxis] * 0.18) continue;
    if (positions[i * 3 + upAxis] < min[upAxis] + upSpan * 0.78) continue;
    const along = positions[i * 3 + lengthAxis];
    if (front.side < 0 ? along > centre[lengthAxis] : along < centre[lengthAxis]) continue;
    neck.push(i);
  }
  const pivot = [0, 0, 0];
  if (neck.length > 20) {
    for (const i of neck) {
      pivot[0] += positions[i * 3];
      pivot[1] += positions[i * 3 + 1];
      pivot[2] += positions[i * 3 + 2];
    }
    pivot[0] /= neck.length;
    pivot[1] /= neck.length;
    pivot[2] /= neck.length;
  } else {
    pivot[0] = front.center[0];
    pivot[1] = front.center[1];
    pivot[2] = front.center[2];
  }
  pivot[lateralAxis] = 0;

  /* Connected parts, so whole components move together and nothing is torn. */
  const parent = new Int32Array(count);
  for (let i = 0; i < count; i += 1) parent[i] = i;
  const find = (start) => {
    let node = start;
    while (parent[node] !== node) {
      parent[node] = parent[parent[node]];
      node = parent[node];
    }
    return node;
  };
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = find(indices[t]);
    const b = find(indices[t + 1]);
    if (a !== b) parent[a] = b;
    const c = find(indices[t + 1]);
    const d = find(indices[t + 2]);
    if (c !== d) parent[c] = d;
  }

  const groups = new Map();
  for (let i = 0; i < count; i += 1) {
    const root = find(i);
    let group = groups.get(root);
    if (!group) {
      group = [];
      groups.set(root, group);
    }
    group.push(i);
  }

  const cutAlong = pivot[lengthAxis] - front.side * 0.02;
  const controlHeight = min[upAxis] + upSpan * 0.83;
  const controlDepth = centre[lengthAxis] + (front.side < 0 ? 0.10 : -0.10);
  const moved = [];
  let movedComponents = 0;

  for (const group of groups.values()) {
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const i of group) {
      cx += positions[i * 3];
      cy += positions[i * 3 + 1];
      cz += positions[i * 3 + 2];
    }
    const size = group.length;
    const centroid = [cx / size, cy / size, cz / size];
    const along = centroid[lengthAxis];

    const steersWithFork = front.side < 0 ? along < cutAlong : along > cutAlong;
    const handlebarControls = centroid[upAxis] > controlHeight
      && (front.side < 0 ? along < controlDepth : along > controlDepth);

    if (steersWithFork || handlebarControls) {
      movedComponents += 1;
      for (const i of group) moved.push(i);
    }
  }

  rotatePoints(positions, moved, pivot, axis, angle);
  if (normals) rotateDirections(normals, moved, axis, angle);

  const after = measureEnd(front.side);
  const residualDeg = after ? after.deviationDeg : NaN;

  return {
    applied: true,
    correctionDeg: angle * RAD_TO_DEG,
    axis,
    pivot,
    movedVertices: moved.length,
    movedComponents,
    totalComponents: groups.size,
    frontEnd: front.side < 0 ? 'min' : 'max',
    beforeDeg: front.deviationDeg,
    rearDeg: rear.deviationDeg,
    residualDeg,
  };
}
