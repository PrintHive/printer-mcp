import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerSliceProviders } from "../dist/slice-providers.js";

const sourceFileId = randomUUID(),
  profileSetId = randomUUID(),
  requestId = randomUUID(),
  outputFileId = randomUUID();
const slicer = "bambu_studio";
const submit = {
  provider: "cloudslice",
  slicer,
  sourceFileId,
  profileSetId,
  confirm: true,
};
const view = {
  slicer,
  sourceFileId,
  profileSetId,
  requestId,
  outputFileId: null,
  progressPercent: 0,
  state: "in_progress",
  phase: "queued",
  quality: null,
  failure: null,
  privateField: "omit",
};
async function setup(t, respond, keys = (p) => "fixture-" + p, env = {}) {
  const server = new McpServer({ name: "printer-mcp", version: "1" });
  const calls = [],
    connections = [];
  registerSliceProviders(server, env, keys, async (url, init) => {
    const headers = new Headers(init.headers);
    connections.push([
      String(url),
      headers.get("x-api-key"),
      init.redirect,
      headers.has("authorization"),
    ]);
    if (init.method === "GET") return new Response(null, { status: 405 });
    const req = JSON.parse(init.body);
    if (req.id === undefined) return new Response(null, { status: 202 });
    let result;
    if (req.method === "initialize")
      result = {
        protocolVersion: req.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "fixture", version: "1" },
      };
    else {
      calls.push(req.params);
      result = {
        content: [{ type: "text", text: JSON.stringify(respond(req.params)) }],
      };
    }
    return Response.json({ jsonrpc: "2.0", id: req.id, result });
  });
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  t.after(async () => {
    await client.close();
    await server.close();
  });
  const call = async (name, args = {}) => {
    const response = await client.callTool({ name, arguments: args });
    const text = response.content[0].text;
    assert.doesNotMatch(text, /fixture-|privateField|secret detail/);
    return response.isError ? { error: text } : JSON.parse(text);
  };
  return { calls, connections, call };
}
test("options are local-only, distinguish saved credentials from availability", async (t) => {
  const { call, connections } = await setup(
    t,
    () => null,
    (p) => (p === "cloudslice" ? "fixture-cloudslice" : null),
    { PRINTER_MCP_MODEL_DIR: tmpdir(), PRINTER_MCP_ENABLE_SLICING: "1" },
  );
  const r = await call("slice_options");
  assert.equal(r.default, "local");
  assert.deepEqual(
    r.options.map((o) => o.provider),
    ["local", "cloudslice", "slicelab"],
  );
  assert.ok(
    r.options[0].enabled &&
      r.options[1].credentialSaved &&
      r.options[2].experimental,
  );
  assert.equal(r.options[2].credentialSaved, false);
  assert.ok(
    (await call("slice_submit", { ...submit, provider: "slicelab" })).error,
  );
  assert.equal(connections.length, 0);
});
test("cloud library and profiles expose only selected fields and use Print Hive credentials", async (t) => {
  const { call, calls, connections } = await setup(t, ({ name }) =>
    name === "model_files_list"
      ? {
          model_files: [
            { id: sourceFileId, filename: "a.stl", metadata: "secret detail" },
            { id: randomUUID(), filename: "a.gcode.3mf" },
          ],
        }
      : {
          data: [
            {
              kind: "printer",
              name: "P1S",
              slicer,
              profileId: profileSetId,
              privateField: "secret detail",
            },
          ],
        },
  );
  assert.deepEqual((await call("slice_sources")).sources, [
    { sourceFileId, filename: "a.stl" },
  ]);
  assert.equal(
    (
      await call("slice_profiles", {
        provider: "cloudslice",
        kind: "printer",
        slicer,
      })
    ).profiles[0].name,
    "P1S",
  );
  assert.deepEqual(
    calls.map((c) => c.name),
    ["model_files_list", "slice_profiles_list"],
  );
  assert.ok(connections.length > 0);
  for (const c of connections)
    assert.deepEqual(c, [
      "https://api.printhiv3d.com/v1/mcp",
      "fixture-cloudslice",
      "error",
      false,
    ]);
});
test("experimental lab accepts profile IDs, never local paths, keys or a caller-selected host", async (t) => {
  const { call, calls, connections } = await setup(t, ({ name }) =>
    name === "slice_request_create"
      ? view
      : {
          ...view,
          phase: "completed",
          state: "completed",
          outputFileId,
          progressPercent: 100,
          quality: {
            passed: true,
            errorCount: 0,
            warningCount: 1,
            findings: ["secret detail"],
          },
        },
  );
  const profiles = {
    printerProfileId: randomUUID(),
    filamentProfileIds: [randomUUID()],
    processProfileId: randomUUID(),
  };
  const p = {
    provider: "slicelab",
    slicer,
    sourceFileId,
    ...profiles,
    confirm: true,
  };
  for (const changes of [
    { confirm: false },
    { profileSetId },
    { provider: "local" },
    { printerProfileId: undefined },
    { file: "private.3mf" },
    { endpoint: "https://example.org" },
  ]) {
    assert.ok((await call("slice_submit", { ...p, ...changes })).error);
  }
  assert.equal(connections.length, 0);
  const created = await call("slice_submit", p);
  assert.equal(created.experimental, true);
  assert.equal(created.printed, false);
  assert.deepEqual(calls[0], {
    name: "slice_request_create",
    arguments: {
      ...profiles,
      sourceFileId,
      slicer,
      executor: "cloud",
      confirm: true,
    },
  });
  const result = await call("slice_status", {
    provider: "slicelab",
    requestId,
  });
  assert.equal(result.outputFileId, outputFileId);
  assert.equal(result.quality.warningCount, 1);
  for (const c of connections)
    assert.deepEqual(c, [
      "http://127.0.0.1:13042/v1/mcp",
      "fixture-slicelab",
      "error",
      false,
    ]);
});
test("interrupted create never retries and can be reconciled by source", async (t) => {
  const { call, calls } = await setup(t, ({ name }) => {
    if (name === "slice_request_create") throw Error("secret detail");
    return { data: [view, { ...view, sourceFileId: randomUUID() }] };
  });
  assert.match((await call("slice_submit", submit)).error, /unconfirmed/);
  const { requests } = await call("slice_status", {
    provider: "cloudslice",
    sourceFileId,
  });
  assert.deepEqual(
    requests.map((r) => r.requestId),
    [requestId],
  );
  assert.deepEqual(
    calls.map((c) => c.name),
    ["slice_request_create", "slice_request_list"],
  );
  assert.deepEqual(calls[0].arguments, {
    sourceFileId,
    slicer,
    profileSetId,
    confirm: true,
    executor: "cloud",
  });
});
test("mismatched provider results and locked keyring errors are withheld", async (t) => {
  const { call } = await setup(t, () => ({
    ...view,
    sourceFileId: randomUUID(),
  }));
  assert.match((await call("slice_submit", submit)).error, /unconfirmed/);
  assert.ok(
    (
      await call("slice_status", {
        provider: "cloudslice",
        requestId: randomUUID(),
      })
    ).error,
  );
  const locked = await setup(
    t,
    () => null,
    () => {
      throw Error("secret detail");
    },
  );
  assert.ok((await locked.call("slice_sources")).error);
  assert.equal(locked.connections.length, 0);
});
