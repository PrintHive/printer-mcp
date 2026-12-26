import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, link } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { ZipFile } from "yazl";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerPreflight } from "../dist/preflight.js";
import { auditModel } from "../dist/model-audit.js";
import { matchProject } from "../dist/ams-plan.js";

const root = "3D/3dmodel.model";
const part = "3D/Objects/part.model";
const object =
  '<model unit="centimeter"><resources><object id="1"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources></model>';
const build =
  '<model xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06"><resources><object id="2"><components><component p:path="/3D/Objects/part.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 1 2 3"/></components></object></resources><build><item objectid="2" transform="0 1 0 -1 0 0 0 0 1 20 30 0"/></build></model>';
function project(extra = {}, config = {}) {
  const zip = new ZipFile();
  for (const [name, data] of Object.entries({
    [root]: build,
    [part]: object,
    "Metadata/project_settings.config": JSON.stringify({
      printer_model: "Bambu Lab P1S",
      filament_type: ["PLA"],
      filament_colour: ["#FFCC00FF"],
      ...config,
    }),
    ...extra,
  }))
    zip.addBuffer(Buffer.from(data), name);
  zip.end();
  return buffer(zip.outputStream);
}
test("Bambu component paths, model units, nested transforms and filament profiles", async () => {
  const r = await auditModel(await project(), "3mf");
  assert.deepEqual(r.mesh.boundsMm, {
    min: [8, 31, 3],
    max: [18, 41, 3],
    size: [10, 10, 0],
  });
  assert.equal(r.mesh.boundaryEdges, 3);
  assert.equal(r.mesh.volumeMm3, null);
  assert.deepEqual(r.filaments, [{ id: 1, material: "PLA", color: "#FFCC00" }]);
  assert.equal(r.printerModel, "Bambu Lab P1S");
});
test("rejects invalid project structures instead of returning partial geometry", async () => {
  for (const extra of [
    { [part]: object.replace('v3="2"', 'v3="7"') },
    {
      [root]: build.replace(
        'p:path="/3D/Objects/part.model" objectid="1"',
        'objectid="2"',
      ),
    },
    { [root]: "<!DOCTYPE model>" + build },
    { [part]: object.replace('x="1"', 'x="NaN"') },
    { "3D/3DModel.model": build },
    { [root]: build.replace('objectid="2"', 'objectid="100"') },
  ]) {
    await assert.rejects(auditModel(await project(extra), "3mf"));
  }
  await assert.rejects(auditModel(Buffer.from("not a model"), "3mf"));
});
test("STL binary with solid header and ASCII report the same open triangle", async () => {
  const binary = Buffer.alloc(134);
  binary.write("solid");
  binary.writeUInt32LE(1, 80);
  binary.writeFloatLE(1, 108);
  binary.writeFloatLE(1, 124);
  const ascii = Buffer.from(
    "solid a\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid a",
  );
  const result = await auditModel(ascii, "stl");
  assert.equal(result.mesh.boundaryEdges, 3);
  assert.deepEqual(result, await auditModel(binary, "stl"));
  await assert.rejects(auditModel(ascii.subarray(0, -10), "stl"));
});
test("project assignment needs distinct matching, nonempty spools", () => {
  const f = { id: 1, material: "PLA", color: "#ffeecc" };
  const slots = [
    { slot: "A1", material: "PLA", color: "#FFEECC", remainingPercent: 0 },
    { slot: "A2", material: "PLA", color: "#FFEECC" },
  ];
  const r = matchProject([f], slots);
  assert.equal(r.assignments[0].slot, "A2");
  assert.match(r.warnings[0], /quantity/);
  for (const list of [
    [],
    [f, { ...f, id: 2 }],
    [{ ...f, color: undefined }],
    [{ ...f, material: "PETG" }],
  ])
    assert.equal(matchProject(list, slots).valid, false);
});
async function setup(t, env) {
  const server = new McpServer({ name: "preflight", version: "1" });
  registerPreflight(server, { list: () => [] }, env);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: "test", version: "1" });
  await Promise.all([server.connect(a), c.connect(b)]);
  t.after(async () => {
    await c.close();
    await server.close();
  });
  return c;
}
test("filesystem and slicer tools require separate local opt-ins", async (t) => {
  for (const env of [
    {},
    { PRINTER_MCP_MODEL_DIR: "relative", PRINTER_MCP_ENABLE_SLICING: "1" },
    { PRINTER_MCP_MODEL_DIR: tmpdir() },
  ]) {
    const c = await setup(t, env);
    const names = (await c.listTools()).tools.map((x) => x.name);
    assert.equal(names.includes("bambu_slice"), false);
    assert.equal(
      names.includes("model_audit"),
      env.PRINTER_MCP_MODEL_DIR === tmpdir(),
    );
    assert.ok(names.includes("ams_inventory"));
  }
});
test("MCP local scope, stale audit, mesh repair and project gates", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "preflight-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const c = await setup(t, {
    PRINTER_MCP_MODEL_DIR: dir,
    PRINTER_MCP_ENABLE_SLICING: "1",
    PRINTER_MCP_BAMBU_STUDIO: join(dir, "unavailable"),
  });
  const file = "plate.3mf",
    path = join(dir, file);
  const call = async (name, args) => {
    const res = await c.callTool({ name, arguments: args });
    return JSON.parse(res.content[0].text);
  };
  await writeFile(path, await project());
  const { sha256 } = await call("model_audit", { file });
  assert.match(sha256, /^[a-f0-9]{64}$/);
  assert.match((await call("bambu_slice", { file, sha256 })).error, /Repair/);
  await writeFile(
    path,
    await project({}, { post_process: ["disabled test fixture"] }),
  );
  assert.match((await call("bambu_slice", { file, sha256 })).error, /changed/);
  for (const bytes of [
    await project({}, { post_process: ["disabled test fixture"] }),
    await project({ "Metadata/plate_1.gcode": "example" }),
    await project({}, { printer_model: "" }),
  ]) {
    await writeFile(path, bytes);
    const current = await call("model_audit", { file });
    assert.match(
      (await call("bambu_slice", { file, sha256: current.sha256 })).error,
      /unsliced/,
    );
  }
  await link(path, join(dir, "linked.3mf"));
  assert.match(
    (await call("model_audit", { file: "linked.3mf" })).error,
    /unlinked/,
  );
  for (const file of [
    "../plate.3mf",
    "x/plate.3mf",
    "x\\plate.3mf",
    "file.txt",
  ])
    assert.ok(
      (await c.callTool({ name: "model_audit", arguments: { file } })).isError,
    );
});
test("rectangular profile bounds, exclusion zone and height produce advisory checks", async () => {
  const r = await auditModel(
    await project(
      {},
      {
        printable_area: ["0x0", "15x0", "15x45", "0x45"],
        bed_exclude_area: ["0x0", "10x0", "10x33", "0x33"],
        printable_height: "2",
      },
    ),
    "3mf",
  );
  for (const phrase of ["profile bed", "exclusion zone", "build height"])
    assert.ok(r.mesh.warnings.some((s) => s.includes(phrase)));
});

test("only exact stock printer and nozzle metadata qualify for an installed preset", async () => {
  const config = {
    printer_settings_id: "Bambu Lab P1S 0.4 nozzle",
    printer_variant: "0.4",
    nozzle_diameter: ["0.4"],
    inherits_group: ["", "", ""],
    different_settings_to_system: ["layer_height", "", ""],
    machine_start_gcode: "generic startup",
  };
  const audit = async (changes) =>
    (await auditModel(await project({}, { ...config, ...changes }), "3mf"))
      .stockMachine;
  assert.deepEqual(await audit({}), {
    name: config.printer_settings_id,
    model: "Bambu Lab P1S",
    variant: "0.4",
  });
  for (const change of [
    { printer_settings_id: "My custom P1S" },
    { printer_model: "Bambu Lab X1C" },
    { printer_variant: "0.6" },
    { nozzle_diameter: ["0.6"] },
    { nozzle_diameter: ["0.4", "0.4"] },
    { inherits_group: ["", "", "Custom"] },
    { different_settings_to_system: ["", "", "machine_start_gcode"] },
    { different_settings_to_system: [] },
  ])
    assert.equal(await audit(change), null);
});
