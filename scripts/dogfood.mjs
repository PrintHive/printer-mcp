// Operator-run smoke test. Never issue a control, change credentials, publish
// telemetry, upload a file or print the returned job names and camera images.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
const [, , name, ...options] = process.argv;
assert.ok(
  name &&
    /^[a-z][a-z0-9_-]{0,31}$/.test(name) &&
    options.every((v) => ["--camera", "--ams", "--fleet"].includes(v)),
  "Usage: node scripts/dogfood.mjs ALIAS [--camera] [--ams] [--fleet]",
);
const cli = resolve(process.env.TEST_PRINTER_CLI ?? "dist/cli.js");
const client = new Client({ name: "printer-dogfood", version: "1" });
const call = async (tool, args = { name }) => {
  const start = performance.now();
  const result = await client.callTool({ name: tool, arguments: args });
  assert.ok(!result.isError, tool + " unavailable");
  console.log(tool, Math.round(performance.now() - start), "ms");
  return result;
};
const json = async (...args) =>
  JSON.parse((await call(...args)).content[0].text);
function checkImage(result) {
  const image = result.content.find((v) => v.type === "image");
  assert.equal(image?.mimeType, "image/jpeg", "Expected a camera JPEG");
  const data = Buffer.from(image.data, "base64");
  assert.ok(
    data.length > 100 &&
      data.readUInt16BE(0) === 0xffd8 &&
      data.readUInt16BE(data.length - 2) === 0xffd9,
    "Incomplete camera frame",
  );
}
try {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [cli, "serve"],
      env: {
        PRINTER_MCP_NO_TELEMETRY: "1",
        PRINTER_MCP_ALLOW_CONTROL: "0",
        PRINTER_MCP_HOSTED: "0",
      },
    }),
  );
  const { tools } = await client.listTools();
  assert.ok(!tools.some((t) => t.name === "monitor_control"));
  assert.ok(
    (await json("list_printers", {})).printers.some((p) => p.name === name),
  );
  assert.equal((await json("printer_status")).connected, true);
  if (options.includes("--fleet")) {
    const result = await json("fleet_status", {});
    assert.equal(result.printers.find((p) => p.name === name)?.connected, true);
    assert.equal(
      result.connected,
      result.printers.filter((p) => p.connected).length,
    );
  }
  if (options.includes("--camera")) {
    const initial = await call("printer_monitor");
    checkImage(initial);
    assert.equal(initial.structuredContent.canStop, false);
    if (initial.structuredContent.startLive) {
      const live = await call("monitor_frame");
      checkImage(live);
      assert.equal(live.structuredContent.mode, "live");
    }
    const refreshed = await call("monitor_refresh");
    assert.ok(refreshed.structuredContent.at >= initial.structuredContent.at);
    checkImage(refreshed);
  }
  if (options.includes("--ams")) {
    const data = await json("ams_inventory");
    assert.ok(data.available, "AMS unavailable");
    assert.equal(
      new Set(data.slots.map((s) => s.slot)).size,
      data.slots.length,
    );
    console.log("Occupied standard trays:", data.slots.length);
    if (data.slots.length) {
      const { slot, material, color } = data.slots[0];
      const result = await json("ams_plan", {
        slots: data.slots,
        filaments: [{ id: 1, slot, material, color }],
      });
      assert.equal(result.valid, data.slots[0].remainingPercent !== 0);
    }
  }
  console.log("Read-only dogfood passed");
} finally {
  await client.close();
}
