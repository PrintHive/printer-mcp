import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  registerFilamentDiscovery,
  sampleProviders,
  cardUri,
} from "../dist/filament/index.js";

const request = {
  material: "PLA",
  finish: "matte",
  hex: "#663399",
  netWeightGrams: 1000,
  slot: "A2",
};
const a2 = {
  filamentId: "tessel-royal-violet",
  material: "PLA",
  printer: "studio-1",
  slot: "A2",
};
const yes = async () => ({ action: "accept", content: { confirm: true } });

async function setup(t, { providers = {}, confirm, ...options } = {}) {
  const server = new McpServer({ name: "fixture", version: "1" });
  registerFilamentDiscovery(
    server,
    { ...sampleProviders(), ...providers },
    { hosted: false, simulate: true, ...options },
  );
  const client = new Client(
    { name: "fixture", version: "1" },
    { capabilities: confirm ? { elicitation: { form: {} } } : {} },
  );
  if (confirm) client.setRequestHandler(ElicitRequestSchema, confirm);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  t.after(() => client.close());
  const call = (name, args) => client.callTool({ name, arguments: args });
  return {
    client,
    call,
    preview: (extra) => call("discovery_preview", { ...a2, ...extra }),
    simulate: (ticket) => call("discovery_simulate", { ticket }),
  };
}
const names = async (client) =>
  (await client.listTools()).tools.map((x) => x.name).sort();

