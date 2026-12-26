// Local evaluation only. FilamentColors.xyz swatch API (CC BY 4.0).
// Pass downloaded page files as arguments. No product data is redistributed.
import { readFileSync } from "node:fs";
import { candidates } from "../dist/discovery.js";
import assert from "node:assert/strict";
const records = process.argv
  .slice(2)
  .flatMap((path) => JSON.parse(readFileSync(path, "utf8")).results);
assert.ok(records.length >= 100);
const variants = records.map((r) => ({
  filamentId: String(r.id),
  name: r.color_name,
  brand: r.manufacturer.name,
  material_type: r.filament_type.name,
  color: "#" + r.hex_color,
  colors: [],
  colorName: r.color_name,
  diameter: null,
}));
const timings = [];
let found = 0,
  first = 0,
  swatches = 0;
for (const v of variants) {
  const start = performance.now();
  const matches = candidates(variants, {
    brand: v.brand,
    material: v.material_type,
    colorName: v.colorName,
  });
  timings.push(performance.now() - start);
  const match = matches.find((m) => m.id === v.filamentId);
  if (match) found++;
  if (matches[0]?.id === v.filamentId) first++;
  if (match?.swatches.length) swatches++;
}
timings.sort((a, b) => a - b);
console.log({
  source: "FilamentColors.xyz API, CC BY 4.0",
  rows: variants.length,
  brands: new Set(variants.map((r) => r.brand)).size,
  duplicateIds:
    variants.length - new Set(variants.map((r) => r.filamentId)).size,
  amazonLinks: records.filter((r) => r.amazon_purchase_link).length,
  manufacturerLinks: records.filter((r) => r.mfr_purchase_link).length,
  exactAttributeRecallCount: found,
  first,
  swatches,
  localFilterP95ms: timings[Math.ceil(0.95 * timings.length) - 1],
});
