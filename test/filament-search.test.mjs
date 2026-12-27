import test from "node:test";
import assert from "node:assert/strict";
import { search, compatibility, confidence } from "../dist/filament/search.js";
import { sampleProviders } from "../dist/filament/index.js";
import { queryInput } from "../dist/filament/contract.js";

const now = Date.UTC(2026, 11, 26);
const p = sampleProviders(() => now);
const [printer] = await p.printers();
const pla = await p.filaments("PLA");
const ask = (extra) =>
  queryInput.parse({
    material: "PLA",
    hex: "#663399",
    finish: "matte",
    netWeightGrams: 1000,
    ...extra,
  });
const run = (extra, rows = pla) => search(rows, ask(extra), printer, now);
const ids = (list) => list.map((c) => c.id);

test("the example request keeps catalog order and puts a spool that cannot fit last", () => {
  const { matches, near, hidden } = run();
  assert.deepEqual(ids(matches), [
    "tessel-royal-violet",
    "northline-iris",
    "fathom-plum-night",
    "coilworks-amethyst",
    "fathom-lilac",
    "bulk-grape",
  ]);
  assert.equal(matches.at(-1).compatibility.verdict, "incompatible");
  assert.deepEqual(
    near.map((c) => c.misses),
    [["Silk, not matte"], ["750 g, not 1 kg"]],
  );
  assert.equal(hidden, 0);
});
test("an exact color in the wrong finish is never presented as a match", () => {
  assert.ok(!ids(run().matches).includes("northline-regal"));
  assert.equal(run({ finish: "silk" }).matches[0].id, "northline-regal");
});
test("a price limit does not pass unpriced or foreign-currency filament", () => {
  assert.deepEqual(ids(run({ maxPrice: 22 }).matches), [
    "tessel-royal-violet",
    "northline-iris",
    "bulk-grape",
  ]);
  assert.equal(run({ maxPrice: 22, currency: "EUR" }).matches.length, 0);
});
test("price sort uses cost per kg and leaves unknown prices behind known ones", () => {
  assert.deepEqual(ids(run({ sort: "price" }).matches), [
    "northline-iris",
    "tessel-royal-violet",
    "fathom-plum-night",
    "fathom-lilac",
    "coilworks-amethyst",
    "bulk-grape",
  ]);
});
test("old prices are marked and brand refinement keeps other brands selectable", () => {
  const r = run({ brand: "fathom" });
  assert.deepEqual(ids(r.matches), ["fathom-plum-night", "fathom-lilac"]);
  assert.equal(r.matches[0].offer.stale, true);
  assert.deepEqual(r.brands, ["Coilworks", "Fathom", "Northline", "Tessel"]);
});
test("missing facts lower confidence and never read as a match or a fit", () => {
  const f = {
    ...pla[0],
    finish: null,
    netWeightGrams: null,
    nozzleMinC: null,
    color: { ...pla[0].color, source: "photo" },
    spool: { widthMm: null, outerDiameterMm: null, cardboard: null },
  };
  assert.equal(confidence(f).level, "low");
  assert.equal(compatibility(f, printer).verdict, "check");
  assert.equal(compatibility(f, undefined).verdict, "unknown");
  assert.equal(run({}, [f]).matches.length, 0);
});
test("diameter, material and temperature each block an AMS fit", () => {
  for (const change of [
    { diameterMm: 2.85 },
    { material: "PA" },
    { nozzleMinC: 320 },
  ])
    assert.equal(
      compatibility({ ...pla[0], ...change }, printer).verdict,
      "incompatible",
    );
});
