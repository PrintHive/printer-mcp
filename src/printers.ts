import { connect as handshake } from "node:tls";
import { X509Certificate } from "node:crypto";
import { connect, ConnectionError, ConnectionRefused } from "@printhive/mqtt";
import { Effect, Stream, Option, Schedule } from "effect";
import { amsInventory } from "./ams-plan.js";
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
export type Action = "pause" | "stop";
// macOS may refuse the first LAN socket while its permission prompt is open.
// The MQTT client preserves socket error codes in the message only.
export function transientReadFailure(error: unknown) {
  if (error instanceof ConnectionRefused) return error.returnCode === 3;
  return (
    error instanceof ConnectionError &&
    /\b(EHOSTUNREACH|ENETUNREACH|EHOSTDOWN|ECONNRESET|ETIMEDOUT)\b|^timed out connecting$|^the connection closed$|^Client network socket disconnected before secure TLS connection was established$/.test(
      error.message,
    )
  );
}

export function readFailureMessage(error: unknown) {
  if (transientReadFailure(error))
    return "Printer unreachable. Check the LAN connection and allow Local Network access for the MCP host or Node in macOS Privacy & Security, then refresh.";
  if (error instanceof ConnectionRefused && [4, 5].includes(error.returnCode))
    return "Printer rejected authentication. Verify the LAN access code and pairing.";
  return "Check printer, pairing and credential store.";
}

async function bambu(
  p: Printer,
  password: string,
  operation: Action | "status" | "ams" = "status",
) {
  const action =
    operation === "pause" || operation === "stop" ? operation : undefined;
  const sequence_id = action ? String(Date.now() % 2147483647) : "0";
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
      JSON.stringify(
        action
          ? { print: { sequence_id, command: action } }
          : { pushing: { sequence_id, command: "pushall" } },
      ),
    );
    const first = yield* reports.pipe(
      Stream.map((m) => {
        try {
          const data = JSON.parse(Buffer.from(m.payload).toString());
          if (action) {
            if (
              data.print?.command === action &&
              String(data.print.sequence_id) === sequence_id
            )
              return data;
          } else if (operation === "ams") {
            if (
              (Array.isArray(data.print?.ams?.ams) &&
                data.print?.ams?.ams_exist_bits != null &&
                data.print?.ams?.tray_exist_bits != null) ||
              data.print?.msg === 0
            )
              return data;
          } else if (typeof data.print?.gcode_state === "string") return data;
        } catch {}
      }),
      Stream.filter((x) => x !== undefined),
      Stream.runHead,
    );
    return Option.getOrThrow(first);
  });
  const attempt = Effect.scoped(program);
  // Release the previous socket before retrying. Never replay a print command.
  const request = action
    ? attempt
    : attempt.pipe(
        Effect.retry({
          times: 1,
          schedule: Schedule.spaced("3 seconds"),
          while: transientReadFailure,
        }),
      );
  return Effect.runPromise(request.pipe(Effect.timeout("10 seconds")));
}
export async function inspectAms(p: Printer, secret: string) {
  if (p.kind !== "bambu") throw Error("AMS requires a paired Bambu printer.");
  const report = await bambu(p, secret, "ams");
  return amsInventory(report.print.ams);
}
async function snapshot(p: Printer, secret: string) {
  if (p.kind === "bambu") return bambu(p, secret);
  const path = {
    moonraker:
      "/printer/objects/query?print_stats&virtual_sdcard&extruder&heater_bed",
    octoprint: "/api/job",
    prusalink: "/api/v1/status",
  }[p.kind];
  return http(p, secret, path);
}
async function http(
  p: Printer,
  secret: string,
  path: string,
  init: RequestInit = {},
) {
  const result = await fetch("http://" + p.host + ":" + p.port + path, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(7000),
    headers: { ...(secret ? { "X-Api-Key": secret } : {}), ...init.headers },
  });
  if (!result.ok) {
    await result.body?.cancel();
    throw Error();
  }
  if (init.method) {
    await result.body?.cancel();
    return;
  }
  if (!result.body) throw Error();
  let size = 0;
  const chunks = [];
  for await (const chunk of result.body) {
    size += chunk.length;
    if (size > 262144) throw Error();
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}
export async function query(p: Printer, secret: string) {
  return normalize(p.kind, await snapshot(p, secret));
}

// Device-supplied strings are untrusted. Only show a basename, never a path or raw error.
const filename = (s: unknown) =>
  typeof s === "string"
    ? s
        .split(/[\\/]/)
        .pop()
        ?.replace(/[\p{C}]/gu, "")
        .slice(0, 96) || undefined
    : undefined;
