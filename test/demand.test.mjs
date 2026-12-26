import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { configure } from "../dist/metrics.js";
import { reportDemand } from "../dist/demand.js";
test("reports only aggregate labels with separate consent and honors revocation", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "demand-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const send = async (url, options) => {
    calls.push([url, JSON.parse(options.body)]);
    return new Response();
  };
  const report = () =>
    reportDemand(
      {
        brand: "secret",
        material: "PLA",
        colorName: "Purple",
        targetHex: "#663399",
        sku: "secret",
      },
      0,
      true,
      dir,
      send,
    );
  for (const key of [
    "PRINTER_MCP_DISCOVERY_METRICS",
    "PRINTER_MCP_NO_TELEMETRY",
    "DO_NOT_TRACK",
  ])
    delete process.env[key];
  configure("https://example.org", dir);
  await report();
  process.env.PRINTER_MCP_DISCOVERY_METRICS = "1";
  await report();
  process.env.DO_NOT_TRACK = "1";
  await report();
  delete process.env.DO_NOT_TRACK;
  configure(undefined, dir);
  await report();
  assert.deepEqual(calls, [
    [
      "https://example.org/trpc/discovery",
      {
        material: "pla",
        brand: "other",
        color: "purple",
        finish: "unspecified",
        hexRequested: true,
        matches: "0",
        partial: true,
      },
    ],
  ]);
});
