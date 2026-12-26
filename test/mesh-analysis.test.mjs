import test from "node:test";
import assert from "node:assert/strict";
import { analyzeMesh, MAX_TRIANGLES } from "../dist/mesh-analysis.js";

// Unit square footprint, top translated in X to exercise overhangs and tipping.
function prism(height = 1, offset = 0) {
  const p = [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
    [0, 1, 0],
  ];
  p.push(...p.map(([x, y]) => [x + offset, y, height]));
  return [
    [0, 3, 2, 1],
    [4, 5, 6, 7],
    [0, 1, 5, 4],
    [1, 2, 6, 5],
    [2, 3, 7, 6],
    [3, 0, 4, 7],
  ].flatMap(([a, b, c, d]) => [
    [p[a], p[b], p[c]],
    [p[a], p[c], p[d]],
  ]);
}
function move(mesh, x, y, z) {
  return mesh.map((t) => t.map(([a, b, c]) => [x + a, y + b, z + c]));
}
test("closed cube has accurate contact, centroid, volume and static support", () => {
  const r = analyzeMesh(move(prism(), 900000, -500000, 0));
  assert.deepEqual(r.warnings, []);
  assert.equal(r.componentCount, 1);
  assert.deepEqual(r.boundsMm.size, [1, 1, 1]);
  assert.equal(r.volumeMm3, 1);
  assert.deepEqual(r.centerOfMassMm, [900000.5, -499999.5, 0.5]);
  assert.equal(r.bedContactAreaMm2, 1);
  assert.equal(r.overhangAreaMm2, 0);
  assert.equal(r.stabilityMarginMm, 0.5);
  assert.equal(r.tippingAngleDeg, 45);
});
test("overhang and tipping estimate handles either global winding", () => {
  const slanted = prism(1, 2);
  for (const mesh of [slanted, slanted.map((t) => t.slice().reverse())]) {
    const r = analyzeMesh(mesh);
    assert.equal(r.overhangAreaMm2, Math.sqrt(5));
    assert.equal(r.stabilityMarginMm, -0.5);
    assert.equal(r.tippingAngleDeg, 0);
    assert.match(r.warnings.join(" "), /outside.*supports/);
    assert.equal(
      r.warnings.some((s) => s.includes("inverted")),
      mesh !== slanted,
    );
  }
  assert.match(analyzeMesh(prism(30)).warnings.join(), /Small tipping angle/);
});
test("open, degenerate, duplicated, and flipped triangles are flagged", () => {
  const cube = prism();
  const open = analyzeMesh(cube.slice(1));
  assert.equal(open.boundaryEdges, 3);
  assert.equal(open.volumeMm3, null);
  const duplicate = analyzeMesh([...cube, cube[0].slice().reverse()]);
  assert.equal(duplicate.duplicateTriangles, 1);
  assert.equal(duplicate.nonManifoldEdges, 3);
  assert.equal(duplicate.inconsistentEdges, 0);
  const flipped = analyzeMesh([cube[0].slice().reverse(), ...cube.slice(1)]);
  assert.equal(flipped.inconsistentEdges, 3);
  assert.equal(flipped.overhangAreaMm2, null);
  const bad = analyzeMesh([
    [
      [0, 0, 0],
      [1, 0, 0],
      [2, 0, 0],
    ],
  ]);
  assert.equal(bad.degenerateTriangles, 1);
  assert.equal(bad.centerOfMassMm, null);
});
test("floating, embedded and disconnected parts never share a stability estimate", () => {
  const cube = prism(),
    air = move(cube, 0, 0, 2),
    below = move(cube, 0, 0, -0.25);
  assert.match(analyzeMesh(air).warnings.join(), /floats/);
  assert.match(analyzeMesh(below).warnings.join(), /below/);
  const mixed = analyzeMesh([...cube, ...air]);
  assert.equal(mixed.componentCount, 2);
  assert.equal(mixed.volumeMm3, null);
  for (const r of [analyzeMesh(air), analyzeMesh(below), mixed])
    assert.equal(r.stabilityMarginMm, null);
});
test("input limits apply before analysis", () => {
  assert.throws(() => analyzeMesh([]), /triangles/);
  assert.throws(() => analyzeMesh(Array(MAX_TRIANGLES + 1)), /triangles/);
  for (const bad of [NaN, Infinity, 1000001])
    assert.throws(
      () =>
        analyzeMesh([
          [
            [bad, 0, 1],
            [0, 0, 0],
            [1, 1, 1],
          ],
        ]),
      /coordinate/,
    );
});
test("bed tolerance does not double-count the top of a thin part", () => {
  const thin = prism(0.005);
  assert.equal(analyzeMesh(thin).bedContactAreaMm2, 1);
  assert.equal(
    analyzeMesh(thin.map((t) => t.slice().reverse())).bedContactAreaMm2,
    1,
  );
});
