import { createHash } from "node:crypto";
import type { Described, Filament, Printer, SlotState } from "./contract.js";
import { compatibility } from "./search.js";

export const describe = (f: Filament): Described => ({
  material: f.material,
  hex: f.color.hex,
  label: `${f.brand} ${f.color.name}`.slice(0, 96),
});

/**
 * Four separate facts. Choosing a filament proves nothing about stock, a slot
 * record proves nothing about what is loaded, and no step here implies the next.
 */
export function plan(
  f: Filament,
  printer: Printer,
  slot: SlotState,
  spools: number | null,
  simulated: Described | undefined,
) {
  const compat = compatibility(f, printer);
  const blockers = compat.checks
    .filter((c) => c.level === "block")
    .map((c) => c.text);
  if (slot.inUse) blockers.push(`${slot.slot} is feeding a print right now`);
  const warnings = compat.checks
    .filter((c) => c.level === "check")
    .map((c) => c.text);
  if (slot.inUse === null)
    warnings.push(`Could not tell whether ${slot.slot} is in use`);
  // A new price check does not change what would be assigned.
  const { offer: _offer, ...identity } = f;
  return {
    printer: printer.name,
    slot: slot.slot,
    filamentId: f.id,
    selection: describe(f),
    inventory: { spools },
    metadata: {
      recorded: slot.assigned,
      simulated: simulated ?? null,
      proposed: describe(f),
    },
    load: { presence: slot.presence, observed: slot.observed },
    blockers,
    warnings,
    revision: createHash("sha256")
      .update(
        JSON.stringify([
          identity,
          blockers,
          printer.name,
          slot,
          spools,
          simulated ?? null,
        ]),
      )
      .digest("hex")
      .slice(0, 16),
  };
}
export type Plan = ReturnType<typeof plan>;