const positive = (n: unknown) => {
  const value = numeric(n);
  return value !== undefined && value >= 0 ? value : undefined;
};
export function detail(kind: Printer["kind"], data: any) {
  const base = normalize(kind, data);
  const warnings: string[] = [];
  if (["attention", "error", "failed"].includes(base.state))
    warnings.push("Printer reports " + base.state);
  let job, jobId, layer, layers, secondsLeft, elapsed, nozzleTarget, bedTarget;
  switch (kind) {
    case "bambu": {
      const p = data.print;
      job = filename(p.subtask_name) || filename(p.gcode_file);
      jobId = p.subtask_id;
      layer = positive(p.layer_num);
      layers = positive(p.total_layer_num);
      secondsLeft =
        positive(p.mc_remaining_time) === undefined
          ? undefined
          : p.mc_remaining_time * 60;
      nozzleTarget = positive(p.nozzle_target_temper);
      bedTarget = positive(p.bed_target_temper);
      if (Number(p.print_error) > 0 || p.hms?.length)
        warnings.push("Printer alert — check HMS on the printer");
      break;
    }
    case "moonraker": {
      const p = data.result.status,
        stats = p.print_stats;
      job = filename(stats?.filename);
      layer = positive(stats?.info?.current_layer);
      layers = positive(stats?.info?.total_layer);
      elapsed = positive(stats?.print_duration);
      const fraction = p.virtual_sdcard?.progress;
      if (elapsed && numeric(fraction) && fraction > 0 && fraction < 1)
        secondsLeft = Math.round((elapsed * (1 - fraction)) / fraction);
      nozzleTarget = positive(p.extruder?.target);
      bedTarget = positive(p.heater_bed?.target);
      break;
    }
    case "octoprint": {
      job = filename(data.job?.file?.name);
      elapsed = positive(data.progress?.printTime);
      secondsLeft = positive(data.progress?.printTimeLeft);
      const temp = data.temperature;
      base.nozzleC = numeric(temp?.tool0?.actual);
      base.bedC = numeric(temp?.bed?.actual);
      nozzleTarget = positive(temp?.tool0?.target);
      bedTarget = positive(temp?.bed?.target);
      if (data.error || data.flags?.error)
        warnings.push("OctoPrint reports an error");
      break;
    }
    case "prusalink": {
      jobId = positive(data.job?.id);
      job =
        filename(data.job?.file?.display_name) ||
        (jobId === undefined ? undefined : "Job #" + jobId);
      secondsLeft = positive(data.job?.time_remaining);
      elapsed = positive(data.job?.time_printing);
      nozzleTarget = positive(data.printer.target_nozzle);
      bedTarget = positive(data.printer.target_bed);
      break;
    }
  }
  const message = [
    data.print?.fail_reason,
    data.print?.error_message,
    data.result?.status?.print_stats?.message,
    data.error,
    data.printer?.message,
  ]
    .filter((x) => typeof x === "string")
    .join(" ");
  if (/spaghetti/i.test(message)) warnings.push("Possible spaghetti");
  if (/tangle/i.test(message)) warnings.push("Possible filament tangle");
  if (
    base.progressPercent !== undefined &&
    (base.progressPercent < 0 || base.progressPercent > 100)
  )
    base.progressPercent = undefined;
  if (
    secondsLeft !== undefined &&
    (!Number.isFinite(secondsLeft) || secondsLeft > 31536000)
  )
    secondsLeft = undefined;
  const targets = [
    [base.nozzleC, nozzleTarget],
    [base.bedC, bedTarget],
  ].filter(([, target]) => target && target > 0);
  const onTarget =
    targets.length > 0 &&
    targets.every(
      ([actual, target]) =>
        actual !== undefined && Math.abs(actual - target!) <= 5,
    );
  return {
    ...base,
    job,
    layer,
    layers,
    secondsLeft,
    onTarget,
    warnings,
    // For server-side comparison only.
    identity: JSON.stringify([
      kind,
      job,
      jobId,
      data.result?.status?.print_stats?.filename,
      data.job?.file?.path,
      data.print?.gcode_file,
    ]),
    elapsed,
    prusaId: kind === "prusalink" ? positive(jobId) : undefined,
  };
}
export type Reading = ReturnType<typeof detail>;
export async function inspectPrint(p: Printer, secret: string) {
  const [raw, temp] = await Promise.all([
    snapshot(p, secret),
    p.kind === "octoprint"
      ? http(p, secret, "/api/printer").catch(() => undefined)
      : undefined,
  ]);
  if (temp) {
    raw.temperature = temp.temperature;
    raw.flags = temp.state?.flags;
  }
  return detail(p.kind, raw);
}

export async function control(
  p: Printer,
  secret: string,
  action: Action,
  reading: Reading,
) {
  switch (p.kind) {
    case "bambu": {
      const ack = await bambu(p, secret, action);
      if (ack.print.result?.toLowerCase() !== "success") throw Error();
      return;
    }
    case "moonraker":
      return http(
        p,
        secret,
        "/printer/print/" + (action === "pause" ? "pause" : "cancel"),
        { method: "POST" },
      );
    case "octoprint":
      return http(p, secret, "/api/job", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          action === "pause"
            ? { command: "pause", action: "pause" }
            : { command: "cancel" },
        ),
      });
    case "prusalink": {
      if (!Number.isSafeInteger(reading.prusaId)) throw Error();
      return http(
        p,
        secret,
        "/api/v1/job/" + reading.prusaId + (action === "pause" ? "/pause" : ""),
        { method: action === "pause" ? "PUT" : "DELETE" },
      );
    }
  }
}
