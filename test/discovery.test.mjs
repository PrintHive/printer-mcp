import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { catalog, candidates } from "../dist/discovery.js";
const query = {
  material: "PLA",
  grams: 1000,
  finish: "matte",
  colorName: "purple",
  targetHex: "#663399",
};
const row = {
  filamentId: "x",
  name: "Purple",
  brand: "Brand",
  material_type: "PLA",
  color: "#663399",
  colors: [],
  colorName: "Purple",
  diameter: 1.75,
};
async function connect(t, allow = false, hosted = false) {
  const client = new Client({ name: "discovery-test", version: "1" });
  t.after(() => client.close());
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [
        "dist/discovery-demo.js",
        ...(allow ? ["--allow-simulated-assignment"] : []),
      ],
      env: { PRINTER_MCP_HOSTED: hosted ? "1" : "0" },
    }),
  );
  return client;
}
test("read only and hosted demos have no assignment tool", async (t) => {
  for (const args of [
    [false, false],
    [true, true],
  ]) {
    const c = await connect(t, ...args);
    assert.deepEqual(
      (await c.listTools()).tools.map((x) => x.name),
      ["find_filament"],
    );
  }
});
test("Find a 1 kg matte purple PLA close to #663399 and assign it to my printer's AMS slot A2.", async (t) => {
  const c = await connect(t, true);
  const assign = (action, token) =>
    c.callTool({
      name: "simulate_spool_assignment",
      arguments: { slot: "A2", spool: "fixture-spool", action, token },
    });
  assert.ok((await assign("preview")).isError);
  const search = await c.callTool({ name: "find_filament", arguments: query });
  assert.equal(JSON.parse(search.content[0].text).products.length, 2);
  assert.equal(search.structuredContent.simulated, true);
  const stale = await assign("preview");
  const preview = await assign("preview");
  assert.ok((await assign("confirm", stale.structuredContent.token)).isError);
  assert.equal((await assign("read")).structuredContent.assignedSpool, null);
  const results = await Promise.all(
    [1, 2].map(() => assign("confirm", preview.structuredContent.token)),
  );
  assert.equal(results.filter((r) => !r.isError).length, 1);
  const read = await assign("read");
  assert.deepEqual(read.structuredContent, {
    simulated: true,
    slot: "A2",
    assignedSpool: "fixture-spool",
    materialLoaded: false,
    metadataChanged: false,
  });
  if (process.env.DISCOVERY_PROOF)
    console.log(
      JSON.stringify({
        query,
        response: search.content,
        readBack: read.content,
      }),
    );
});
test("structured search rejects retailer URLs and raw logo links", async (t) => {
  const c = await connect(t);
  for (const brand of [
    "https://example.org/item?ref=private",
    "https://example.org/logo.png",
  ]) {
    assert.ok(
      (
        await c.callTool({
          name: "find_filament",
          arguments: { ...query, brand },
        })
      ).isError,
    );
  }
});
test("coalesces requests, permits only the public API and omits sensitive fields", async () => {
  let calls = 0;
  const search = catalog("fixture", async (url, options) => {
    calls++;
    assert.equal(
      url.origin + url.pathname,
      "https://api.printhiv3d.com/v1/filaments/search",
    );
    assert.equal(options.redirect, "error");
    assert.equal(options.headers["x-api-key"], "fixture");
    return Response.json({
      filaments: [{ ...row, organization_id: "private" }, row],
      hasMore: false,
    });
  });
  const [a] = await Promise.all([search(query), search(query)]);
  assert.equal(calls, 1);
  const products = candidates(a.filaments, query);
  assert.equal(products.length, 1);
  assert.equal(products[0].grams, null);
  assert.ok(!JSON.stringify(products).includes("private"));
  assert.deepEqual(candidates([row], { ...query, brand: "Other" }), []);
});
test("outages, oversized pages, redirects and request storms fail closed", async () => {
  for (const response of [
    new Response("", { status: 503 }),
    Response.redirect("https://example.org"),
    Response.json({ x: "x".repeat(300000) }),
    Response.json({}),
  ]) {
    await assert.rejects(catalog("key", async () => response)(query));
  }
  let now = 0;
  const search = catalog(
    "key",
    async () => Response.json({ filaments: [], hasMore: false }),
    () => now,
  );
  for (let i = 0; i < 20; i++) await search(query);
  assert.throws(() => search(query));
  now = 60000;
  await search(query);
});
test("search sends finish, retains translucent and subtype evidence, and isolates malformed rows", async () => {
  const result = await catalog("fixture", async (url) => {
    assert.equal(url.searchParams.get("q"), "PLA matte purple");
    return Response.json({
      total: 3,
      hasMore: false,
      matchMode: "strict",
      originalQuery: null,
      filaments: [
        {
          ...row,
          id: "x",
          category: "filament",
          acceptedByCreate: true,
          material_type: "PLA Matte",
          color: "#66339980",
          organization_id: "private",
        },
        { ...row, filamentId: "plus", material_type: "PLA+" },
        { ...row, colorName: "x".repeat(101) },
      ],
    });
  })(query);
  assert.equal(result.skipped, 1);
  const products = candidates(result.filaments, query);
  assert.equal(products.length, 2);
  assert.deepEqual(products[0].swatches, ["#66339980"]);
  assert.equal(products[0].scope, "organization");
});
test("only local stdio with explicit opt-in adds the live read tool", async (t) => {
  for (const [key, hosted, visible] of [
    ["", "0", false],
    ["fixture", "1", false],
    ["fixture", "0", true],
  ]) {
    const client = new Client({ name: "surface", version: "1" });
    t.after(() => client.close());
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ["dist/cli.js", "serve", ...(key ? ["--filaments"] : [])],
        env: { PRINTER_MCP_HOSTED: hosted },
      }),
    );
    assert.equal(
      (await client.listTools()).tools.some((t) => t.name === "find_filament"),
      visible,
    );
  }
});
