import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { collector } from "./server.ts";
test("only valid aggregate counts reach storage", async () => {
  const db = new DatabaseSync(":memory:");
  const app = collector(db);
  const send = (payload) =>
    app.inject({ method: "POST", url: "/trpc/count", payload });
  const sample = { saved: "3-5", connected: "1" };
  for (const invalid of [
    { ...sample, host: "private" },
    { saved: "1", connected: "2" },
    { saved: 15, connected: "0" },
  ])
    assert.equal((await send(invalid)).statusCode, 400);
  for (let i = 0; i < 2; i++)
    assert.equal((await send(sample)).statusCode, 200);
  assert.equal(db.prepare("SELECT reports FROM totals").get().reports, 2);
  await app.close();
  db.close();
});
test("demand view separates partial searches, rejects raw labels and expires old counts", async () => {
  const db = new DatabaseSync(":memory:");
  const app = collector(db);
  const send = (payload) =>
    app.inject({ method: "POST", url: "/trpc/discovery", payload });
  const sample = {
    material: "pla",
    brand: "other",
    color: "purple",
    finish: "matte",
    hexRequested: true,
    matches: "0",
    partial: false,
  };
  for (const invalid of [
    { ...sample, url: "private" },
    { ...sample, brand: "private" },
    { ...sample, color: "#663399" },
  ])
    assert.equal((await send(invalid)).statusCode, 400);
  for (const partial of [true, false, false])
    assert.equal((await send({ ...sample, partial })).statusCode, 200);
  const view = db.prepare("SELECT * FROM discovery_coverage").get();
  assert.equal(view.requests, 3);
  assert.equal(view.misses, 2);
  assert.equal(view.inconclusive, 1);
  await app.close();
  db.exec("UPDATE discovery SET day='2000-01-01'");
  const restarted = collector(db);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM discovery").get().n, 0);
  await restarted.close();
  db.close();
});
test("selections store only rank buckets", async () => {
  const db = new DatabaseSync(":memory:");
  const app = collector(db);
  const send = (payload) =>
    app.inject({ method: "POST", url: "/trpc/selection", payload });
  for (const payload of [
    { rank: "1", id: "private" },
    { rank: "0" },
    { rank: 1 },
  ])
    assert.equal((await send(payload)).statusCode, 400);
  assert.equal((await send({ rank: "3-5" })).statusCode, 200);
  assert.equal(
    db.prepare("SELECT selections FROM selections").get().selections,
    1,
  );
  await app.close();
  db.close();
});
