import Fastify from "fastify";
import { initTRPC } from "@trpc/server";
import { fastifyTRPCPlugin } from "@trpc/server/adapters/fastify";
import { z } from "zod";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const t = initTRPC.create();
const ranges = ["0", "1", "2", "3-5", "6+"] as const;
const range = z.enum(ranges);
const counts = z
  .strictObject({ saved: range, connected: range })
  .refine((x) => ranges.indexOf(x.connected) <= ranges.indexOf(x.saved));

const demand = z.strictObject({
  material: z.enum([
    "pla",
    "petg",
    "abs",
    "asa",
    "tpu",
    "pa",
    "other",
    "unspecified",
  ]),
  brand: z.enum([
    "bambu lab",
    "esun",
    "polymaker",
    "prusament",
    "overture",
    "sunlu",
    "other",
    "unspecified",
  ]),
  color: z.enum([
    "black",
    "white",
    "red",
    "blue",
    "green",
    "purple",
    "yellow",
    "orange",
    "gray",
    "pink",
    "other",
    "unspecified",
  ]),
  finish: z.enum([
    "matte",
    "silk",
    "glossy",
    "translucent",
    "gradient",
    "other",
    "unspecified",
  ]),
  hexRequested: z.boolean(),
  matches: range,
  partial: z.boolean(),
});

export function collector(db: DatabaseSync) {
  const app = Fastify({ logger: false, bodyLimit: 512 });
  db.exec(
    "CREATE TABLE IF NOT EXISTS totals(day TEXT, saved TEXT, connected TEXT, reports INTEGER, PRIMARY KEY(day,saved,connected))",
  );
  const record = db.prepare(
    "INSERT INTO totals VALUES(date('now'),?,?,1) ON CONFLICT(day,saved,connected) DO UPDATE SET reports=reports+1",
  );
  db.exec(`
    CREATE TABLE IF NOT EXISTS selections(day TEXT, rank TEXT, selections INTEGER, PRIMARY KEY(day,rank));
    CREATE TABLE IF NOT EXISTS discovery(day TEXT, material TEXT, brand TEXT, color TEXT, finish TEXT, hex_requested INTEGER, matches TEXT, partial INTEGER, searches INTEGER,
      PRIMARY KEY(day,material,brand,color,finish,hex_requested,matches,partial));
    CREATE VIEW IF NOT EXISTS discovery_coverage AS
      SELECT material,brand,color,finish,hex_requested,SUM(searches) AS requests,
        SUM(CASE WHEN partial=0 AND matches='0' THEN searches ELSE 0 END) AS misses,
        SUM(CASE WHEN partial=1 AND matches='0' THEN searches ELSE 0 END) AS inconclusive
      FROM discovery WHERE day>=date('now','-29 days')
      GROUP BY material,brand,color,finish,hex_requested;
  `);
  const purge = () =>
    db.exec(
      "DELETE FROM discovery WHERE day<date('now','-29 days'); DELETE FROM selections WHERE day<date('now','-29 days')",
    );
  purge();
  const timer = setInterval(purge, 86_400_000);
  timer.unref();
  app.addHook("onClose", async () => {
    clearInterval(timer);
  });
  const add = db.prepare(
    "INSERT INTO discovery VALUES(date('now'),?,?,?,?,?,?,?,1) ON CONFLICT DO UPDATE SET searches=searches+1",
  );
  const router = t.router({
    selection: t.procedure
      .input(z.strictObject({ rank: z.enum(["1", "2", "3-5", "6+"]) }))
      .mutation(({ input }) => {
        db.prepare(
          "INSERT INTO selections VALUES(date('now'),?,1) ON CONFLICT DO UPDATE SET selections=selections+1",
        ).run(input.rank);
        return true;
      }),
    discovery: t.procedure.input(demand).mutation(({ input }) => {
      add.run(
        input.material,
        input.brand,
        input.color,
        input.finish,
        Number(input.hexRequested),
        input.matches,
        Number(input.partial),
      );
      return true;
    }),
    count: t.procedure.input(counts).mutation(({ input }) => {
      record.run(input.saved, input.connected);
      return true;
    }),
  });
  app.register(fastifyTRPCPlugin, {
    prefix: "/trpc",
    trpcOptions: { router, allowBatching: false, isDev: false },
  });
  return app;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const db = new DatabaseSync("counts.sqlite");
  const app = collector(db);
  if (process.argv[2] === "coverage") {
    console.table(
      db
        .prepare(
          "SELECT * FROM discovery_coverage ORDER BY misses DESC, requests DESC",
        )
        .all(),
    );
    console.table(
      db
        .prepare(
          "SELECT rank, SUM(selections) AS selections FROM selections GROUP BY rank",
        )
        .all(),
    );
    await app.close();
    db.close();
  } else
    await app.listen({
      host: "127.0.0.1",
      port: 3000,
    });
}
