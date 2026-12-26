import test from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const base = [
  "printhive_account",
  "printhive_connect",
  "printhive_printers",
  "list_printers",
  "printer_status",
  "fleet_status",
  "printer_monitor",
  "monitor_refresh",
  "ams_inventory",
  "ams_plan",
  "slice_options",
  "slice_sources",
  "slice_profiles",
  "slice_submit",
  "slice_status",
];
const models = ["model_audit", "ams_project_plan"];
for (const [mode, local, hosted, control, slicing] of [
  ["default", false, false, false, false],
  ["inspection", true, false, false, false],
  ["hosted", false, true, true, false],
  ["full", true, false, true, true],
]) {
  test("stdio tool surface: " + mode, async (t) => {
    const home = await mkdtemp(join(tmpdir(), "printer-tools-"));
    const c = new Client({ name: "tools", version: "1" });
    t.after(async () => {
      await c.close();
      await rm(home, { recursive: true, force: true });
    });
    await c.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve(process.env.TEST_PRINTER_CLI ?? "dist/cli.js"), "serve"],
        env: {
          HOME: home,
          USERPROFILE: home,
          PRINTER_MCP_NO_TELEMETRY: "1",
          PRINTER_MCP_HOSTED: hosted ? "1" : "0",
          PRINTER_MCP_ALLOW_CONTROL: control ? "1" : "0",
          PRINTER_MCP_ENABLE_SLICING: slicing ? "1" : "0",
          PRINTER_MCP_MODEL_DIR: local ? home : "",
        },
      }),
    );
    const { tools } = await c.listTools();
    assert.deepEqual(
      tools.map((x) => x.name).sort(),
      [
        ...base,
        ...(!hosted ? ["monitor_frame"] : []),
        ...(!hosted && control ? ["monitor_control"] : []),
        ...(local ? models : []),
        ...(local && slicing ? ["bambu_slice"] : []),
      ].sort(),
    );
    for (const tool of tools) {
      if (tool.name.startsWith("monitor_"))
        assert.deepEqual(tool._meta.ui.visibility, ["app"]);
      if (
        ["bambu_slice", "slice_submit", "monitor_control"].includes(tool.name)
      )
        assert.equal(tool.annotations.readOnlyHint, false);
    }
    const resource = await c.readResource({
      uri: "ui://printhive/monitor.html",
    });
    assert.match(resource.contents[0].text, /data:font\/woff2;base64/);
    for (const name of ["list_printers", "fleet_status"]) {
      const data = await c.callTool({ name, arguments: {} });
      assert.deepEqual(JSON.parse(data.content[0].text).printers, []);
    }
    for (const name of [
      "printer_status",
      "printer_monitor",
      "monitor_refresh",
      "ams_inventory",
    ]) {
      assert.ok(
        (await c.callTool({ name, arguments: { name: "missing" } })).isError,
      );
    }
  });
}
