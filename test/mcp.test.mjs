import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { Entry } from "@napi-rs/keyring";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../dist/server.js";
import { Inventory, manifest } from "../dist/store.js";
import { report, configure } from "../dist/metrics.js";
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), "printer-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function setup(t) {
  const map = new Map();
  const inventory = new Inventory(temp(t), (id) => ({
    getPassword: () => map.get(id),
    setPassword: (value) => map.set(id, value),
    deletePassword: () => map.delete(id),
  }));
  const p = inventory.save(
    { name: "studio", kind: "moonraker", host: "192.168.0.1", port: 7125 },
    "test-only-secret",
  );
  return { inventory, p, map };
}
test("local files and migration exclude keys, changed targets fail closed", (t) => {
  const { inventory, p, map } = setup(t);
  assert.equal(inventory.secret(inventory.list()[0]), "test-only-secret");
  assert.ok(
    !readFileSync(join(inventory.dir, p.id + ".printer"), "utf8").includes(
      "test-only-secret",
    ),
  );
  assert.deepEqual(Object.keys(manifest([p]).printers[0]), [
    "name",
    "kind",
    "host",
    "port",
    "serial",
  ]);
  assert.throws(() => inventory.secret({ ...p, host: "192.168.0.2" }));
  assert.throws(() => inventory.save({ ...p, host: "8.8.8.8" }, ""));
  assert.throws(() => inventory.save(p, ""));
  inventory.remove(p);
  assert.equal(map.size + inventory.list().length, 0);
});
test(
  "native keyring round trip with temporary test entry",
  { skip: process.env.TEST_NATIVE !== "1" },
  () => {
    const entry = new Entry("com.hiv3d.printer-mcp.test", randomUUID());
    try {
      entry.setPassword("test-value");
      assert.equal(entry.getPassword(), "test-value");
    } finally {
      entry.deletePassword();
    }
    assert.equal(entry.getPassword(), null);
  },
);
test("MCP tools expose aliases only, isolate failures and count live responses", async (t) => {
  const { inventory } = setup(t);
  inventory.save(
    { name: "other", host: "192.168.1.12", port: 80, kind: "octoprint" },
    "",
  );
  let counts;
  const server = createServer(
    inventory,
    async (p, s) => {
      if (!s) throw Error("sensitive");
      return { state: "idle" };
    },
    async (...args) => {
      counts = args.slice(0, 2);
    },
  );
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await server.connect(a);
  await client.connect(b);
  t.after(() => client.close());
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    assert.doesNotMatch(
      JSON.stringify(r),
      /192\.168|test-only-secret|sensitive/,
    );
    return r;
  };
  assert.ok(
    (await client.listTools()).tools.some((t) => t.name === "printer_monitor"),
  );
  assert.equal(
    JSON.parse((await call("list_printers")).content[0].text).printers.length,
    2,
  );
  assert.equal(
    (await call("printer_status", { name: "studio" })).isError,
    false,
  );
  assert.equal(
    (await call("printer_status", { name: "absent" })).isError,
    true,
  );
  await call("fleet_status");
  assert.deepEqual(counts, [2, 1]);
});
test("stdio client can call packaged CLI without printers", async (t) => {
  const dir = temp(t);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve("dist/cli.js")],
      env: { HOME: dir, USERPROFILE: dir },
    }),
  );
  t.after(() => client.close());
  assert.equal(
    (await client.callTool({ name: "list_printers", arguments: {} })).content[0]
      .text,
    '{"printers":[]}',
  );
});
test("opt-in only, count ranges, daily limit and DNT", async (t) => {
  const dir = temp(t),
    requests = [];
  const submit = () =>
    report(9, 4, dir, async (url, options) => {
      requests.push([url, JSON.parse(options.body)]);
      return new Response();
    });
  await submit();
  assert.equal(requests.length, 0);
  assert.throws(() => configure("http://example.org", dir));
  configure("https://example.org", dir);
  const old = process.env.DO_NOT_TRACK;
  try {
    process.env.DO_NOT_TRACK = "1";
    await submit();
    assert.equal(requests.length, 0);
    delete process.env.DO_NOT_TRACK;
    await Promise.all([submit(), submit()]);
    assert.deepEqual(requests, [
      ["https://example.org/trpc/count", { saved: "6+", connected: "3-5" }],
    ]);
    configure(undefined, dir);
  } finally {
    if (old === undefined) delete process.env.DO_NOT_TRACK;
    else process.env.DO_NOT_TRACK = old;
  }
});

