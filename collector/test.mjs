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
