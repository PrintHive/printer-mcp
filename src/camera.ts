import { readFileSync } from "node:fs";
import { join } from "node:path";
import { connect } from "node:tls";
import { X509Certificate } from "node:crypto";
import { z } from "zod";
import { address, alias, type Printer } from "./store.js";

const local = z.url().refine((s) => {
  const u = new URL(s);
  return (
    ["http:", "https:"].includes(u.protocol) &&
    !u.username &&
    !u.password &&
    (u.hostname === "127.0.0.1" || address.safeParse(u.hostname).success)
  );
});
const options = z.strictObject({
  model: z.string().min(1).max(60).optional(),
  stream: z.union([z.literal("bambu"), local]).optional(),
  snapshot: local.optional(),
  watch: local.refine((s) => new URL(s).hostname === "127.0.0.1").optional(),
});
export type Options = z.infer<typeof options>;
export function configuration(dir: string) {
  try {
    return z
      .record(alias, options)
      .parse(JSON.parse(readFileSync(join(dir, "monitor.json"), "utf8")));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(
        "Invalid monitor.json. Camera and model overrides disabled.",
      );
    return {} as Record<string, Options>;
  }
}

const limit = 512 * 1024;
const start = Buffer.from([255, 216]),
  end = Buffer.from([255, 217]);
async function* frames(source: AsyncIterable<Uint8Array>) {
  let pending = Buffer.alloc(0);
  for await (const part of source) {
    pending = Buffer.concat([pending, part]);
    for (;;) {
      const a = pending.indexOf(start),
        b = a < 0 ? -1 : pending.indexOf(end, a + 2);
      if (b < 0) break;
      if (b - a + 2 > limit) throw Error();
      yield pending.subarray(a, b + 2);
      pending = pending.subarray(b + 2);
    }
    if (pending.length > limit) throw Error();
  }
}
async function* source(
  p: Printer,
  password: string,
  url: string,
  signal: AbortSignal,
) {
  if (url === "bambu") {
    if (p.kind !== "bambu") throw Error();
    const pin = new X509Certificate(p.cert!);
    const socket = connect(
      {
        host: p.host,
        port: 6000,
        ca: p.cert,
        allowPartialTrustChain: true,
        rejectUnauthorized: true,
        checkServerIdentity: (_, c) =>
          c.raw.equals(pin.raw) ? undefined : Error(),
      },
      () => {
        const auth = Buffer.alloc(80);
        auth.writeUInt32LE(64, 0);
        auth.writeUInt32LE(0x3000, 4);
        auth.write("bblp", 16);
        auth.write(password, 48, 32);
        socket.write(auth);
      },
    );
    const abort = () => socket.destroy();
    signal.addEventListener("abort", abort, { once: true });
    try {
      yield* frames(socket);
    } finally {
      signal.removeEventListener("abort", abort);
      socket.destroy();
    }
  } else {
    const res = await fetch(url, { signal, redirect: "error" });
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      throw Error();
    }
    yield* frames(res.body);
  }
}

export type Image = { mode: "live" | "still"; data: string; at: number };
export class Cameras {
  private sessions = new Map<
    string,
    {
      frame?: Image;
      stop: AbortController;
      touch: () => void;
      ready: Promise<void>;
    }
  >();
  async get(
    p: Printer,
    password: string,
    c: Options,
    stillOnly: boolean,
  ): Promise<Image | undefined> {
    if (c.stream && !stillOnly) {
      let s = this.sessions.get(p.id);
      if (!s) {
        const stop = new AbortController();
        let idle: NodeJS.Timeout | undefined;
        const touch = () => {
          clearTimeout(idle);
          idle = setTimeout(() => stop.abort(), 6000);
          idle.unref();
        };
        let resolve!: () => void;
        const promise = new Promise<void>((r) => {
          resolve = r;
        });
        const session = {
          stop,
          touch,
          ready: promise,
          frame: undefined as Image | undefined,
        };
        s = session;
        this.sessions.set(p.id, s);
        const url = c.stream;
        void (async () => {
          try {
            for await (const bytes of source(p, password, url, stop.signal)) {
              session.frame = {
                mode: "live",
                data: bytes.toString("base64"),
                at: Date.now(),
              };
              resolve();
            }
          } catch {
          } finally {
            clearTimeout(idle);
            this.sessions.delete(p.id);
            resolve();
          }
        })();
      }
      s.touch();
      if (!s.frame)
        await Promise.race([
          s.ready,
          new Promise<void>((r) => setTimeout(r, 3000).unref()),
        ]);
      if (s.frame && Date.now() - s.frame.at < 4000) return s.frame;
      s.stop.abort();
    }
    const url = c.snapshot ?? c.stream;
    if (url) {
      const timeout = AbortSignal.timeout(4000);
      for await (const bytes of source(p, password, url, timeout))
        return {
          mode: "still",
          data: bytes.toString("base64"),
          at: Date.now(),
        };
    }
  }
  close() {
    for (const s of this.sessions.values()) s.stop.abort();
  }
}

const finding = z.enum(["clear", "spaghetti", "filament_tangle", "anomaly"]);
export async function watch(url: string, image: Image) {
  const r = await fetch(url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(2000),
    headers: { "Content-Type": "image/jpeg" },
    body: Buffer.from(image.data, "base64"),
  });
  if (!r.ok || !r.body) {
    await r.body?.cancel();
    throw Error();
  }
  let text = "";
  for await (const part of r.body) {
    text += Buffer.from(part).toString();
    if (text.length > 1024) throw Error();
  }
  return finding.parse(JSON.parse(text).finding);
}
