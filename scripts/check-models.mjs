import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const cli = resolve("node_modules/tla-ts/dist/cli.js");
const dir = mkdtempSync(join(tmpdir(), "printer-models-"));
const jar = process.env.TLA2TOOLS_JAR;
function check(model, java = false, fault) {
  const options = ["-workers", "1", "-cleanup"];
  const run = spawnSync(
    java ? "java" : process.execPath,
    java
      ? ["-cp", resolve(jar), "tlc2.TLC", ...options, model]
      : [cli, ...options, "-noGenerateSpecTE", model],
    {
      cwd: join(dir, "spec"),
      env: { ...process.env, TLA_TS_NO_MODULE_UNITS: "1" },
      encoding: "utf8",
      timeout: 120000,
    },
  );
  const log = run.stdout + run.stderr;
  if (run.error) throw run.error;
  if (fault) {
    assert.equal(
      log.match(/Invariant (\w+) is violated/)?.[1],
      fault,
      log.slice(-1500),
    );
    console.log("Caught planted fault:", fault);
    return;
  }
  const count = Number(
    log.match(/(\d+) distinct states found, 0 states left on queue/)?.[1],
  );
  assert.ok(
    run.status === 0 && log.includes("No error has been found") && count > 1,
    log.slice(-1800),
  );
  console.log(java ? "TLC" : "tla-ts", model, count, "states");
  return count;
}
try {
  if (jar)
    assert.equal(
      createHash("sha256").update(readFileSync(jar)).digest("hex"),
      "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88",
    );
  for (const folder of ["src", "spec"]) mkdirSync(join(dir, folder));
  for (const name of [
    "Fleet",
    "Delegation",
    "Monitor",
    "Assignment",
    "Discovery",
    "Catalog",
    "Slicing",
  ]) {
    for (const ext of ["cfg", "tla"]) {
      const path = "spec/" + name + "." + ext;
      writeFileSync(join(dir, path), readFileSync(path));
    }
    const states = check(name + ".tla");
    if (jar)
      assert.equal(check(name, true), states, name + " state counts differ");
  }
  const catalog = readFileSync("spec/Catalog.tla", "utf8");
  for (const [from, to, fault] of [
    ["ELSE active", "ELSE active+1", "Coalesced"],
    ["active-1", "active", "Released"],
    ["IF ok THEN results", "IF TRUE THEN results", "NoFalseMiss"],
  ]) {
    writeFileSync(join(dir, "spec/Catalog.tla"), catalog.replace(from, to));
    check("Catalog.tla", false, fault);
  }
  const discovery = readFileSync("spec/Discovery.tla", "utf8");
  for (const [guard, invariant] of [
    ["preview = i", "Permission"],
    ["used = 0", "SingleCommit"],
  ]) {
    const mutant = discovery
      .replaceAll("/\\ " + guard + "\n", "/\\ TRUE\n")
      .replace("/\\ " + guard + " /\\ used = 0", "/\\ TRUE /\\ used = 0");
    writeFileSync(join(dir, "spec/Discovery.tla"), mutant);
    check("Discovery.tla", false, invariant);
  }
  const model = "Policy.tla.ts";
  writeFileSync(join(dir, "spec", model), readFileSync("spec/" + model));
  const file = "src/print-policy.ts",
    policy = readFileSync(file, "utf8");
  writeFileSync(join(dir, file), policy);
  assert.equal(check(model), 128);
  for (const [from, to, fault] of [
    ["ageMs >= 0", "true", "Fresh"],
    ["ageMs <= 45000", "true", "Fresh"],
    ["!busy", "true", "Ticket"],
    ["&& unchanged", "&& true", "Ticket"],
    ["writes && local", "writes", "Ticket"],
    ["&& form", "&& true", "Ticket"],
    [
      "printer && filaments && processProfile",
      "printer && processProfile",
      "Profiles",
    ],
    ["sameDigest &&", "true &&", "Preflight"],
    ["!scripts", "true", "Preflight"],
    ["!defects", "true", "Preflight"],
    ["material && color", "material", "Tray"],
    ["&& occupied", "&& true", "Tray"],
  ]) {
    assert.equal(
      policy.split(from).length,
      2,
      from + " must match exactly once",
    );
    writeFileSync(join(dir, file), policy.replace(from, to));
    check(model, false, fault);
  }
  if (!jar)
    console.log(
      "Java TLC skipped. Set TLA2TOOLS_JAR to the pinned 1.7.4 jar for the independent cross-check.",
    );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
