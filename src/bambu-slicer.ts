import {
  installedMachine,
  ProfileError,
  type Machine,
} from "./studio-profile.js";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { openPromise } from "yauzl";
import { z } from "zod";

export interface BambuSliceOptions {
  /** Trusted local settings. Never accept an executable or directory from a tool call. */
  outputRoot: string;
  executable?: string;
  machine?: Machine;
  plate?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

class SliceError extends Error {}

const studio = {
  darwin: "/Applications/BambuStudio.app/Contents/MacOS/BambuStudio",
  win32: "C:\\Program Files\\Bambu Studio\\bambu-studio.exe",
  linux: "/usr/bin/bambu-studio",
};

const reportSchema = z.object({
  return_code: z.literal(0),
  sliced_plates: z
    .array(
      z.object({
        id: z.number().int(),
        // Studio spells this field "predication" in result.json.
        total_predication: z.number().nonnegative().optional(),
        filaments: z
          .array(z.object({ total_used_g: z.number().nonnegative() }))
          .optional(),
        warning_message: z.string().optional(),
      }),
    )
    .length(1),
});

async function runStudio(
  executable: string,
  cwd: string,
  plate: number,
  signal: AbortSignal,
  machine?: Machine,
) {
  // Do not inherit tokens, the user's Studio profile or MCP stdio.
  const env: NodeJS.ProcessEnv = {
    HOME: cwd,
    TMPDIR: cwd,
    TMP: cwd,
    TEMP: cwd,
    USERPROFILE: cwd,
    APPDATA: cwd,
    LOCALAPPDATA: cwd,
  };
  if (process.platform === "win32") env.SystemRoot = process.env.SystemRoot;
  const settings: string[] = [];
  if (machine) {
    const file = join(cwd, "machine.json");
    await writeFile(
      file,
      JSON.stringify(await installedMachine(executable, machine)),
      { flag: "wx", mode: 0o600 },
    );
    settings.push("--load-settings", "machine.json");
  }
  const args = [
    ...settings,
    "--datadir",
    join(cwd, "data"),
    "--outputdir",
    join(cwd, "out"),
    "--skip-modified-gcodes",
    "--mstpp",
    "120",
    "--mtcpp",
    "2000000",
    "--slice",
    String(plate),
    "--export-3mf",
    "result.gcode.3mf",
    join(cwd, "project.3mf"),
  ];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd,
      env,
      windowsHide: true,
      stdio: "ignore",
    });
    const stop = () => {
      child.kill("SIGKILL");
    };
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    child.once("error", () => {
      signal.removeEventListener("abort", stop);
      reject(
        new SliceError(
          "Unable to launch Bambu Studio. Check the local executable.",
        ),
      );
    });
    child.once("close", (code) => {
      signal.removeEventListener("abort", stop);
      if (signal.aborted)
        reject(new SliceError("Slicing cancelled or timed out."));
      else if (code !== 0)
        reject(
          new SliceError(
            "Bambu Studio could not slice this project. Check the plate and profiles locally.",
          ),
        );
      else resolve();
    });
  });
}

async function fileSize(path: string, max: number) {
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || info.size === 0 || info.size > max)
    throw new Error("Invalid slicer output.");
  return info.size;
}

/** Slice one locally approved, preflighted Bambu Studio project. Never sends a print. */
export async function sliceBambu(
  input: Uint8Array,
  options: BambuSliceOptions,
) {
  const {
    plate = 1,
    outputRoot,
    timeoutMs = 150_000,
    executable = studio[process.platform as keyof typeof studio],
  } = options;
  if (!executable || !isAbsolute(executable) || !isAbsolute(outputRoot))
    throw new Error(
      "Configure absolute local paths for Bambu Studio and slice output.",
    );
  if (!Number.isInteger(plate) || plate < 1 || plate > 36)
    throw new Error("Select one plate between 1 and 36.");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000)
    throw new Error("Invalid slicing timeout.");
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = options.signal
    ? AbortSignal.any([deadline, options.signal])
    : deadline;
  const check = () => {
    if (signal.aborted) throw new SliceError("Slicing cancelled or timed out.");
  };
  check();
  const dir = await mkdtemp(join(tmpdir(), "printer-mcp-")).catch(() => {
    throw new Error("Cannot prepare private slicing directory.");
  });
  const out = join(dir, "out");
  try {
    await mkdir(join(dir, "data"));
    await mkdir(out);
    await writeFile(join(dir, "project.3mf"), input, {
      flag: "wx",
      mode: 0o600,
    });
    check();
    await runStudio(executable, dir, plate, signal, options.machine);
    check();
    const report = join(out, "result.json");
    await fileSize(report, 4 * 1024 * 1024);
    const [summary] = reportSchema.parse(
      JSON.parse(await readFile(report, "utf8")),
    ).sliced_plates;
    if (summary.id !== plate) throw new Error("Unexpected plate.");
    const archive = join(out, "result.gcode.3mf");
    const bytes = await fileSize(archive, 512 * 1024 * 1024);
    const zip = await openPromise(archive, {
      lazyEntries: true,
      strictFileNames: true,
    });
    try {
      let matches = 0;
      for await (const entry of zip.eachEntry()) {
        if (
          entry.fileName === `Metadata/plate_${plate}.gcode` &&
          entry.uncompressedSize > 0
        )
          matches++;
      }
      if (matches !== 1) throw new Error("Missing sliced plate.");
    } finally {
      zip.close();
    }
    await mkdir(outputRoot, { recursive: true, mode: 0o700 });
    if (!(await lstat(outputRoot)).isDirectory())
      throw new Error("Invalid output directory.");
    await chmod(archive, 0o600);
    check();
    const artifact = `plate-${plate}-${randomUUID()}.gcode.3mf`;
    await copyFile(
      archive,
      join(outputRoot, artifact),
      constants.COPYFILE_EXCL,
    );
    const grams = summary.filaments?.reduce(
      (sum, f) => sum + f.total_used_g,
      0,
    );
    return {
      artifact,
      bytes,
      plate,
      estimatedSeconds:
        summary.total_predication === undefined
          ? undefined
          : Math.round(summary.total_predication),
      filamentGrams: grams === undefined ? undefined : Number(grams.toFixed(2)),
      hasWarnings: Boolean(summary.warning_message?.trim()),
    };
  } catch (error) {
    if (error instanceof SliceError || error instanceof ProfileError)
      throw error;
    throw new Error(
      "Could not prepare or verify the Bambu Studio slice. Check local storage and Studio version.",
    );
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
      throw new Error("Cannot clean up temporary Bambu Studio files.");
    });
  }
}
