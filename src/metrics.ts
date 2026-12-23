import { join } from "node:path";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { home } from "./store.js";

export const bucket = (n: number) =>
  n === 0 ? "0" : n === 1 ? "1" : n === 2 ? "2" : n < 6 ? "3-5" : "6+";
export function configure(endpoint: string | undefined, dir = home) {
  const file = join(dir, "metrics");
  if (!endpoint) return rmSync(file, { force: true });
  const url = new URL(endpoint);
  if (url.protocol !== "https:" || url.origin !== endpoint) throw Error();
  writeFileSync(file, endpoint, { mode: 0o600 });
}
export async function report(
  saved: number,
  connected: number,
  dir = home,
  send = fetch,
) {
  if (process.env.DO_NOT_TRACK || process.env.PRINTER_MCP_NO_TELEMETRY) return;
  try {
    const origin = readFileSync(join(dir, "metrics"), "utf8");
    if (!origin.startsWith("https://") || new URL(origin).origin !== origin)
      return;
    const day = new Date().toISOString().slice(0, 10);
    writeFileSync(join(dir, "reported-" + day), "", {
      mode: 0o600,
      flag: "wx",
    });
    const response = await send(origin + "/trpc/count", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        saved: bucket(saved),
        connected: bucket(connected),
      }),
      redirect: "error",
      signal: AbortSignal.timeout(1500),
    });
    await response.body?.cancel();
  } catch {
    /* Optional and best effort, including missing consent and duplicate days. */
  }
}
