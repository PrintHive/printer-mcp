import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  registerFilamentDiscovery,
  sampleProviders,
} from "../dist/filament/index.js";
import { mount } from "../ui/filament/card.js";

const html = readFileSync("ui/filament/card.html", "utf8").replace(
  /<script>[\s\S]*<\/script>/,
  "",
);
const settle = () => new Promise((r) => setTimeout(r, 40));

async function setup(t, { providers = {}, intercept, simulate = true } = {}) {
  const server = new McpServer({ name: "fixture", version: "1" });
  registerFilamentDiscovery(
    server,
    { ...sampleProviders(), ...providers },
    { hosted: false, simulate },
  );
  const client = new Client(
    { name: "fixture", version: "1" },
    { capabilities: { elicitation: { form: {} } } },
  );
  client.setRequestHandler(ElicitRequestSchema, async () => ({
    action: "accept",
    content: { confirm: true },
  }));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  t.after(() => client.close());
  const { document: doc } = new JSDOM(html, { pretendToBeVisual: true }).window;
  const calls = [],
    told = [],
    links = [];
  const app = {
    callServerTool: async (x) => {
      calls.push(x);
      return intercept
        ? intercept(x, () => client.callTool(x))
        : client.callTool(x);
    },
    updateModelContext: async (x) => {
      told.push(x.content[0].text);
    },
    openLink: async (x) => {
      links.push(x.url);
      return {};
    },
  };
  mount(app, doc);
  app.ontoolresult(
    await client.callTool({
      name: "filament_discover",
      arguments: {
        material: "PLA",
        finish: "matte",
        hex: "#663399",
        netWeightGrams: 1000,
        slot: "A2",
      },
    }),
  );
  const $ = (id) => doc.getElementById(id);
  const button = (label) =>
    [...doc.querySelectorAll("button")].find(
      (x) => (x.getAttribute("aria-label") ?? x.textContent) === label,
    );
  const change = async (name, value) => {
    const f = $("refine").elements.namedItem(name);
    f.value = value;
    f.dispatchEvent(new doc.defaultView.Event("change", { bubbles: true }));
    await settle();
  };
  return { app, doc, $, button, change, calls, told, links };
}
test("the card leads with a catalog option and selects nothing by itself", async (t) => {
  const { $, calls, button, links } = await setup(t);
  assert.match(
    $("request").textContent,
    /Matte PLA · 1 kg · target #663399 → studio-1 \/ A2/,
  );
  assert.match(
    $("lead").textContent,
    /Catalog option.*Tessel Royal Violet.*Visual comparison only.*\$21\.99.*Sample Filament Shop.*High.*Fits this AMS/,
  );
  assert.equal($("source").textContent, "Sample data");
  assert.ok($("assign").hidden);
  assert.deepEqual(calls, []);
  button("View at Sample Filament Shop ↗").click();
  assert.deepEqual(links, ["https://example.com/filament/tessel-royal-violet"]);
});
test("choosing previews four separate states and simulating changes one", async (t) => {
  const { $, calls, told } = await setup(t);
  $("choose").click();
  await settle();
  assert.deepEqual(
    calls.map((c) => c.name),
    ["discovery_preview"],
  );
  assert.match(told[0], /selection only/);
  const states = () =>
    [...$("assign").querySelectorAll(".ledger dd")].map((x) => x.textContent);
  const before = states();
  assert.match(before[1], /None on hand/);
  assert.match(
    before[2],
    /Recorded: Black · PETG.*Would become: Tessel Royal Violet/,
  );
  assert.match(before[3], /Printer reports PETG/);
  $("simulate").click();
  await settle();
  const after = states();
  assert.match(
    after[2],
    /Recorded: Black · PETG.*Simulated: Tessel Royal Violet/,
  );
  assert.deepEqual(
    [after[0], after[1], after[3]],
    [before[0], before[1], before[3]],
  );
  assert.match($("outcome").textContent, /Simulated only/);
  assert.ok($("simulate").disabled);
});
test("read-only shows the preview and the reason, with no simulate button", async (t) => {
  const { $ } = await setup(t, { simulate: false });
  $("choose").click();
  await settle();
  assert.equal($("simulate"), null);
  assert.match($("why").textContent, /Read-only mode/);
  assert.equal($("assign").querySelectorAll(".ledger dd").length, 4);
});
test("comparison holds up to three filaments", async (t) => {
  const { $, button } = await setup(t);
  for (const n of [
    "Tessel Royal Violet, 1 kg",
    "Northline Iris, 1 kg",
    "Fathom Plum Night, 1 kg",
  ])
    button("Compare " + n).click();
  assert.equal($("compare").querySelectorAll("dt").length, 10);
  assert.equal($("compare").querySelectorAll("dd").length, 30);
  assert.ok(button("Compare Coilworks Amethyst, 1 kg").disabled);
});
test("refining keeps the target, clears a choice that left the results and keeps focus", async (t) => {
  const { $, change, calls, told, doc } = await setup(t);
  $("choose").click();
  await settle();
  $("toggle").click();
  $("refine").elements.namedItem("finish").focus();
  assert.equal(doc.activeElement.name, "finish");
  await change("finish", "silk");
  const q = calls.find((c) => c.name === "discovery_refine").arguments;
  assert.deepEqual(
    [q.finish, q.printer, q.slot, q.netWeightGrams],
    ["silk", "studio-1", "A2", 1000],
  );
  assert.match($("lead").textContent, /Northline Regal/);
  assert.equal(doc.activeElement.name, "finish");
  assert.match($("assign").textContent, /Assign Tessel Royal Violet/);
  await change("material", "PETG");
  assert.ok($("assign").hidden);
  assert.match(told.at(-1), /no filament chosen/);
});
test("a slow older search cannot replace a newer one", async (t) => {
  let release;
  const { $, change } = await setup(t, {
    intercept: async (x, go) => {
      if (x.arguments.finish === "silk")
        await new Promise((r) => (release = r));
      return go();
    },
  });
  await change("finish", "silk");
  await change("finish", "standard");
  const shown = $("request").textContent;
  release();
  await settle();
  assert.match(shown, /Standard PLA/);
  assert.equal($("request").textContent, shown);
});
test("a preview that changed before confirming is shown again, not simulated", async (t) => {
  const base = sampleProviders();
  let n = 0;
  const { $, calls } = await setup(t, {
    providers: { spoolsOnHand: async () => n },
  });
  $("choose").click();
  await settle();
  n = 2;
  $("simulate").click();
  await settle();
  assert.ok(!calls.some((c) => c.name === "discovery_simulate"));
  assert.match($("outcome").textContent, /changed/);
  assert.match($("assign").textContent, /2 spools on hand/);
});
test("catalog markup is shown as text and failures keep the last results", async (t) => {
  const base = sampleProviders();
  const [f] = await base.filaments("PLA");
  let fail = false;
  const { $, change, doc } = await setup(t, {
    providers: {
      filaments: async () => {
        if (fail) throw Error();
        return [{ ...f, brand: "<img src=x onerror=alert(1)>" }];
      },
    },
  });
  assert.match($("lead").textContent, /<img src=x/);
  assert.equal(doc.querySelectorAll('img[src="x"]').length, 0);
  fail = true;
  await change("finish", "silk");
  assert.match($("message").textContent, /unavailable/);
  assert.match($("lead").textContent, /Royal Violet/);
});
test("authenticated search results render without invented offers, printer data or markup", async (t) => {
  const { registerDiscovery, catalog } = await import("../dist/discovery.js");
  const server = new McpServer({ name: "catalog", version: "1" });
  const sample = {
    filamentId: "A",
    material_type: "PLA",
    organization_id: "hidden",
    colorName: "Violet",
    colors: ["#66339980", "#123456"],
    color: null,
    name: "<script>sample</script>",
    brand: "Acme",
    diameter: 1.75,
  };
  registerDiscovery(
    server,
    catalog("fixture", async () =>
      Response.json({
        hasMore: false,
        filaments: [
          sample,
          { ...sample, brand: "Beta", filamentId: "B", colors: [] },
        ],
      }),
    ),
  );
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  t.after(() => client.close());
  const [tool] = (await client.listTools()).tools;
  assert.equal(
    tool._meta.ui.resourceUri,
    "ui://printhive/filament-discovery.html",
  );
  const { document: doc } = new JSDOM(html).window;
  const app = { updateModelContext: async () => {} };
  mount(app, doc);
  app.ontoolresult(
    await client.callTool({
      name: "find_filament",
      arguments: { material: "PLA" },
    }),
  );
  const lead = doc.querySelector("#lead");
  assert.match(lead.textContent, /Acme Violet/);
  assert.match(lead.textContent, /Organization catalog/);
  assert.match(lead.textContent, /#66339980, #123456/);
  assert.match(lead.textContent, /AMS fit unknown/);
  assert.equal(lead.querySelector("script"), null);
  doc.querySelector("#choose").click();
  assert.match(
    doc.querySelector("#assign").textContent,
    /No inventory or printer changes/,
  );
  assert.equal(doc.querySelector("#simulate"), null);
  const select = doc.querySelector("select");
  select.value = "Beta";
  select.dispatchEvent(new doc.defaultView.Event("change", { bubbles: true }));
  assert.match(lead.textContent, /Beta Violet/);
  assert.match(lead.textContent, /Unknown/);
});
