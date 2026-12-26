import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

function sandbox(t) {
  const home = mkdtempSync(join(tmpdir(), "printer-cli-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, ".printer-mcp");
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.DO_NOT_TRACK;
  delete env.PRINTER_MCP_NO_TELEMETRY;
  function run(...args) {
    const result = spawnSync(
      process.execPath,
      [resolve("dist/cli.js"), ...args],
      { env, cwd: home, encoding: "utf8" },
    );
    assert.ifError(result.error);
    return result;
  }
  return { dir, home, env, run };
}
test("slice connection commands reject other providers and never take inline keys", (t) => {
  const { run } = sandbox(t);
  for (const args of [
    ["slice-connect", "local"],
    ["slice-forget", "other"],
    ["slice-connect", "cloudslice", "example-key"],
    ["slice-connect", "slicelab", "example-key"],
  ]) {
    const r = run(...args);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /cloudslice\|slicelab/);
    assert.doesNotMatch(r.stderr + r.stdout, /example-key/);
  }
});
