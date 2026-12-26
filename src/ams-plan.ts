import { spoolMatches } from "./print-policy.js";
import { z } from "zod";

const slot = z
  .string()
  .regex(/^[A-D][1-4]$/)
  .describe("Standard AMS slot A1 to D4");
const material = z
  .string()
  .max(32)
  .regex(/^[A-Za-z][A-Za-z0-9.+_-]*(?: [A-Za-z0-9.+_-]+)*$/)
  .refine((x) => !/^(unknown|none|empty|other|unset)$/i.test(x));
const color = z
  .string()
  .regex(/^#[0-9a-f]{6}$/i)
  .optional();
const inventorySlot = z.strictObject({
  slot,
  material,
  color,
  remainingPercent: z.number().min(0).max(100).optional(),
  remainingGrams: z.number().min(0).max(10000).optional(),
});
export const amsPlanInput = z.strictObject({
  filaments: z
    .array(
      z.strictObject({
        id: z
          .int()
          .min(1)
          .max(255)
          .describe("One-based project filament number"),
        material,
        color,
        slot,
        grams: z
          .number()
          .positive()
          .max(10000)
          .optional()
          .describe("Total required grams including purge and supports"),
      }),
    )
    .min(1)
    .max(16),
  slots: z.array(inventorySlot).max(16),
});
type Slot = z.infer<typeof inventorySlot>;

export function planAms(input: z.infer<typeof amsPlanInput>) {
  const { filaments, slots } = amsPlanInput.parse(input);
  const errors: string[] = [],
    warnings: string[] = [];
  const inventory = new Map<string, Slot>();
  for (const loaded of slots) {
    if (inventory.has(loaded.slot))
      errors.push(`Duplicate inventory slot ${loaded.slot}.`);
    inventory.set(loaded.slot, loaded);
  }
  const ids = new Set<number>(),
    assigned = new Set<string>();
  const assignments = filaments
    .sort((a, b) => a.id - b.id)
    .map((f) => {
      const label = `Filament ${f.id} → ${f.slot}`;
      if (ids.has(f.id)) errors.push(`Duplicate project filament ${f.id}.`);
      ids.add(f.id);
      if (assigned.has(f.slot))
        errors.push(
          `${label} is already assigned. Use one slot per project filament.`,
        );
      assigned.add(f.slot);
      const loaded = inventory.get(f.slot);
      if (!loaded) errors.push(`${label} has no reported spool.`);
      else {
        if (loaded.material.toUpperCase() !== f.material.toUpperCase())
          errors.push(`${label} material mismatch.`);
        if (f.color && f.color.toUpperCase() !== loaded.color?.toUpperCase())
          errors.push(
            `${label} color is missing or differs from the requested color.`,
          );
        if (loaded.remainingGrams === 0 || loaded.remainingPercent === 0)
          errors.push(`${label} reports an empty spool.`);
        else if (f.grams === undefined || loaded.remainingGrams === undefined)
          warnings.push(
            `${label} quantity unverified. Supply required and remaining grams.`,
          );
        else if (loaded.remainingGrams < f.grams)
          errors.push(`${label} has insufficient filament.`);
      }
      return { id: f.id, slot: f.slot, material: f.material, color: f.color };
    });
  return {
    valid: errors.length === 0,
    assignments: errors.length ? [] : assignments,
    errors,
    warnings,
    scope:
      "Checks supplied inventory only. Verify AMS, nozzle and spool compatibility separately. No changes applied.",
  };
}

// Standard four-tray units only. A saved tray profile can survive unloading,
// so require the printer's presence bits before trusting its material.
// Higher bits describe other hardware. Parse only A1–D4 to avoid losing low bits to rounding.
const mask = z
  .string()
  .regex(/^[a-f0-9]{1,64}$/i)
  .transform((x) => parseInt(x.slice(-4), 16));
const id = z
  .union([z.int().min(0).max(255), z.string().regex(/^[0-9]{1,3}$/)])
  .transform(Number);
const standardTrays = z
  .array(
    z.object({
      id,
      tray_type: z.unknown().optional(),
      tray_color: z.unknown().optional(),
      remain: z.unknown().optional(),
    }),
  )
  .max(4);
const report = z.object({
  ams_exist_bits: mask,
  tray_exist_bits: mask,
  ams: z
    .array(
      z.object({
        id,
        tray: z.unknown().optional(),
      }),
    )
    .max(16),
});
// Never pass free-form printer labels or RFID values through to the model.
const knownMaterial =
  /^(?:PLA|PETG|PET|PA(?:6|12|HT)?|PPA|ABS|ASA|PC|PVA|PPS|PP|TPU|TPE|HIPS|BVOH|PCTG|PEBA)(?:[- +](?:GF|CF|S|HF|HT|PRO|BASIC|SILK|MATTE|PLUS|FOR AMS|[0-9]{2}[AD]))?$/i;
export function amsInventory(data: unknown) {
  const slots: Slot[] = [],
    warnings: string[] = [];
  const unavailable = () => ({
    available: false,
    slots: [],
    warnings: ["No reliable standard AMS inventory reported."],
  });
  const result = report.safeParse(data);
  if (!result.success) return unavailable();
  const { ams_exist_bits: units, tray_exist_bits: trays, ams } = result.data;
  if (!(units & 15)) return unavailable();
  let seen = 0;
  let found = 0;
  for (const unit of ams) {
    if (unit.id > 3) {
      warnings.push("Unsupported AMS unit omitted.");
      continue;
    }
    const index = unit.id;
    if (!(units & (1 << index))) continue;
    if (found & (1 << index)) return unavailable();
    found |= 1 << index;
    const parsed = standardTrays.safeParse(unit.tray);
    if (!parsed.success) return unavailable();
    for (const tray of parsed.data) {
      if (tray.id > 3) return unavailable();
      const bit = 1 << (index * 4 + tray.id);
      if (!(trays & bit)) continue;
      const name = "ABCD"[index] + (tray.id + 1);
      if (seen & bit) return unavailable();
      seen |= bit;
      if (
        typeof tray.tray_type !== "string" ||
        !knownMaterial.test(tray.tray_type)
      ) {
        warnings.push(`${name} omitted because material is unknown.`);
        continue;
      }
      const entry: Slot = { slot: name, material: tray.tray_type };
      if (
        typeof tray.tray_color === "string" &&
        /^[a-f0-9]{6}([a-f0-9]{2})?$/i.test(tray.tray_color)
      )
        entry.color = "#" + tray.tray_color.slice(0, 6).toUpperCase();
      if (
        typeof tray.remain === "number" &&
        Number.isInteger(tray.remain) &&
        tray.remain >= 0 &&
        tray.remain <= 100
      )
        entry.remainingPercent = tray.remain;
      slots.push(entry);
    }
  }
  if (found !== (units & 15) || seen !== (trays & 0xffff)) return unavailable();
  return {
    available: true,
    slots: slots.sort((a, b) => a.slot.localeCompare(b.slot)),
    warnings,
  };
}

// Exact RGB and material matches only. Each compatible tray can be assigned
// once. Never silently substitute a different spool for an unmatched color.
export function matchProject(
  filaments: { id: number; material: string; color?: string }[],
  slots: Slot[],
) {
  if (!filaments.length || filaments.length > 16)
    return {
      valid: false,
      assignments: [],
      errors: ["Expected 1–16 configured project filaments."],
      warnings: [],
    };
  const remaining = [...slots];
  const assignments = [],
    errors = [];
  for (const f of filaments) {
    const index = remaining.findIndex((s) =>
      spoolMatches(
        s.material.toUpperCase() === f.material.toUpperCase(),
        !!f.color && s.color?.toUpperCase() === f.color.toUpperCase(),
        s.remainingPercent !== 0 && s.remainingGrams !== 0,
      ),
    );
    if (index === -1)
      errors.push(
        "No exact loaded material and color match for filament " + f.id + ".",
      );
    else assignments.push({ ...f, slot: remaining.splice(index, 1)[0].slot });
  }
  if (errors.length)
    return { valid: false, assignments: [], errors, warnings: [] };
  return planAms({ filaments: assignments, slots });
}
