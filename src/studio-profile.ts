import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";

export class ProfileError extends Error {}

// Bambu projects can claim a stock preset while embedding generic startup
// commands. Only select a system preset for an exact, unmodified machine.
export function stockMachine(config: Record<string, unknown>) {
  const model = config.printer_model;
  const variant = config.printer_variant;
  if (
    typeof model !== "string" ||
    !/^Bambu Lab [A-Za-z0-9 +_-]{1,48}$/.test(model) ||
    typeof variant !== "string" ||
    !/^0\.[2468]$/.test(variant) ||
    !Array.isArray(config.nozzle_diameter) ||
    config.nozzle_diameter.length !== 1 ||
    config.nozzle_diameter[0] !== variant
  )
    return null;
  const name = model + " " + variant + " nozzle";
  // Studio stores process, filaments, then machine in these groups.
  for (const group of [
    config.inherits_group,
    config.different_settings_to_system,
  ]) {
    if (!Array.isArray(group) || group.length < 3 || group.at(-1) !== "")
      return null;
  }
  return config.printer_settings_id === name ? { name, model, variant } : null;
}

export type Machine = NonNullable<ReturnType<typeof stockMachine>>;
const preset = z
  .object({
    name: z.string(),
    inherits: z.string().optional(),
    include: z.array(z.string()).max(32).optional(),
  })
  .passthrough();

// Studio CLI expects a flattened machine JSON. Loading the child alone
// silently drops inherited values and the separate G-code templates.
export async function installedMachine(executable: string, machine: Machine) {
  const bin = dirname(executable);
  const resources =
    process.platform === "darwin"
      ? join(bin, "..", "Resources")
      : process.platform === "win32"
        ? join(bin, "resources")
        : join(bin, "..", "share", "BambuStudio", "resources");
  const root = join(resources, "profiles", "BBL", "machine");
  async function read(name: string) {
    if (!/^[A-Za-z0-9][A-Za-z0-9 ._+-]{0,159}$/.test(name)) throw Error();
    const data = preset.parse(
      JSON.parse(await readFile(join(root, name + ".json"), "utf8")),
    );
    if (data.name !== name) throw Error();
    return data;
  }
  async function resolve(
    name: string,
    depth = 0,
  ): Promise<Record<string, unknown>> {
    if (depth >= 10) throw Error();
    const { inherits, include, ...child } = await read(name);
    const parent = inherits ? await resolve(inherits, depth + 1) : {};
    for (const template of include ?? []) {
      const { name: _, instantiation, ...values } = await read(template);
      for (const [key, value] of Object.entries(values)) {
        if (!/^[a-z_]+_gcode$/.test(key) || typeof value !== "string")
          throw Error();
        parent[key] = value;
      }
    }
    return { ...parent, ...child };
  }
  try {
    const profile = await resolve(machine.name);
    if (
      profile.type !== "machine" ||
      profile.from !== "system" ||
      profile.instantiation !== "true" ||
      profile.printer_model !== machine.model ||
      profile.printer_variant !== machine.variant ||
      !Array.isArray(profile.nozzle_diameter) ||
      profile.nozzle_diameter.length !== 1 ||
      profile.nozzle_diameter[0] !== machine.variant ||
      typeof profile.machine_start_gcode !== "string" ||
      !profile.machine_start_gcode.trim() ||
      typeof profile.machine_end_gcode !== "string" ||
      !profile.machine_end_gcode.trim() ||
      profile.post_process
    )
      throw Error();
    return profile;
  } catch {
    throw new ProfileError(
      "Cannot resolve the exact machine preset in Bambu Studio. Check the installation or explicitly choose embedded settings after reviewing startup G-code.",
    );
  }
}
