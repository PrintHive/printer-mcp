import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { JSDOM } from "jsdom";
import { registerMonitor } from "../dist/monitor.js";
import { Cameras } from "../dist/camera.js";
import { detail, control, inspectPrint } from "../dist/printers.js";

const printer = {
  name: "studio",
  id: "fixture",
  kind: "moonraker",
  host: "127.0.0.1",
};
const moon = (layer = 15, file = "private/path/bracket.gcode") =>
  detail("moonraker", {
    result: {
      status: {
        print_stats: {
          filename: file,
          state: "printing",
          print_duration: 1320,
          info: { current_layer: layer, total_layer: 32 },
        },
        virtual_sdcard: { progress: 0.5 },
        extruder: { temperature: 210, target: 210 },
        heater_bed: { temperature: 60, target: 60 },
      },
    },
  });
async function setup(t, options = {}, confirm) {
  const server = new McpServer({ name: "fixture", version: "1" });
  const store = { list: () => [printer], secret: () => "fixture-secret" };
  registerMonitor(server, store, {
    config: {},
    hosted: false,
    writes: false,
    inspect: async () => moon(),
    ...options,
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client(
    { name: "fixture", version: "1" },
    { capabilities: confirm ? { elicitation: { form: {} } } : {} },
  );
  if (confirm) client.setRequestHandler(ElicitRequestSchema, confirm);
  await server.connect(a);
  await client.connect(b);
  t.after(() => client.close());
  const call = async (name = "printer_monitor", args = {}) => {
    const result = await client.callTool({
      name,
      arguments: { name: "studio", ...args },
    });
    assert.doesNotMatch(
      JSON.stringify(result),
      /private\/path|fixture-secret|127\.0\.0\.1/,
    );
    return result;
  };
  return { client, call };
}
async function http(t, handler) {
  const s = createServer(handler).listen(0, "127.0.0.1");
  await once(s, "listening");
  t.after(() => {
    s.closeAllConnections();
    s.close();
  });
  return "http://127.0.0.1:" + s.address().port;
}
test("monitor pairs the App resource with a standalone fallback and reports actual layer advancement", async (t) => {
  let layer = 15;
  const { call, client } = await setup(t, {
    inspect: async () => moon(layer++),
  });
  const { tools } = await client.listTools();
  const uri = tools.find((x) => x.name === "printer_monitor")._meta.ui
    .resourceUri;
  assert.ok(!tools.some((x) => x.name === "monitor_control"));
  const {
    contents: [resource],
  } = await client.readResource({ uri });
  assert.equal(resource.mimeType, "text/html;profile=mcp-app");
  assert.match(resource.text, /data:font\/woff2;base64/);
  assert.doesNotMatch(resource.text, /<script src=|\/\* app \*\//);
  const first = await call();
  assert.match(first.content[0].text, /Layer 15 of 32/);
  assert.equal(
    first.structuredContent.eta - first.structuredContent.at,
    1320000,
  );
  assert.doesNotMatch(first.structuredContent.health, /advancing/);
  assert.match(
    (await call("monitor_refresh")).structuredContent.health,
    /Layers advancing/,
  );
  assert.ok((await call("printer_monitor", { name: "unknown" })).isError);
});
test("hosted mode takes a still and reports only approved anomaly labels", async (t) => {
  const jpg = Buffer.from([255, 216, 42, 255, 217]);
  const url = await http(t, (req, res) => {
    assert.equal(req.headers["x-api-key"], undefined);
    if (req.url === "/still") return res.end(jpg);
    assert.equal(req.url, "/watch");
    assert.equal(req.method, "POST");
    res.end(
      JSON.stringify({ finding: "filament_tangle", secret: "fixture-secret" }),
    );
  });
  const { call, client } = await setup(t, {
    hosted: true,
    writes: true,
    config: {
      studio: {
        stream: url + "/live",
        snapshot: url + "/still",
        watch: url + "/watch",
      },
    },
  });
  const result = await call();
  assert.equal(result.content[1].data, jpg.toString("base64"));
  assert.equal(result.structuredContent.camera, "still");
  assert.match(result.content[0].text, /filament tangle/);
  assert.ok(
    !(await client.listTools()).tools.some((t) =>
      ["monitor_frame", "monitor_control"].includes(t.name),
    ),
  );
});
test("local MJPEG uses one connection, parses split frames and falls back on failure", async (t) => {
  let open = 0,
    send;
  const url = await http(t, (req, res) => {
    if (req.url === "/bad") {
      res.writeHead(302, { location: "/live" });
      return res.end();
    }
    if (req.url === "/still")
      return res.end(Buffer.from([255, 216, 3, 255, 217]));
    open++;
    send = (n) => {
      res.write(Buffer.from([0, 255]));
      res.write(Buffer.from([216, n, 255, 217]));
    };
    send(1);
  });
  const c = new Cameras();
  t.after(() => c.close());
  const get = () => c.get(printer, "", { stream: url + "/live" }, false);
  assert.equal((await get()).mode, "live");
  send(2);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(
    (await get()).data,
    Buffer.from([255, 216, 2, 255, 217]).toString("base64"),
  );
  const still = await c.get(
    { ...printer, id: "other" },
    "",
    { stream: url + "/bad", snapshot: url + "/still" },
    false,
  );
  assert.equal(still.mode, "still");
  assert.equal(open, 1);
});
test("confirmation, current job and single-use ticket are all mandatory", async (t) => {
  let action = "decline",
    file = "one",
    confirmed = false;
  const sent = [];
  const { call } = await setup(
    t,
    {
      writes: true,
      inspect: async () => moon(15, file),
      command: async (p, s, a) => sent.push(a),
    },
    async () => ({ action, content: { confirm: confirmed } }),
  );
  const token = async () => (await call())._meta.ticket;
  const stop = (ticket) => call("monitor_control", { ticket, action: "stop" });
  assert.ok((await stop(await token())).isError);
  action = "accept";
  assert.ok((await stop(await token())).isError);
  confirmed = true;
  const stale = await token();
  file = "two";
  assert.ok((await stop(stale)).isError);
  const ok = await token();
  assert.ok(!(await stop(ok)).isError);
  assert.ok((await stop(ok)).isError);
  assert.deepEqual(sent, ["stop"]);
});
test("no form capability, no actionable controls even when enabled", async (t) => {
  const { call } = await setup(t, { writes: true });
  const r = await call();
  assert.equal(r.structuredContent.canStop, false);
  assert.equal(r._meta?.ticket, undefined);
});
test("Bambu and Prusa native telemetry, warning filtering and missing values", () => {
  const b = detail("bambu", {
    print: {
      gcode_state: "RUNNING",
      subtask_name: "test",
      mc_remaining_time: 22,
      layer_num: 15,
      total_layer_num: 32,
      print_error: 123,
      hms: [{}],
      fail_reason: "spaghetti fixture-secret",
    },
  });
  assert.equal(b.secondsLeft, 1320);
  assert.equal(b.layer, 15);
  assert.match(b.warnings.join(" "), /HMS.*spaghetti/);
  assert.doesNotMatch(b.warnings.join(" "), /fixture-secret/);
  const p = detail("prusalink", {
    printer: { state: "PAUSED" },
    job: { id: 82, time_remaining: 120 },
  });
  assert.equal(p.job, "Job #82");
  assert.equal(p.layer, undefined);
  assert.equal(p.secondsLeft, 120);
});
test("HTTP controls use paired routes and OctoPrint pause is never toggle", async (t) => {
  const calls = [];
  const url = await http(t, async (req, res) => {
    assert.equal(req.headers["x-api-key"], "fixture");
    if (req.method === "GET")
      return res.end(
        JSON.stringify(
          req.url === "/api/job"
            ? {
                state: "Printing",
                job: { file: { name: "one" } },
                progress: { printTimeLeft: 90 },
              }
            : { temperature: { tool0: { actual: 215 } } },
        ),
      );
    let body = "";
    for await (const part of req) body += part;
    calls.push([req.method, req.url, body && JSON.parse(body)]);
    res.writeHead(204);
    res.end();
  });
  const p = { ...printer, port: Number(new URL(url).port), kind: "octoprint" };
  const reading = await inspectPrint(p, "fixture");
  assert.equal(reading.nozzleC, 215);
  assert.equal(reading.secondsLeft, 90);
  for (const kind of ["moonraker", "octoprint", "prusalink"])
    for (const action of ["pause", "stop"])
      await control({ ...p, kind }, "fixture", action, { prusaId: 42 });
  assert.deepEqual(calls, [
    ["POST", "/printer/print/pause", ""],
    ["POST", "/printer/print/cancel", ""],
    ["POST", "/api/job", { command: "pause", action: "pause" }],
    ["POST", "/api/job", { command: "cancel" }],
    ["PUT", "/api/v1/job/42/pause", ""],
    ["DELETE", "/api/v1/job/42", ""],
  ]);
});
test("packaged App initializes over the MCP Apps bridge and refreshes through the host", async (t) => {
  const { client, call } = await setup(t);
  const result = await call();
  const {
    contents: [resource],
  } = await client.readResource({ uri: "ui://printhive/monitor.html" });
  const outbound = [];
  const dom = new JSDOM(resource.text, {
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const w = dom.window;
  t.after(() => w.close());
  Object.assign(w, {
    TextEncoder,
    TextDecoder,
    structuredClone,
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
  });
  const timers = new Map();
  w.setInterval = (callback, ms) => {
    timers.set(ms, callback);
    return ms;
  };
  w.clearInterval = (ms) => timers.delete(ms);
  const parent = { postMessage: (m) => outbound.push(m) };
  Object.defineProperty(w, "parent", { value: parent });
  const send = (msg) =>
    w.dispatchEvent(
      new w.MessageEvent("message", {
        source: parent,
        data: { jsonrpc: "2.0", ...msg },
      }),
    );
  const take = async (method) => {
    for (let i = 0; i < 50; i++) {
      const m = outbound.find((x) => x.method === method);
      if (m) return m;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail(
      "Missing " + method + " in " + JSON.stringify(outbound).slice(0, 300),
    );
  };
  w.eval(w.document.querySelector("script").textContent);
  const init = await take("ui/initialize");
  send({
    id: init.id,
    result: {
      protocolVersion: init.params.protocolVersion,
      hostInfo: { name: "test", version: "1" },
      hostCapabilities: { serverTools: {} },
      hostContext: {},
    },
  });
  await take("ui/notifications/initialized");
  send({ method: "ui/notifications/tool-result", params: result });
  await new Promise((r) => setTimeout(r, 20));
  const el = (id) => w.document.getElementById(id);
  assert.equal(el("percent").textContent, "50%");
  assert.equal(el("pause").hidden, true);
  assert.match(el("remaining").textContent, /22 min left/);
  el("refresh").click();
  const req = await take("tools/call");
  assert.equal(req.params.name, "monitor_refresh");
  send({
    id: req.id,
    result: {
      ...result,
      structuredContent: {
        ...result.structuredContent,
        progressPercent: 55,
        health: "Layers advancing",
        job: "<img src=x>",
      },
    },
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(el("percent").textContent, "55%");
  assert.equal(el("job").children.length, 0);
  outbound.length = 0;
  timers.get(15000)();
  const automatic = await take("tools/call");
  assert.equal(automatic.params.name, "monitor_refresh");
  send({
    id: automatic.id,
    result: {
      isError: true,
      content: [{ type: "text", text: "Disconnected" }],
    },
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.match(el("fresh").textContent, /^Stale · Last update /);
  assert.equal(el("state").textContent, "Connection lost");
  assert.equal(el("health").hidden, true);
  assert.equal(el("health").textContent, "");
  assert.equal(el("percent").textContent, "55%");
  assert.match(el("connection").textContent, /Last known/);
  assert.equal(el("refresh").disabled, false);

  const update = async (changes) => {
    send({
      method: "ui/notifications/tool-result",
      params: {
        ...result,
        structuredContent: {
          ...result.structuredContent,
          at: w.Date.now(),
          ...changes,
        },
      },
    });
    await new Promise((r) => setTimeout(r, 20));
  };
  await update({ connected: false, state: "offline" });
  assert.equal(el("fresh").textContent, "Offline");
  assert.equal(el("health").hidden, true);
  await update({ at: w.Date.now() - 30000 });
  assert.equal(el("state").textContent, "Status outdated");
  assert.equal(el("health").hidden, true);
  assert.doesNotMatch(el("connection").textContent, /Connected/);
  await update({});
  assert.equal(el("fresh").textContent, "Live · Now");
  assert.equal(el("state").textContent, "printing");
  assert.equal(el("health").hidden, false);
  assert.equal(el("connection").textContent, "Connected to your printer");
  assert.equal(el("message").textContent, "");
  assert.equal(el("refresh").disabled, false);
  await update({
    state: "finish",
    progressPercent: undefined,
    eta: undefined,
    layer: 62,
    layers: 62,
  });
  assert.equal(el("eta").textContent, "Print complete");
  assert.equal(el("remaining").textContent, "Layer 62 of 62");
  assert.equal(el("bar").hidden, true);
  outbound.length = 0;
  await update({ camera: "still", frameAt: w.Date.now(), startLive: true });
  const frameRequest = await take("tools/call");
  assert.equal(frameRequest.params.name, "monitor_frame");
  send({
    id: frameRequest.id,
    result: {
      content: [{ type: "image", mimeType: "image/jpeg", data: "/9j/2Q==" }],
      structuredContent: { mode: "live", at: w.Date.now() },
    },
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(el("photo").hidden, false);
  assert.match(el("mode").textContent, /live frames/);
  send({ id: 91, method: "ui/resource-teardown", params: {} });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(!timers.has(15000) && !timers.has(750));
});
test("failed status, camera and watch reads do not expose exception text", async (t) => {
  let offline = false;
  const { call } = await setup(t, {
    config: { studio: { stream: "bambu", watch: "http://127.0.0.1:9999" } },
    inspect: async () => {
      if (offline) throw Error("fixture-secret");
      return moon();
    },
  });
  const r = await call();
  assert.equal(r.structuredContent.camera, "unavailable");
  assert.equal(r.content.length, 1);
  assert.match(r.content[0].text, /Camera watch unavailable/);
  offline = true;
  assert.ok((await call()).isError);
});
test("invalid monitor configuration rejects non-LAN and authenticated endpoints", async (t) => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { configuration } = await import("../dist/camera.js");
  const dir = mkdtempSync(join(tmpdir(), "monitor-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const cfg of [
    { stream: "https://example.com/cam" },
    { snapshot: "http://u:p@127.0.0.1/" },
    { watch: "http://192.168.0.1/watch" },
  ]) {
    writeFileSync(join(dir, "monitor.json"), JSON.stringify({ studio: cfg }));
    assert.deepEqual(configuration(dir), {});
  }
});
test("an unrecognized transport automatically uses stills and withholds action tickets", async (t) => {
  const url = await http(t, (req, res) => {
    assert.equal(req.url, "/still");
    res.end(Buffer.from([255, 216, 42, 255, 217]));
  });
  const { call } = await setup(
    t,
    {
      hosted: undefined,
      writes: true,
      config: { studio: { stream: url + "/live", snapshot: url + "/still" } },
    },
    async () => assert.fail(),
  );
  const r = await call();
  assert.equal(r.structuredContent.camera, "still");
  assert.equal(r.structuredContent.canPause, false);
  assert.equal(r._meta?.ticket, undefined);
  assert.ok((await call("monitor_frame")).isError);
});
test("stale and regressed print tickets fail closed", async (t) => {
  let layer = 10;
  const { call } = await setup(
    t,
    {
      writes: true,
      inspect: async () => moon(layer),
      command: async () => assert.fail("unexpected command"),
    },
    async () => ({ action: "accept", content: { confirm: true } }),
  );
  const token = async () => (await call())._meta.ticket;
  const pause = (ticket) =>
    call("monitor_control", { action: "pause", ticket });
  const current = await token();
  layer = 2;
  assert.ok((await pause(current)).isError);
  const expired = await token();
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 46000);
  assert.ok((await pause(expired)).isError);
});

test("Bambu completion clears advancement, ETA and controls even if the final layer just changed", async (t) => {
  let finished = false;
  const { call } = await setup(
    t,
    {
      writes: true,
      inspect: async () =>
        detail("bambu", {
          print: {
            gcode_state: finished ? "FINISH" : "RUNNING",
            subtask_name: "fixture",
            layer_num: finished ? 62 : 61,
            total_layer_num: 62,
            mc_remaining_time: finished ? 0 : 1,
            nozzle_temper: 28.5,
            bed_temper: 25.46875,
            nozzle_target_temper: 0,
            bed_target_temper: 0,
            print_error: 0,
          },
        }),
    },
    async () => assert.fail(),
  );
  await call();
  finished = true;
  const result = await call("monitor_refresh");
  assert.doesNotMatch(
    result.content[0].text,
    /advancing|Estimated finish|on target/,
  );
  assert.match(result.content[0].text, /Layer 62 of 62/);
  assert.equal(result.structuredContent.canStop, false);
  assert.equal(result.structuredContent.canPause, false);
});

test("the initial tool releases the camera before a separate app client opens the stream", async (t) => {
  let open = 0;
  const url = await http(t, (_, res) => {
    if (open) {
      res.writeHead(409);
      res.end();
      return;
    }
    open++;
    res.once("close", () => open--);
    res.write(Buffer.from([255, 216, 1, 255, 217]));
  });
  const config = { studio: { stream: url } };
  const model = await setup(t, { config });
  const app = await setup(t, { config });
  const result = await model.call();
  assert.equal(result.structuredContent.camera, "still");
  assert.equal(result.structuredContent.startLive, true);
  assert.equal(result.content[1].type, "image");
  for (let i = 0; i < 25 && open; i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.equal(open, 0);
  const frame = await app.call("monitor_frame");
  assert.equal(frame.structuredContent.mode, "live");
  const next = await app.call("monitor_refresh");
  assert.equal(next.structuredContent.camera, "live");
  assert.equal(next.structuredContent.startLive, false);
  assert.equal(open, 1);
});

test("monitor refresh during dispatch cannot authorize another command", async (t) => {
  const started = Promise.withResolvers(),
    finish = Promise.withResolvers();
  const { call } = await setup(
    t,
    {
      writes: true,
      command: async () => {
        started.resolve();
        await finish.promise;
      },
    },
    async () => ({ action: "accept", content: { confirm: true } }),
  );
  const ticket = (await call())._meta.ticket;
  const control = call("monitor_control", { ticket, action: "pause" });
  await started.promise;
  try {
    const raced = await call("monitor_refresh");
    assert.equal(raced.structuredContent.canPause, false);
    assert.equal(raced._meta?.ticket, undefined);
  } finally {
    finish.resolve();
    await control;
  }
});

test("a clock rollback invalidates an outstanding control ticket", async (t) => {
  let commands = 0;
  const { call } = await setup(
    t,
    {
      writes: true,
      command: async () => {
        commands++;
      },
    },
    async () => ({ action: "accept", content: { confirm: true } }),
  );
  const ticket = (await call())._meta.ticket;
  const now = Date.now();
  t.mock.method(Date, "now", () => now - 10000);
  const reply = await call("monitor_control", { ticket, action: "stop" });
  assert.equal(commands, 0);
  assert.ok(reply.isError);
});

test("a refresh that started before dispatch cannot mint a ticket after dispatch", async (t) => {
  const start = Promise.withResolvers(),
    release = Promise.withResolvers();
  let reads = 0;
  const { call } = await setup(
    t,
    {
      writes: true,
      inspect: async () => {
        if (++reads === 2) {
          start.resolve();
          await release.promise;
        }
        return moon();
      },
      command: async () => {},
    },
    async () => ({ action: "accept", content: { confirm: true } }),
  );
  const ticket = (await call())._meta.ticket;
  const late = call("monitor_refresh");
  await start.promise;
  try {
    assert.ok(
      !(await call("monitor_control", { ticket, action: "pause" })).isError,
    );
  } finally {
    release.resolve();
  }
  assert.equal((await late)._meta?.ticket, undefined);
  assert.ok((await call())._meta.ticket);
});
