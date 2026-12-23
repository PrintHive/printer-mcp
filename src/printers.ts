import { connect as handshake } from "node:tls";
import { X509Certificate } from "node:crypto";
import { connect } from "@printhive/mqtt";
import { Effect, Stream, Option } from "effect";
import type { Printer } from "./store.js";

export function inspectCertificate(host: string, port: number) {
  return new Promise<X509Certificate>((resolve, reject) => {
    // No username or password is transmitted during pairing.
    const socket = handshake({ host, port, rejectUnauthorized: false }, () => {
      const cert = socket.getPeerX509Certificate();
      socket.destroy();
      if (cert) resolve(cert);
      else reject(Error());
    });
    socket.setTimeout(5000, () => socket.destroy(Error()));
    socket.on("error", reject);
  });
}
const states = [
  "idle",
  "standby",
  "ready",
  "printing",
  "running",
  "paused",
  "pause",
  "pausing",
  "resuming",
  "preparing",
  "prepare",
  "finish",
  "finished",
  "complete",
  "completed",
  "cancelled",
  "stopped",
  "error",
  "failed",
  "operational",
  "busy",
  "offline",
  "attention",
  "finishing",
  "slicing",
  "init",
];
const numeric = (x: unknown) =>
  typeof x === "number" && Number.isFinite(x) ? x : undefined;
function status(
  state: unknown,
  percent: unknown,
  nozzle: unknown,
  bed: unknown,
) {
  const value = typeof state === "string" ? state.toLowerCase() : "";
  if (
    !value &&
    numeric(percent) === undefined &&
    numeric(nozzle) === undefined &&
    numeric(bed) === undefined
  )
    throw Error();
  return {
    state: states.includes(value) ? value : "unknown",
    progressPercent: numeric(percent),
    nozzleC: numeric(nozzle),
    bedC: numeric(bed),
  };
}
export function normalize(kind: Printer["kind"], data: any) {
  switch (kind) {
    case "bambu": {
      const p = data.print;
      return status(p.gcode_state, p.mc_percent, p.nozzle_temper, p.bed_temper);
    }
    case "moonraker": {
      const p = data.result.status;
      const progress = numeric(p.virtual_sdcard?.progress);
      return status(
        p.print_stats?.state,
        progress === undefined ? undefined : Math.round(progress * 100),
        p.extruder?.temperature,
        p.heater_bed?.temperature,
      );
    }
    case "octoprint":
      return status(
        data.state,
        data.progress?.completion,
        undefined,
        undefined,
      );
    case "prusalink":
      return status(
        data.printer.state,
        data.job?.progress,
        data.printer.temp_nozzle,
        data.printer.temp_bed,
      );
  }
}
async function bambu(p: Printer, password: string) {
  const pin = new X509Certificate(p.cert!);
  const program = Effect.gen(function* () {
    const client = yield* connect({
      host: p.host,
      port: p.port,
      username: "bblp",
      password,
      reconnect: false,
      connectTimeout: "4 seconds",
      tls: {
        ca: p.cert,
        allowPartialTrustChain: true,
        rejectUnauthorized: true,
        checkServerIdentity: (_, cert) =>
          cert.raw.equals(pin.raw) ? undefined : Error("Unpaired certificate"),
      },
    });
    const reports = yield* client.subscribe("device/" + p.serial + "/report", {
      bufferSize: 8,
    });
    yield* client.publish(
      "device/" + p.serial + "/request",
      JSON.stringify({ pushing: { sequence_id: "0", command: "pushall" } }),
    );
    const first = yield* reports.pipe(
      Stream.map((m) => {
        try {
          const data = JSON.parse(Buffer.from(m.payload).toString());
          if (typeof data.print?.gcode_state === "string")
            return normalize("bambu", data);
        } catch {}
      }),
      Stream.filter((x) => x !== undefined),
      Stream.runHead,
    );
    return Option.getOrThrow(first);
  });
  return Effect.runPromise(
    Effect.scoped(program).pipe(Effect.timeout("10 seconds")),
  );
}
export async function query(p: Printer, secret: string) {
  if (p.kind === "bambu") return bambu(p, secret);
  const path = {
    moonraker:
      "/printer/objects/query?print_stats&virtual_sdcard&extruder&heater_bed",
    octoprint: "/api/job",
    prusalink: "/api/v1/status",
  }[p.kind];
  const result = await fetch("http://" + p.host + ":" + p.port + path, {
    redirect: "error",
    signal: AbortSignal.timeout(7000),
    headers: secret ? { "X-Api-Key": secret } : {},
  });
  if (!result.ok || !result.body) {
    await result.body?.cancel();
    throw Error();
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of result.body) {
    size += chunk.length;
    if (size > 262144) throw Error();
    chunks.push(chunk);
  }
  return normalize(p.kind, JSON.parse(Buffer.concat(chunks).toString()));
}
