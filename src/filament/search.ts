import type { Filament, Printer, Query } from "./contract.js";

const staleAfterMs = 7 * 24 * 60 * 60 * 1000;

export const weightLabel = (grams: number) =>
  grams >= 1000 ? `${Number((grams / 1000).toFixed(2))} kg` : `${grams} g`;

/** How much of the match rests on published facts, not how good the match is. */
export function confidence(f: Filament) {
  const gaps = [
    f.color.source === "photo" && "Color estimated from a product photo",
    f.finish === null && "Finish not listed",
    f.netWeightGrams === null && "Weight not listed",
  ].filter((x) => x !== false);
  const level: "high" | "medium" | "low" =
    gaps.length === 0 ? "high" : gaps.length === 1 ? "medium" : "low";
  const basis =
    f.color.source === "measured"
      ? "Color measured from a sample"
      : f.color.source === "maker"
        ? "Color published by the maker"
        : undefined;
  return { level, reasons: basis ? [basis, ...gaps] : gaps };
}

type Check = { level: "ok" | "check" | "block"; text: string };
export type Compatibility = {
  verdict: "compatible" | "check" | "incompatible" | "unknown";
  checks: Check[];
};

export function compatibility(
  f: Filament,
  printer: Printer | undefined,
): Compatibility {
  if (!printer) return { verdict: "unknown", checks: [] };
  const checks: Check[] = [];
  const add = (level: Check["level"], text: string) =>
    checks.push({ level, text });
  if (f.diameterMm !== 1.75)
    add("block", `${f.diameterMm} mm filament does not fit a 1.75 mm AMS`);
  if (!printer.materials)
    add("check", "Printer does not list its supported materials");
  else if (
    !printer.materials.some((m) => m.toLowerCase() === f.material.toLowerCase())
  )
    add("block", `${printer.model} AMS does not list ${f.material}`);
  else add("ok", `${f.material} is supported by the AMS`);
  if (f.nozzleMinC === null || printer.nozzleMaxC === null)
    add("check", "Nozzle temperature not listed");
  else if (f.nozzleMinC > printer.nozzleMaxC)
    add(
      "block",
      `Needs ${f.nozzleMinC} °C. This nozzle reaches ${printer.nozzleMaxC} °C`,
    );
  else add("ok", "Nozzle temperature is in range");
  const { widthMm: w, outerDiameterMm: d } = f.spool;
  const fit = printer.spoolLimits;
  if (w === null || d === null || !fit) add("check", "Spool size not listed");
  else if (
    w < fit.minWidthMm ||
    w > fit.maxWidthMm ||
    d < fit.minDiameterMm ||
    d > fit.maxDiameterMm
  )
    add("block", `${d} × ${w} mm spool does not fit the AMS`);
  else add("ok", "Spool fits the AMS");
  if (f.spool.cardboard)
    add("check", "Cardboard spool. Check that it turns freely in the AMS");
  const verdict = checks.some((c) => c.level === "block")
    ? "incompatible"
    : checks.some((c) => c.level === "check")
      ? "check"
      : "compatible";
  return { verdict, checks };
}

function misses(f: Filament, q: Query) {
  const found: string[] = [];
  if (q.finish && f.finish !== q.finish)
    found.push(
      f.finish === null
        ? "Finish not listed"
        : `${f.finish[0]!.toUpperCase()}${f.finish.slice(1)}, not ${q.finish}`,
    );
  if (q.netWeightGrams && f.netWeightGrams !== q.netWeightGrams)
    found.push(
      f.netWeightGrams === null
        ? "Weight not listed"
        : `${weightLabel(f.netWeightGrams)}, not ${weightLabel(q.netWeightGrams)}`,
    );
  if (q.maxPrice !== undefined) {
    if (!f.offer) found.push("No price listed");
    else if (f.offer.currency !== q.currency)
      found.push(`Priced in ${f.offer.currency}`);
    else if (f.offer.priceMinor > Math.round(q.maxPrice * 100))
      found.push("Over your price limit");
  }
  return found;
}

export function evaluate(
  f: Filament,
  q: Query,
  printer: Printer | undefined,
  now: number,
) {
  return {
    ...f,
    offer: f.offer && {
      ...f.offer,
      perKgMinor: f.netWeightGrams
        ? Math.round((f.offer.priceMinor * 1000) / f.netWeightGrams)
        : null,
      stale: now - f.offer.checkedAt > staleAfterMs,
    },
    confidence: confidence(f),
    compatibility: compatibility(f, printer),
    misses: misses(f, q),
  };
}
export type Candidate = ReturnType<typeof evaluate>;

export function search(
  filaments: Filament[],
  q: Query,
  printer: Printer | undefined,
  now: number,
) {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const pool = filaments.filter((f) => same(f.material, q.material));
  const all = pool
    .filter((f) => !q.brand || same(f.brand, q.brand))
    .map((f) => evaluate(f, q, printer, now));
  const blocked = (c: Candidate) =>
    c.compatibility.verdict === "incompatible" ? 1 : 0;
  const price = (c: Candidate) =>
    c.offer?.currency === q.currency
      ? (c.offer.perKgMinor ?? Infinity)
      : Infinity;
  const byPrice = (a: Candidate, b: Candidate) =>
    price(a) === price(b) ? 0 : price(a) - price(b);
  const order = (a: Candidate, b: Candidate) =>
    blocked(a) - blocked(b) || (q.sort === "price" ? byPrice(a, b) : 0);
  const matches = all.filter((c) => !c.misses.length).sort(order);
  const near = all.filter((c) => c.misses.length === 1).sort(order);
  return {
    matches: matches.slice(0, 8),
    near: near.slice(0, 4),
    // Counted, so the card never implies that it lists everything.
    hidden: all.length - Math.min(matches.length, 8) - Math.min(near.length, 4),
    brands: [...new Set(pool.map((f) => f.brand))].sort(),
  };
}
