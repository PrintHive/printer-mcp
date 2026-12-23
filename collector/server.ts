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

export function collector(db: DatabaseSync) {
  const app = Fastify({ logger: false, bodyLimit: 512 });
  db.exec(
    "CREATE TABLE IF NOT EXISTS totals(day TEXT, saved TEXT, connected TEXT, reports INTEGER, PRIMARY KEY(day,saved,connected))",
  );
  const record = db.prepare(
    "INSERT INTO totals VALUES(date('now'),?,?,1) ON CONFLICT(day,saved,connected) DO UPDATE SET reports=reports+1",
  );
  const router = t.router({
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
  await collector(new DatabaseSync("counts.sqlite")).listen({
    host: "127.0.0.1",
    port: 3000,
  });
}
