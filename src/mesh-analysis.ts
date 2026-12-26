// Millimetres, Z up, in the build orientation. Exact coordinate matches weld
// STL triangle soup without silently closing narrow gaps between parts.
export type Point3 = readonly [number, number, number];
export type Triangle = readonly [Point3, Point3, Point3];
export const MAX_TRIANGLES = 200_000;
const bedTolerance = 0.01;

function turn(a: Point3, b: Point3, p: Point3) {
  return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
}

// A rigid body can balance when its projected centroid lies inside the
// convex hull of its contact patches. Negative margins mean outside.
function supportMargin(points: Point3[], center: Point3) {
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  function chain(list: Point3[]) {
    const path: Point3[] = [];
    for (const p of list) {
      while (
        path.length >= 2 &&
        turn(path[path.length - 2], path[path.length - 1], p) <= 0
      )
        path.pop();
      path.push(p);
    }
    path.pop();
    return path;
  }
  const hull = chain(points).concat(chain(points.reverse()));
  if (hull.length < 3) return null;
  let margin = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i],
      b = hull[(i + 1) % hull.length];
    margin = Math.min(
      margin,
      turn(a, b, center) / Math.hypot(b[0] - a[0], b[1] - a[1]),
    );
  }
  return margin;
}

export function analyzeMesh(triangles: readonly Triangle[]) {
  if (!triangles.length || triangles.length > MAX_TRIANGLES)
    throw new Error(`Expected 1 to ${MAX_TRIANGLES} triangles.`);
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  const vertices = new Map<string, number>();
  const id = (point: Point3) => {
    if (!point || point.length !== 3)
      throw new Error("Expected three coordinates per vertex.");
    for (let i = 0; i < 3; i++) {
      const value = point[i];
      if (!Number.isFinite(value) || Math.abs(value) > 1_000_000)
        throw new Error("Invalid or out-of-range mesh coordinate.");
      min[i] = Math.min(min[i], value);
      max[i] = Math.max(max[i], value);
    }
    const key = point.join(",");
    const existing = vertices.get(key);
    if (existing !== undefined) return existing;
    const next = vertices.size;
    vertices.set(key, next);
    return next;
  };

  // Union edge-adjacent triangles. Disconnected shells may be cavities or
  // separate parts, so a shared center of mass would be misleading.
  const parent = new Int32Array(triangles.length).fill(-1);
  function root(i: number) {
    while (parent[i] >= 0) {
      if (parent[parent[i]] >= 0) parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  }
  let componentCount = 0,
    boundaryEdges = 0,
    nonManifoldEdges = 0,
    inconsistentEdges = 0;
  const edges = new Map<
    number,
    { face: number; count: number; forward: boolean; conflict: boolean }
  >();
  function edge(a: number, b: number, face: number) {
    const forward = a < b;
    const key = Math.min(a, b) * (3 * MAX_TRIANGLES) + Math.max(a, b);
    const prior = edges.get(key);
    if (!prior) {
      edges.set(key, { face, count: 1, forward, conflict: false });
      boundaryEdges++;
      return;
    }
    let left = root(prior.face),
      right = root(face);
    if (left !== right) {
      if (parent[left] > parent[right]) [left, right] = [right, left];
      parent[left] += parent[right];
      parent[right] = left;
      componentCount--;
    }
    prior.count++;
    if (prior.count === 2) {
      boundaryEdges--;
      prior.conflict = prior.forward === forward;
      if (prior.conflict) inconsistentEdges++;
    } else if (prior.count === 3) {
      nonManifoldEdges++;
      if (prior.conflict) inconsistentEdges--;
    }
  }
  const faces = new Set<string>();
  const patch = () => ({ area: 0, points: new Map<number, Point3>() });
  const bottom = patch(),
    invertedBottom = patch();
  let duplicateTriangles = 0,
    degenerateTriangles = 0;
  let down = 0,
    up = 0,
    volume6 = 0;
  const moments = [0, 0, 0];
  const origin = triangles[0][0];
  for (const [index, triangle] of triangles.entries()) {
    if (triangle.length !== 3)
      throw new Error("Expected three vertices per triangle.");
    const [a, b, c] = triangle;
    const i = id(a),
      j = id(b),
      k = id(c);
    const ux = b[0] - a[0],
      uy = b[1] - a[1],
      uz = b[2] - a[2];
    const vx = c[0] - a[0],
      vy = c[1] - a[1],
      vz = c[2] - a[2];
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    const area2 = Math.hypot(nx, ny, nz);
    if (area2 <= 1e-10) {
      degenerateTriangles++;
      continue;
    }
    const key = [i, j, k].sort((x, y) => x - y).join(",");
    const duplicate = faces.has(key);
    if (duplicate) duplicateTriangles++;
    faces.add(key);
    componentCount++;
    edge(i, j, index);
    edge(j, k, index);
    edge(k, i, index);
    // Signed tetrahedra about a nearby reference keep far-translated
    // meshes numerically stable. A global winding reversal flips both sums.
    const v =
      (a[0] - origin[0]) * nx +
      (a[1] - origin[1]) * ny +
      (a[2] - origin[2]) * nz;
    volume6 += v;
    for (let d = 0; d < 3; d++)
      moments[d] += v * (a[d] + b[d] + c[d] - 3 * origin[d]);
    if (triangle.every((p) => Math.abs(p[2]) <= bedTolerance)) {
      // Keep the top surface of thin parts out of the contact patch.
      if (!duplicate && nz !== 0) {
        const patch = nz < 0 ? bottom : invertedBottom;
        patch.area += Math.abs(nz) / 2;
        patch.points.set(i, a);
        patch.points.set(j, b);
        patch.points.set(k, c);
      }
    } else if (Math.abs(nz) > area2 * Math.SQRT1_2) {
      if (nz < 0) down += area2 / 2;
      else up += area2 / 2;
    }
  }

  const warnings: string[] = [];
  if (degenerateTriangles)
    warnings.push("Zero-area or nearly degenerate triangles detected.");
  if (duplicateTriangles) warnings.push("Duplicate triangles detected.");
  if (boundaryEdges) warnings.push("Open boundary edges detected.");
  if (nonManifoldEdges) warnings.push("Non-manifold edges detected.");
  if (inconsistentEdges)
    warnings.push("Inconsistent triangle winding detected.");
  if (componentCount > 1)
    warnings.push("Multiple disconnected shells. Check each part separately.");
  if (!warnings.length && Math.abs(volume6) < 1e-9)
    warnings.push("No measurable enclosed volume.");
  const solid = warnings.length === 0;
  const contact = volume6 < 0 ? invertedBottom : bottom;
  const bedContactAreaMm2 = solid
    ? contact.area
    : bottom.area + invertedBottom.area;
  if (solid && volume6 < 0) warnings.push("Surface normals appear inverted.");
  if (min[2] < -bedTolerance)
    warnings.push("Geometry extends below the build plate.");
  if (min[2] > bedTolerance)
    warnings.push("Geometry floats above the build plate.");
  else if (!bedContactAreaMm2) warnings.push("No flat bed contact detected.");

  const centerOfMassMm: Point3 | null = solid
    ? [
        origin[0] + moments[0] / (4 * volume6),
        origin[1] + moments[1] / (4 * volume6),
        origin[2] + moments[2] / (4 * volume6),
      ]
    : null;
  const stabilityMarginMm =
    centerOfMassMm && Math.abs(min[2]) <= bedTolerance
      ? supportMargin([...contact.points.values()], centerOfMassMm)
      : null;
  const tippingAngleDeg =
    stabilityMarginMm !== null && centerOfMassMm && centerOfMassMm[2] > 0
      ? (Math.atan2(Math.max(0, stabilityMarginMm), centerOfMassMm[2]) * 180) /
        Math.PI
      : null;
  if (stabilityMarginMm !== null && stabilityMarginMm <= 0)
    warnings.push(
      "Center of mass projects on or outside the bed-contact footprint.",
    );
  else if (tippingAngleDeg !== null && tippingAngleDeg < 5)
    warnings.push("Small tipping angle. Consider a wider base or brim.");
  const overhangAreaMm2 = solid ? (volume6 < 0 ? up : down) : null;
  if (overhangAreaMm2)
    warnings.push(
      "Downward faces exceed 45 degrees from vertical. Check bridging and supports.",
    );
  return {
    triangleCount: triangles.length,
    boundsMm: { min, max, size: max.map((x, i) => x - min[i]) },
    componentCount,
    duplicateTriangles,
    degenerateTriangles,
    boundaryEdges,
    nonManifoldEdges,
    inconsistentEdges,
    bedContactAreaMm2,
    volumeMm3: solid ? Math.abs(volume6) / 6 : null,
    centerOfMassMm,
    stabilityMarginMm,
    tippingAngleDeg,
    overhangAreaMm2,
    assumptions:
      "Uniform solid, bed at Z=0 (0.01 mm tolerance). Geometric estimates only. No self-intersection, strength, adhesion or slicer support simulation.",
    warnings,
  };
}
