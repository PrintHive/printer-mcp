import { homedir } from "node:os";
import { join } from "node:path";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  renameSync,
} from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { Entry } from "@napi-rs/keyring";
import { z } from "zod";

export const alias = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/);
export const address = z
  .ipv4()
  .refine((ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip));
export const kinds = ["bambu", "moonraker", "octoprint", "prusalink"] as const;
export const profile = z
  .strictObject({
    name: alias,
    host: address,
    port: z.int().min(1).max(65535),
    kind: z.enum(kinds),
    serial: z
      .string()
      .regex(/^[A-Z0-9]{6,32}$/)
      .optional(),
    cert: z.string().max(8192).optional(),
    id: z.uuid(),
  })
  .refine((p) => p.kind !== "bambu" || (p.serial && p.cert));
export type Printer = z.infer<typeof profile>;
export const home = join(homedir(), ".printer-mcp");
const digest = (p: Printer) =>
  createHash("sha256").update(JSON.stringify(p)).digest("hex");
export class Inventory {
  constructor(
    readonly dir = home,
    readonly entry: (
      id: string,
    ) => Pick<Entry, "setPassword" | "getPassword" | "deletePassword"> = (id) =>
      new Entry("com.hiv3d.printer-mcp", id),
  ) {}
  list() {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    return readdirSync(this.dir)
      .filter((f) => f.endsWith(".printer"))
      .map((f) => {
        const p = profile.parse(
          JSON.parse(readFileSync(join(this.dir, f), "utf8")),
        );
        if (f !== p.id + ".printer") throw Error();
        return p;
      });
  }
  save(data: Omit<Printer, "id">, secret: string) {
    const p = profile.parse({ ...data, id: randomUUID() });
    if (
      this.list().some(
        (other) =>
          other.name === p.name ||
          (other.host === p.host && other.port === p.port),
      )
    )
      throw Error("Duplicate");
    const item = this.entry(p.id);
    item.setPassword(JSON.stringify({ binding: digest(p), secret }));
    const path = join(this.dir, p.id + ".printer");
    try {
      writeFileSync(path + ".tmp", JSON.stringify(p), {
        flag: "wx",
        mode: 0o600,
      });
      renameSync(path + ".tmp", path);
    } catch (e) {
      item.deletePassword();
      throw e;
    }
    return p;
  }
  secret(p: Printer) {
    const record = JSON.parse(this.entry(p.id).getPassword() ?? "null");
    if (record?.binding !== digest(p) || typeof record.secret !== "string")
      throw Error("Pair again");
    return record.secret as string;
  }
  remove(p: Printer) {
    this.entry(p.id).deletePassword();
    unlinkSync(join(this.dir, p.id + ".printer"));
  }
}
export function manifest(printers: Printer[]) {
  return {
    version: 1,
    printers: printers.map(({ name, kind, host, port, serial }) => ({
      name,
      kind,
      host,
      port,
      serial,
    })),
  };
}
