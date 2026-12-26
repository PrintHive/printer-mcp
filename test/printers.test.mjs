import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { Effect, Stream } from "effect";
import { ConnectionError } from "@printhive/mqtt";
import { serve } from "@printhive/mqtt/server";
import {
  inspectAms,
  inspectCertificate,
  transientReadFailure,
  readFailureMessage,
  query,
  normalize,
  control,
} from "../dist/printers.js";

test("Bambu TLS enrollment, authenticated request and response", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "mqtt-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const serial = "01P00C000000000";
  execFileSync(
    "openssl",
    [
      "req",
      "-newkey",
      "rsa:2048",
      "-x509",
      "-nodes",
      "-subj",
      "/CN=" + serial,
      "-keyout",
      "key",
      "-out",
      "cert",
      "-days",
      "1",
    ],
    { cwd: dir, stdio: "ignore" },
  );
  const tls = {
    cert: readFileSync(join(dir, "cert")),
    key: readFileSync(join(dir, "key")),
  };
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        let attempts = 0,
          refusal = 3;
        const broker = yield* serve({
          tls,
          authenticate: (c) => {
            attempts++;
            if (refusal) {
              const code = refusal;
              refusal = 0;
              return Effect.succeed(code);
            }
            return Effect.succeed(
              c.username === "bblp" &&
                Buffer.from(c.password).toString() === "example"
                ? 0
                : 5,
            );
          },
        });
        yield* broker.sessions.pipe(
          Stream.runForEach((s) =>
            s.inbound.pipe(
              Stream.runForEach((packet) => {
                if (packet._tag !== "Publish") return Effect.void;
                assert.equal(packet.topic, "device/" + serial + "/request");
                const request = JSON.parse(
                  Buffer.from(packet.payload).toString(),
                );
                if (request.print) {
                  assert.ok(["pause", "stop"].includes(request.print.command));
                  return s.publish(
                    "device/" + serial + "/report",
                    JSON.stringify({
                      print: { ...request.print, result: "success" },
                    }),
                  );
                }
                assert.equal(request.pushing.command, "pushall");
                return s.publish(
                  "device/" + serial + "/report",
                  JSON.stringify({
                    print: {
                      gcode_state: "RUNNING",
                      mc_percent: 31,
                      nozzle_temper: 202,
                      ams: {
                        ams_exist_bits: "1",
                        tray_exist_bits: "2",
                        ams: [
                          {
                            id: "0",
                            tray: [
                              {
                                id: "1",
                                tray_type: "PLA",
                                tray_color: "00FF00FF",
                                remain: 78,
                                tag_uid: "private",
                              },
                            ],
                          },
                        ],
                      },
                    },
                  }),
                );
              }),
            ),
          ),
          Effect.forkScoped,
        );
        const { host, port } = broker.address;
        const cert = yield* Effect.promise(() =>
          inspectCertificate(host, port),
        );
        const p = { kind: "bambu", serial, host, port, cert: cert.toString() };
        const data = yield* Effect.promise(() => query(p, "example"));
        assert.equal(attempts, 2, "read retries one temporary broker refusal");
        assert.equal(data.state, "running");
        assert.equal(data.progressPercent, 31);
        refusal = 5;
        yield* Effect.promise(() =>
          assert.rejects(query(p, "example"), { returnCode: 5 }),
        );
        assert.equal(attempts, 3, "auth failures do not retry");
        refusal = 3;
        yield* Effect.promise(() =>
          assert.rejects(control(p, "example", "stop", data), {
            returnCode: 3,
          }),
        );
        assert.equal(attempts, 4, "a control never retries");
        for (const action of ["pause", "stop"])
          yield* Effect.promise(() => control(p, "example", action, data));
        const inventory = yield* Effect.promise(() => inspectAms(p, "example"));
        assert.deepEqual(inventory, {
          available: true,
          slots: [
            {
              slot: "A2",
              material: "PLA",
              color: "#00FF00",
              remainingPercent: 78,
            },
          ],
          warnings: [],
        });
      }),
    ),
  );
});
test("HTTP adapters use fixed routes and never follow redirects", async (t) => {
  const routes = {
    "/api/job": { state: "Printing", progress: { completion: 37 } },
    "/api/v1/status": { printer: { state: "PRINTING" }, job: { progress: 37 } },
    "/printer/objects/query?print_stats&virtual_sdcard&extruder&heater_bed": {
      result: {
        status: {
          print_stats: { state: "printing" },
          virtual_sdcard: { progress: 0.37 },
        },
      },
    },
  };
  let redirect = false;
  const server = createServer((req, res) => {
    assert.equal(req.headers["x-api-key"], "example");
    if (redirect) res.writeHead(302, { location: "/unexpected" });
    else assert.ok(routes[req.url]);
    res.end(JSON.stringify(routes[req.url]));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = { host: "127.0.0.1", port: server.address().port };
  for (const kind of ["prusalink", "octoprint", "moonraker"]) {
    const data = await query({ ...base, kind }, "example");
    assert.equal(data.progressPercent, 37);
    assert.equal(data.state, "printing");
  }
  redirect = true;
  await assert.rejects(query({ ...base, kind: "octoprint" }, "example"));
  assert.equal(
    normalize("octoprint", { state: "arbitrary device text" }).state,
    "unknown",
  );
});

test("first LAN connection diagnostics are sanitized and certificate failures are permanent", () => {
  const network = new ConnectionError({
    message: "connect EHOSTUNREACH 192.168.0.77:8883",
  });
  assert.ok(transientReadFailure(network));
  assert.match(readFailureMessage(network), /Local Network/);
  assert.doesNotMatch(readFailureMessage(network), /192\.168/);
  assert.equal(
    transientReadFailure(
      new ConnectionError({ message: "Unpaired certificate" }),
    ),
    false,
  );
});