import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
test("account handoff offers fixed links without requesting credentials or claiming success", async (t) => {
  const server = createServer();
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await server.connect(a);
  await client.connect(b);
  t.after(() => client.close());
  const call = (args) =>
    client.callTool({ name: "printhive_account", arguments: args });
  for (const action of ["signup", "login"]) {
    const result = JSON.parse((await call({ action })).content[0].text);
    assert.equal(result.url, "https://app.printhiv3d.com/" + action);
    assert.equal(result.status, "manual");
    assert.equal(result.agentAccessGranted, false);
  }
  assert.equal(
    (await call({ action: "signup", email: "example@example.org" })).isError,
    true,
  );
  assert.equal((await call({ action: "other" })).isError, true);
});
test("URL prompts respect decline and cancellation. Acceptance only means navigation", async (t) => {
  const server = createServer();
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client(
    { name: "test", version: "1" },
    { capabilities: { elicitation: { url: {} } } },
  );
  let action;
  const requests = [];
  client.setRequestHandler(ElicitRequestSchema, async (req) => {
    requests.push(req.params);
    return { action };
  });
  await server.connect(a);
  await client.connect(b);
  t.after(() => client.close());
  for (action of ["accept", "decline", "cancel"]) {
    const response = await client.callTool({
      name: "printhive_account",
      arguments: { action: "signup" },
    });
    const result = JSON.parse(response.content[0].text);
    assert.equal(
      result.status,
      action === "accept" ? "navigation_accepted" : action,
    );
    assert.equal(result.agentAccessGranted, false);
    assert.equal(result.url, undefined);
  }
  assert.equal(requests.length, 3);
  assert.equal(new Set(requests.map((r) => r.elicitationId)).size, 3);
  for (const req of requests) {
    assert.equal(req.mode, "url");
    assert.equal(req.url, "https://app.printhiv3d.com/signup");
  }
});
test("interactive signup requires explicit email and browser approvals and keeps pairing material out of tool output", async (t) => {
  let consent = "decline",
    navigation = "accept",
    requests = 0;
  const pair = async (email, show) => {
    assert.equal(email, "demo@example.org");
    requests++;
    await show(
      "https://app.printhiv3d.com/agent/claim?claim_attempt_token=cat_fixture",
      "123456",
    );
    return { connection: "sample", expires: "2030-01-01T00:00:00Z" };
  };
  const server = createServer(undefined, undefined, undefined, pair);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client(
    { name: "test", version: "1" },
    { capabilities: { elicitation: { form: {}, url: {} } } },
  );
  client.setRequestHandler(ElicitRequestSchema, async (req) => {
    if (req.params.mode === "form")
      return consent === "accept"
        ? { action: consent, content: { email: "demo@example.org" } }
        : { action: consent };
    assert.match(req.params.message, /123456/);
    return { action: navigation };
  });
  await server.connect(a);
  await client.connect(b);
  t.after(() => client.close());
  const run = async () => {
    const r = await client.callTool({
      name: "printhive_connect",
      arguments: {},
    });
    assert.doesNotMatch(JSON.stringify(r), /123456|demo@example|cat_fixture/);
    return JSON.parse(r.content[0].text).status;
  };
  assert.equal(await run(), "decline");
  assert.equal(requests, 0);
  consent = "accept";
  navigation = "cancel";
  assert.equal(await run(), "cancelled");
  navigation = "accept";
  assert.equal(await run(), "connected");
  assert.equal(requests, 2);
});
