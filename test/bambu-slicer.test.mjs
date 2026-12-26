import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdir,
  rename,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { sliceBambu } from "../dist/bambu-slicer.js";

// A single ZIP member named Metadata/plate_1.gcode.
const archive =
  "UEsDBBQAAAAAAKJzml0GfZd/BQAAAAUAAAAWAAAATWV0YWRhdGEvcGxhdGVfMS5nY29kZUcxIFgxUEsBAhQDFAAAAAAAonOaXQZ9l38FAAAABQAAABYAAAAAAAAAAAAAAIABAAAAAE1ldGFkYXRhL3BsYXRlXzEuZ2NvZGVQSwUGAAAAAAEAAQBEAAAAOQAAAAAA";
const input = Buffer.from("preflighted bytes");
const posix = { skip: process.platform === "win32" };

async function fixture(t, body) {
  const root = await mkdtemp(join(tmpdir(), "slice test "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const executable = join(root, "Studio ; fixture");
  const outputRoot = join(root, "slices");
  const trace = join(root, "trace");
  if (body)
    await writeFile(
      executable,
      `#!${process.execPath}
const fs=require("node:fs");
fs.writeFileSync(${JSON.stringify(trace)}, process.cwd());
${body}`,
      { mode: 0o700 },
    );
  return { executable, outputRoot, trace };
}

test("slice validates paths, one plate, cancellation and executable errors", async (t) => {
  const opts = await fixture(t);
  for (const plate of [0, 37, 1.5, "--help"])
    await assert.rejects(sliceBambu(input, { ...opts, plate }), /one plate/);
  await assert.rejects(
    sliceBambu(input, { ...opts, executable: "bambu-studio" }),
    /absolute/,
  );
  await assert.rejects(
    sliceBambu(input, { ...opts, signal: AbortSignal.abort() }),
    /cancelled/,
  );
  await assert.rejects(sliceBambu(input, opts), {
    message: "Unable to launch Bambu Studio. Check the local executable.",
  });
});

const success = `
const assert=require("node:assert/strict");
const path=require("node:path");
const arg=(name)=>process.argv[process.argv.indexOf(name)+1];
const dir=arg('--outputdir');
assert.equal(fs.realpathSync(arg('--datadir')),path.join(process.cwd(),'data'));
assert.equal(fs.realpathSync(dir),path.join(process.cwd(),'out'));
assert.equal(fs.realpathSync(process.env.HOME),process.cwd());
assert.equal(process.env.PATH,undefined);
assert.equal(fs.readFileSync(process.argv.at(-1),'utf8'),'preflighted bytes');
assert.equal(arg('--slice'),'1');
assert.ok(process.argv.includes('--skip-modified-gcodes'));
fs.writeFileSync(path.join(dir,arg('--export-3mf')),Buffer.from('${archive}','base64'));
fs.writeFileSync(path.join(dir,'result.json'),JSON.stringify({
 return_code:0,sliced_plates:[{id:1,total_predication:259.2,filaments:[{total_used_g:.5},{total_used_g:.254}],warning_message:'private project path'}]
}));
`;

test(
  "slices privately and returns only a fresh artifact and bounded summary",
  posix,
  async (t) => {
    const opts = await fixture(t, success);
    const result = await sliceBambu(input, opts);
    assert.match(result.artifact, /^plate-1-[a-f0-9-]+\.gcode\.3mf$/);
    assert.deepEqual(result, {
      artifact: result.artifact,
      bytes: Buffer.from(archive, "base64").length,
      plate: 1,
      estimatedSeconds: 259,
      filamentGrams: 0.75,
      hasWarnings: true,
    });
    assert.deepEqual(await readdir(opts.outputRoot), [result.artifact]);
    assert.deepEqual(
      await readFile(join(opts.outputRoot, result.artifact)),
      Buffer.from(archive, "base64"),
    );
    await assert.rejects(stat(await readFile(opts.trace, "utf8")), {
      code: "ENOENT",
    });
    assert.notEqual((await sliceBambu(input, opts)).artifact, result.artifact);
  },
);

test(
  "bad reports, invalid archives and nonzero exits never publish output",
  posix,
  async (t) => {
    for (const body of [
      success.replace("id:1", "id:2"),
      success.replace(archive, "YQ=="),
      "console.error('private project path');process.exit(3)",
    ]) {
      const opts = await fixture(t, body);
      await assert.rejects(
        sliceBambu(input, opts),
        /^(Error: (Could not prepare|Bambu Studio could not slice))/,
      );
      await assert.rejects(stat(opts.outputRoot), { code: "ENOENT" });
      await assert.rejects(stat(await readFile(opts.trace, "utf8")), {
        code: "ENOENT",
      });
    }
  },
);

test(
  "timeout terminates Studio and removes temporary files",
  posix,
  async (t) => {
    const opts = await fixture(t, "setInterval(()=>{},1000)");
    await assert.rejects(
      sliceBambu(input, { ...opts, timeoutMs: 1000 }),
      /timed out/,
    );
    await assert.rejects(stat(await readFile(opts.trace, "utf8")), {
      code: "ENOENT",
    });
    await assert.rejects(stat(opts.outputRoot), { code: "ENOENT" });
  },
);

test(
  "Studio gets the complete stock machine, including inherited G-code, in private storage",
  posix,
  async (t) => {
    const opts = await fixture(
      t,
      success +
        `
const machine=JSON.parse(fs.readFileSync(arg("--load-settings"),"utf8"));
assert.equal(machine.machine_start_gcode,"stock startup");
assert.equal(machine.machine_end_gcode,"stock shutdown");
assert.equal(machine.inherits,undefined);
assert.equal(machine.include,undefined);
assert.equal(machine.name,"Bambu Lab P1S 0.4 nozzle");
assert.equal(machine.printer_variant,"0.4");
`,
    );
    const bin = join(dirname(opts.trace), "bin");
    await mkdir(bin);
    const executable = join(bin, "Studio");
    await rename(opts.executable, executable);
    const dir = join(
      bin,
      "..",
      process.platform === "darwin"
        ? "Resources"
        : "share/BambuStudio/resources",
      "profiles/BBL/machine",
    );
    await mkdir(dir, { recursive: true });
    const machine = {
      name: "Bambu Lab P1S 0.4 nozzle",
      model: "Bambu Lab P1S",
      variant: "0.4",
    };
    const write = (name, data) =>
      writeFile(join(dir, name + ".json"), JSON.stringify({ name, ...data }));
    const slice = () => sliceBambu(input, { ...opts, executable, machine });
    const leaf = {
      inherits: "base",
      include: ["start"],
      printer_model: machine.model,
      printer_variant: machine.variant,
      nozzle_diameter: ["0.4"],
      instantiation: "true",
    };
    await write(machine.name, leaf);
    await write("base", {
      type: "machine",
      from: "system",
      printer_variant: "0.6",
      machine_end_gcode: "stock shutdown",
    });
    await assert.rejects(slice(), /exact machine preset/);
    await write("start", { machine_start_gcode: "stock startup" });
    for (const overrides of [
      { inherits: machine.name },
      { include: ["../start"] },
      { printer_model: "Bambu Lab A1" },
      { nozzle_diameter: ["0.6"] },
      { post_process: "script" },
    ]) {
      await write(machine.name, { ...leaf, ...overrides });
      await assert.rejects(slice(), /exact machine preset/);
    }
    await assert.rejects(stat(opts.trace), { code: "ENOENT" });
    await write(machine.name, leaf);
    await slice();
    await assert.rejects(stat(await readFile(opts.trace, "utf8")), {
      code: "ENOENT",
    });
  },
);
