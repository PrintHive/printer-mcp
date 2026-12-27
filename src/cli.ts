#!/usr/bin/env node
import { Entry } from "@napi-rs/keyring";
import { input, password, select, confirm } from "@inquirer/prompts";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Inventory, alias, address, kinds, manifest } from "./store.js";
import { inspectCertificate, query } from "./printers.js";
import {
  remoteProvider,
  saveSliceKey,
  forgetSliceKey,
} from "./slice-providers.js";
import { reportDemand, reportSelection } from "./demand.js";
import { catalog, registerDiscovery } from "./discovery.js";
import { createServer } from "./server.js";
import { configure } from "./metrics.js";

import { connectCloud, cloudEntry } from "./cloud.js";
const inventory = new Inventory();
async function discover() {
  const { discoverDevices } = await import("@printhive/lanscout");
  const { devices } = await discoverDevices({
    sources: ["ssdp"],
    timeoutMs: 5000,
  });
  return devices
    .filter(
      (d) => d.printer?.kind === "bambu" && address.safeParse(d.ip).success,
    )
    .map((d) => d.ip);
}
async function add() {
  const name = alias.parse(
    await input({
      message: "Alias (lowercase, e.g. studio-1)",
      validate: (s) =>
        alias.safeParse(s).success ||
        "Use 1–32 lowercase letters, digits, _ or -, starting with a letter.",
    }),
  );
  const kind = await select({
    message: "Protocol (Snapmaker U1 and Klipper use Moonraker)",
    choices: kinds.map((value) => ({ value })),
  });
  let suggested = "";
  if (
    kind === "bambu" &&
    (await confirm({
      message: "Look for Bambu printers via LAN announcements?",
    }))
  ) {
    const ips = await discover();
    if (ips.length)
      suggested = await select<string>({
        message: "Select printer IP",
        choices: [
          ...ips.map((value) => ({ value })),
          { name: "Enter manually", value: "" },
        ],
      });
    else
      console.log(
        "No announcements received. Use the IP shown on your printer.",
      );
  }
  const host =
    suggested ||
    address.parse(
      await input({
        message: "Private LAN IPv4",
        validate: (s) =>
          address.safeParse(s).success || "Enter a private IPv4 address.",
      }),
    );
  const port = Number(
    await input({
      message: "Port",
      default: String(
        { bambu: 8883, moonraker: 7125, prusalink: 80, octoprint: 80 }[kind],
      ),
      validate: (s) => /^\d+$/.test(s) && +s > 0 && +s <= 65535,
    }),
  );
  let cert, serial;
  if (kind === "bambu") {
    const peer = await inspectCertificate(host, port);
    serial = peer.subject.match(/(?:^|\n)CN=([A-Z0-9]{6,32})(?:\n|$)/)?.[1];
    if (!serial) throw Error();
    if (
      !(await confirm({
        message:
          "Verify serial " +
          serial +
          " on the printer. Trust certificate " +
          peer.fingerprint256 +
          "?",
        default: false,
      }))
    )
      return;
    cert = peer.toString();
  } else if (
    !(await confirm({
      message:
        "This printer uses unencrypted HTTP. Continue only on a trusted LAN?",
      default: false,
    }))
  )
    return;
  const secret = await password({
    message:
      kind === "bambu"
        ? "LAN access code"
        : "API key (empty for unauthenticated LAN)",
    validate: (s) => kind !== "bambu" || s.length > 0,
  });
  const p = inventory.save({ name, kind, host, port, serial, cert }, secret);
  try {
    console.log("Paired", name, await query(p, inventory.secret(p)));
  } catch {
    console.log(
      "Saved but status failed. Check connectivity and credentials. Remove and add again to change settings.",
    );
  }
  if (inventory.list().length >= 2)
    console.log(
      "For a shared PrintHive dashboard, run printer-mcp migrate to review setup.",
    );
}
function fail(message: string) {
  console.error(message);
  process.exitCode = 1;
}
async function main() {
  const [, , command = "serve", arg] = process.argv;
  const filamentEntry = () =>
    new Entry("com.hiv3d.printer-mcp.filaments", "read");
  if (command === "filament-connect") {
    const key = await password({
      message: "Print Hive read-scoped API key for api.printhiv3d.com",
      mask: "*",
    });
    if (!key.trim() || /\s/.test(key)) throw Error("Invalid key");
    filamentEntry().setPassword(key);
    return console.log("Saved the filament key in the OS keyring.");
  }
  if (command === "filament-forget") {
    filamentEntry().deletePassword();
    return console.log(
      "Removed the local filament key. Revoke it at its issuer.",
    );
  }
  if (command === "serve") {
    const server = createServer(inventory);
    if (arg === "--filaments" && process.env.PRINTER_MCP_HOSTED !== "1")
      registerDiscovery(
        server,
        catalog(() => filamentEntry().getPassword()),
        false,
        reportDemand,
        process.env.PRINTER_MCP_DISCOVERY_METRICS === "1" &&
          !process.env.DO_NOT_TRACK &&
          !process.env.PRINTER_MCP_NO_TELEMETRY
          ? reportSelection
          : undefined,
      );
    return server.connect(new StdioServerTransport());
  }
  if (command === "config")
    return console.log(
      JSON.stringify(
        {
          mcpServers: {
            printers: {
              command: process.execPath,
              args: [import.meta.filename, "serve"],
            },
          },
        },
        null,
        2,
      ),
    );
  const printers = inventory.list();
  switch (command) {
    case "slice-connect":
    case "slice-forget": {
      const provider = remoteProvider.safeParse(arg);
      if (!provider.success || process.argv.length !== 4)
        return fail(
          "Usage: printer-mcp " +
            command +
            " cloudslice|slicelab. Never pass a key on the command line.",
        );
      if (command === "slice-forget") {
        forgetSliceKey(provider.data);
        return console.log(
          "Local slicing key removed. Revoke the key separately at its issuer.",
        );
      }
      const key = await password({
        message:
          provider.data === "cloudslice"
            ? "Print Hive API key for api.printhiv3d.com (read + models:write)"
            : "Experimental SliceLab only, 127.0.0.1:13042. Enter the lab key, never a Print Hive API key",
        mask: "*",
      });
      saveSliceKey(provider.data, key);
      return console.log(
        "Saved " +
          provider.data +
          " key in the OS keyring. Check profiles to verify access.",
      );
    }
    case "connect": {
      if (cloudEntry().getPassword())
        return console.log(
          "Disconnect in PrintHive Settings → Connected agents and run printer-mcp forget-cloud before linking another farm.",
        );
      const email = await input({
        message: "PrintHive email for signup or login",
      });
      if (
        !(await confirm({
          message:
            "Send this email to PrintHive to request read-only printer access for up to 24 hours? This computer’s MCP clients can read cloud printer names and status after approval.",
          default: false,
        }))
      )
        return;
      try {
        const result = await connectCloud(email.trim(), (link, code) =>
          console.log(
            "Open in your own browser, sign up or sign in, select a farm and verify Observer access. Enter this pairing code only on PrintHive.",
            link,
            code,
          ),
        );
        console.log("Connected to PrintHive", result);
      } catch {
        console.error(
          "Connection unavailable, declined or expired. Requires PrintHive Observer support. Check Settings → Connected agents before retrying.",
        );
        process.exitCode = 1;
      }
      return;
    }
    case "forget-cloud": {
      cloudEntry().deletePassword();
      return console.log(
        "Removed local cloud credentials. Revoke the grant in PrintHive Settings → Connected agents.",
      );
    }
    case "add":
      return add();
    case "discover": {
      console.log("Bambu LAN addresses", await discover());
      return;
    }
    case "list":
      return console.table(
        printers.map(({ name, kind, host, port }) => ({
          name,
          kind,
          host,
          port,
        })),
      );
    case "remove": {
      const p = printers.find((p) => p.name === arg);
      if (!p) throw Error();
      inventory.remove(p);
      return console.log("Removed", p.name);
    }
    case "metrics": {
      if (arg === "off") {
        configure(undefined);
        return console.log("Metrics disabled");
      }
      if (arg === "on") {
        const origin = await input({
          message: "Trusted HTTPS collector origin, without trailing slash",
        });
        if (
          await confirm({
            message:
              "Send saved and responding count ranges after fleet checks, at most daily? Receiver can see your IP.",
            default: false,
          })
        )
          configure(origin);
        return;
      }
      throw Error();
    }
    case "migrate": {
      console.log(
        "1. Install Hive Link and sign in via https://www.printhiv3d.com/docs/getting-started\n2. In Hive Link Printers choose Import from Printer MCP and review your JSON file, or match manually by serial or IP. Enter credentials only in Hive Link.",
      );
      console.table(manifest(printers).printers);
      console.log(
        "3. Verify live status at https://app.printhiv3d.com before optionally removing local pairings.",
      );
      if (arg) {
        writeFileSync(
          resolve(arg),
          JSON.stringify(manifest(printers), null, 2),
          { mode: 0o600, flag: "wx" },
        );
        console.log(
          "Private checklist saved. Contains addresses and serials. Open in Hive Link to review matches.",
        );
      }
      return;
    }
    default:
      console.log(
        "printer-mcp [serve [--filaments] | filament-connect | filament-forget | config | connect | forget-cloud | slice-connect PROVIDER | slice-forget PROVIDER | discover | add | list | remove NAME | migrate [NEW_FILE] | metrics on|off | help]",
      );
      if (!["--help", "help", "-h"].includes(command)) process.exitCode = 1;
  }
}
main().catch(() => {
  console.error(
    "Could not complete command. Check settings, duplicate names or addresses, file permissions, printer and OS keyring. Run printer-mcp help.",
  );
  process.exitCode = 1;
});
