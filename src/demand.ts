import { readFileSync } from "node:fs";
import { join } from "node:path";
import { home } from "./store.js";
import { bucket } from "./metrics.js";

function label(value: string | undefined, choices: string[]) {
  if (!value) return "unspecified";
  return choices.find((choice) => choice === value.toLowerCase()) ?? "other";
}
type Search = {
  material: string;
  brand?: string;
  colorName?: string;
  finish?: string;
  targetHex?: string;
};
export async function reportDemand(
  q: Search,
  count: number,
  partial: boolean,
  dir = home,
  send = fetch,
) {
  const body = {
    material: label(q.material, ["pla", "petg", "abs", "asa", "tpu", "pa"]),
    brand: label(q.brand, [
      "bambu lab",
      "esun",
      "polymaker",
      "prusament",
      "overture",
      "sunlu",
    ]),
    color: label(q.colorName, [
      "black",
      "white",
      "red",
      "blue",
      "green",
      "purple",
      "yellow",
      "orange",
      "gray",
      "pink",
    ]),
    finish: label(q.finish, [
      "matte",
      "silk",
      "glossy",
      "translucent",
      "gradient",
    ]),
    hexRequested: Boolean(q.targetHex),
    matches: bucket(count),
    partial,
  };
  await post("discovery", body, dir, send);
}
export function reportSelection(rank: number, dir = home, send = fetch) {
  return post("selection", { rank: bucket(rank) }, dir, send);
}
async function post(
  method: "discovery" | "selection",
  body: object,
  dir: string,
  send: typeof fetch,
) {
  if (
    process.env.PRINTER_MCP_DISCOVERY_METRICS !== "1" ||
    process.env.DO_NOT_TRACK ||
    process.env.PRINTER_MCP_NO_TELEMETRY
  )
    return;
  try {
    const origin = readFileSync(join(dir, "metrics"), "utf8");
    if (!origin.startsWith("https://") || new URL(origin).origin !== origin)
      return;
    const response = await send(origin + "/trpc/" + method, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(1500),
    });
    await response.body?.cancel();
  } catch {
    return;
  }
}