test("the card is self-contained and discovery works without it", async (t) => {
  const { client, call } = await setup(t);
  const { tools } = await client.listTools();
  assert.equal(
    tools.find((x) => x.name === "filament_discover")._meta.ui.resourceUri,
    cardUri,
  );
  for (const x of tools.filter((x) => x.name.startsWith("discovery_")))
    assert.deepEqual(x._meta.ui.visibility, ["app"]);
  const {
    contents: [card],
  } = await client.readResource({ uri: cardUri });
  assert.equal(card.mimeType, "text/html;profile=mcp-app");
  assert.deepEqual(card._meta.ui.csp, {
    connectDomains: [],
    resourceDomains: [],
  });
  assert.match(card.text, /data:font\/woff2;base64/);
  assert.doesNotMatch(card.text, /<script src=|<link|\/\* app \*\//);
  const r = await call("filament_discover", request);
  assert.match(
    r.content[0].text,
    /1\. Tessel Matte PLA, Royal Violet #64359A · visual comparison only/,
  );
  assert.match(r.content[0].text, /not real products or prices/);
  assert.match(
    r.content[0].text,
    /Nothing was bought, added to inventory, assigned or loaded/,
  );
  assert.deepEqual(r.structuredContent.target, {
    printer: "studio-1",
    slot: "A2",
  });
  assert.doesNotMatch(
    JSON.stringify([r.content, r.structuredContent]),
    /data:image/,
  );
  assert.match(r._meta.images["tessel-royal-violet"].src, /^data:image\/svg/);
});
test("read-only by default, when hosted and without a confirmation form", async (t) => {
  for (const [options, reason, registered] of [
    [{ simulate: false, confirm: yes }, /turned off/, false],
    [{ hosted: true, confirm: yes }, /hosted/, false],
    [{ hosted: undefined, confirm: yes }, /hosted/, true],
    [{}, /confirmation form/, true],
  ]) {
    const { client, preview } = await setup(t, options);
    assert.equal(
      (await names(client)).includes("discovery_simulate"),
      registered,
    );
    const r = await preview();
    assert.equal(r.structuredContent.canSimulate, false);
    assert.match(r.structuredContent.readOnlyReason, reason);
    assert.equal(r._meta?.ticket, undefined);
  }
});
test("a simulation changes only simulated metadata", async (t) => {
  const { preview, simulate } = await setup(t, { confirm: yes });
  const before = await preview();
  assert.ok(!(await simulate(before._meta.ticket)).isError);
  const after = (await preview()).structuredContent;
  assert.equal(after.metadata.simulated.label, "Tessel Royal Violet");
  assert.equal(after.metadata.recorded.label, "Black");
  assert.deepEqual(after.load, before.structuredContent.load);
  assert.equal(after.load.observed.material, "PETG");
  assert.deepEqual(after.inventory, { spools: 0 });
  assert.equal(
    (await preview({ slot: "A3" })).structuredContent.metadata.simulated,
    null,
  );
});
test("a ticket is single use, expires and needs explicit confirmation", async (t) => {
  let clock = 1_000_000,
    answer = { action: "decline" };
  const { preview, simulate } = await setup(t, {
    now: () => clock,
    confirm: async () => answer,
  });
  const ticket = async () => (await preview())._meta.ticket;
  assert.match((await simulate(await ticket())).content[0].text, /Cancelled/);
  answer = { action: "accept", content: { confirm: false } };
  assert.match((await simulate(await ticket())).content[0].text, /Cancelled/);
  answer = { action: "accept", content: { confirm: true } };
  const late = await ticket();
  clock += 45_001;
  assert.ok((await simulate(late)).isError);
  const good = await ticket();
  assert.ok(!(await simulate(good)).isError);
  assert.ok((await simulate(good)).isError);
});
test("a slot that changes while the form is open refuses the simulation", async (t) => {
  const base = sampleProviders();
  let changed = false;
  const { preview, simulate } = await setup(t, {
    providers: {
      printers: async () => {
        const rows = await base.printers();
        if (changed)
          rows[0].slots[1].observed = {
            material: "ABS",
            hex: null,
            label: null,
          };
        return rows;
      },
    },
    confirm: async () => ((changed = true), yes()),
  });
  assert.match(
    (await simulate((await preview())._meta.ticket)).content[0].text,
    /out of date/,
  );
  assert.equal((await preview()).structuredContent.metadata.simulated, null);
});
test("two open confirmations cannot both apply to one slot", async (t) => {
  let release;
  const gate = new Promise((r) => (release = r));
  const { preview, simulate } = await setup(t, {
    confirm: async () => (await gate, yes()),
  });
  const [one, two] = [
    (await preview())._meta.ticket,
    (await preview())._meta.ticket,
  ];
  const first = simulate(one);
  assert.ok((await simulate(two)).isError);
  release();
  assert.ok(!(await first).isError);
});
test("a slot in use and a spool that does not fit get no ticket", async (t) => {
  const { preview } = await setup(t, { confirm: yes });
  for (const [change, why] of [
    [{ slot: "A1" }, /feeding a print/],
    [{ filamentId: "bulk-grape" }, /does not fit the AMS/],
  ]) {
    const r = await preview(change);
    assert.match(r.structuredContent.blockers.join(), why);
    assert.equal(r._meta?.ticket, undefined);
  }
  assert.ok((await preview({ slot: "B1" })).isError);
});
test("unknown stock and presence stay unknown", async (t) => {
  const base = sampleProviders();
  const { preview } = await setup(t, {
    providers: {
      spoolsOnHand: async () => {
        throw Error("private detail");
      },
      printers: async () => {
        const rows = await base.printers();
        Object.assign(rows[0].slots[1], {
          presence: "unknown",
          observed: null,
          inUse: null,
        });
        return rows;
      },
    },
  });
  const { structuredContent: s } = await preview();
  assert.equal(s.inventory.spools, null);
  assert.equal(s.load.presence, "unknown");
  assert.match(s.warnings.join(), /in use/);
});
test("two printers are never guessed between and provider faults stay private", async (t) => {
  const base = sampleProviders();
  const two = await setup(t, {
    providers: {
      printers: async () => {
        const [p] = await base.printers();
        return [p, { ...p, name: "studio-2" }];
      },
    },
  });
  const r = await two.call("filament_discover", request);
  assert.deepEqual(r.structuredContent.target, { printer: null, slot: null });
  assert.equal(r.structuredContent.matches[0].compatibility.verdict, "unknown");
  assert.match(r.content[0].text, /Choose a printer/);
  const down = await setup(t, {
    providers: {
      filaments: async () => {
        throw Error("private detail");
      },
    },
  });
  const e = await down.call("filament_discover", request);
  assert.ok(e.isError);
  assert.doesNotMatch(JSON.stringify(e), /private detail/);
});
test("bad records, script links and remote images are dropped", async (t) => {
  const base = sampleProviders();
  const [good] = await base.filaments("PLA");
  const { call } = await setup(t, {
    providers: {
      filaments: async () => [
        good,
        {
          ...good,
          id: "x",
          offer: { ...good.offer, url: "javascript:alert(1)" },
        },
        {},
      ],
      images: async () => ({
        [good.id]: { src: "https://tracker.example/a.png", kind: "photo" },
      }),
    },
  });
  const r = await call("filament_discover", request);
  assert.equal(r.structuredContent.matches.length, 1);
  assert.match(r.structuredContent.notes.join(), /2 catalog records/);
  assert.deepEqual(r._meta.images, {});
});
test("stdio server is read-only unless simulation is enabled", async (t) => {
  await Promise.all(
    [
      ["0", "0", false],
      ["1", "0", true],
      ["1", "1", false],
    ].map(async ([sim, hosted, want]) => {
      const c = new Client({ name: "stdio", version: "1" });
      t.after(() => c.close());
      await c.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [resolve("dist/filament/cli.js")],
          env: { FILAMENT_DISCOVERY_SIMULATE: sim, PRINTER_MCP_HOSTED: hosted },
        }),
      );
      assert.deepEqual(
        await names(c),
        [
          "filament_discover",
          "discovery_refine",
          "discovery_preview",
          ...(want ? ["discovery_simulate"] : []),
        ].sort(),
      );
    }),
  );
});
test("sample-only inline confirmation is explicit, single-use and unavailable when hosted", async (t) => {
  const { preview, call, simulate } = await setup(t, {
    sampleConfirmation: true,
  });
  const first = await preview();
  assert.equal(first.structuredContent.inlineConfirmation, true);
  assert.ok((await simulate(first._meta.ticket)).isError);
  const next = await preview();
  const confirm = () =>
    call("discovery_simulate", {
      ticket: next._meta.ticket,
      confirmSample: true,
    });
  assert.ok(!(await confirm()).isError);
  assert.ok((await confirm()).isError);
  const read = (await preview()).structuredContent;
  assert.notDeepEqual(read.metadata, first.structuredContent.metadata);
  const hosted = await setup(t, { sampleConfirmation: true, hosted: true });
  assert.equal((await hosted.preview()).structuredContent.canSimulate, false);
});
