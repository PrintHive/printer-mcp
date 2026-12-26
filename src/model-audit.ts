import { stockMachine } from "./studio-profile.js";
import { SaxesParser } from "saxes";
import { fromBufferPromise } from "yauzl";
import { crc32 } from "node:zlib";
import {
  analyzeMesh,
  MAX_TRIANGLES,
  type Point3,
  type Triangle,
} from "./mesh-analysis.js";

export class ModelError extends Error {}
function requireModel(
  ok: unknown,
  message = "Invalid or unsupported model geometry.",
): asserts ok {
  if (!ok) throw new ModelError(message);
}
const maxExpanded = 64 * 1024 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true });
function stl(data: Buffer) {
  const faces: Triangle[] = [];
  if (data.length >= 84 && data.length === 84 + 50 * data.readUInt32LE(80)) {
    requireModel(data.readUInt32LE(80) <= MAX_TRIANGLES, "Too many triangles.");
    const point = (i: number): Point3 => [
      data.readFloatLE(i),
      data.readFloatLE(i + 4),
      data.readFloatLE(i + 8),
    ];
    for (let i = 96; i < data.length; i += 50)
      faces.push([point(i), point(i + 12), point(i + 24)]);
  } else {
    const text = decoder.decode(data);
    let state = "solid",
      vertices: Point3[] = [];
    for (const [line] of text.matchAll(/[^\r\n]+/g)) {
      requireModel(line.length < 4096, "ASCII STL line too long.");
      const [tag, ...args] = line.trim().split(/\s+/);
      if (!tag) continue;
      if (tag === "endsolid" && state === "facet") {
        state = "done";
        continue;
      }
      requireModel(tag === state, "Malformed ASCII STL.");
      switch (tag) {
        case "solid":
          state = "facet";
          break;
        case "facet":
          requireModel(args[0] === "normal");
          state = "outer";
          break;
        case "outer":
          requireModel(args[0] === "loop");
          state = "vertex";
          break;
        case "vertex":
          requireModel(args.length === 3);
          vertices.push([+args[0], +args[1], +args[2]]);
          if (vertices.length === 3) state = "endloop";
          break;
        case "endloop":
          state = "endfacet";
          break;
        case "endfacet":
          requireModel(faces.length < MAX_TRIANGLES);
          faces.push([vertices[0], vertices[1], vertices[2]]);
          vertices = [];
          state = "facet";
          break;
        default:
          throw new ModelError("Malformed ASCII STL.");
      }
    }
    requireModel(state === "done");
  }
  return faces;
}

type Ref = { key: string; transform: number[] };
type Part = { vertices: Point3[]; faces: Triangle[]; children: Ref[] };
const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
function transform([x, y, z]: Point3, m: number[]): Point3 {
  const coord = (i: number) =>
    x * m[i] + y * m[i + 3] + z * m[i + 6] + m[i + 9];
  return [coord(0), coord(1), coord(2)];
}
const root = "3d/3dmodel.model";
function modelReader() {
  const parts = new Map<string, Part>(),
    build: Ref[] = [];
  let faceCount = 0,
    vertexCount = 0,
    links = 0;
  function read(path: string, xml: string) {
    let part: Part | undefined,
      scale = 1,
      depth = 0;
    const parser = new SaxesParser({ xmlns: true });
    parser.on("doctype", () => {
      throw new ModelError("DTD is not supported.");
    });
    parser.on("opentag", (tag) => {
      requireModel(++depth <= 80);
      const attr = (name: string) => tag.attributes[name]?.value;
      const id = (key: string) => {
        const value = attr(key);
        requireModel(value && /^\d+$/.test(value));
        return value;
      };
      if (depth === 1) requireModel(tag.local === "model");
      switch (tag.local) {
        case "model":
          scale =
            new Map([
              ["micron", 0.001],
              ["millimeter", 1],
              ["centimeter", 10],
              ["meter", 1000],
              ["inch", 25.4],
              ["foot", 304.8],
            ]).get(attr("unit") ?? "millimeter") ?? 0;
          requireModel(scale);
          break;
        case "object": {
          const key = path + "#" + id("id");
          requireModel(!part && !parts.has(key) && parts.size < 4096);
          part = { vertices: [], faces: [], children: [] };
          parts.set(key, part);
          break;
        }
        case "vertex": {
          requireModel(part && ++vertexCount <= MAX_TRIANGLES * 3);
          const value = (k: string) => {
            const v = attr(k);
            requireModel(v?.trim() && Number.isFinite(+v));
            return +v * scale;
          };
          part.vertices.push([value("x"), value("y"), value("z")]);
          break;
        }
        case "triangle": {
          requireModel(
            part && ++faceCount <= MAX_TRIANGLES,
            "Invalid or oversized triangle list.",
          );
          const point = (i: string) => {
            const p = part!.vertices[+id(i)];
            requireModel(p, "Triangle references a missing vertex.");
            return p;
          };
          part.faces.push([point("v1"), point("v2"), point("v3")]);
          break;
        }
        case "component":
        case "item": {
          requireModel(++links <= 8192);
          const target = Object.values(tag.attributes).find(
            (a) => a.local === "path",
          )?.value;
          const file = target ? target.replace(/^\//, "").toLowerCase() : path;
          const m =
            attr("transform")?.trim().split(/\s+/).map(Number) ??
            identity.slice();
          requireModel(m.length === 12 && m.every(Number.isFinite));
          for (let i = 9; i < 12; i++) m[i] *= scale;
          const ref = { key: file + "#" + id("objectid"), transform: m };
          if (tag.local === "component") {
            requireModel(part);
            part.children.push(ref);
          } else if (
            path === root &&
            attr("printable") !== "0" &&
            attr("printable") !== "false"
          )
            build.push(ref);
          break;
        }
      }
    });
    parser.on("closetag", (tag) => {
      depth--;
      if (tag.local === "object") part = undefined;
    });
    parser.write(xml).close();
  }
  function assemble() {
    const triangles: Triangle[] = [];
    let instances = 0;
    function add(ref: Ref, parents: number[][]) {
      const part = parts.get(ref.key);
      requireModel(
        part && parents.length < 24 && ++instances <= 8192,
        "Missing or excessively nested 3MF component.",
      );
      const matrices = [ref.transform, ...parents];
      const apply = (p: Point3) => matrices.reduce(transform, p);
      requireModel(
        triangles.length + part.faces.length <= MAX_TRIANGLES,
        "Too many instanced triangles.",
      );
      for (const [a, b, c] of part.faces)
        triangles.push([apply(a), apply(b), apply(c)]);
      for (const child of part.children) add(child, matrices);
    }
    for (const ref of build) add(ref, []);
    return { triangles, buildItems: build.length };
  }
  return { read, assemble };
}
// Only rectangular profiles have an unambiguous axis-aligned envelope.
function rectangle(raw: unknown) {
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  const points = raw.map((v) =>
    typeof v === "string" && /^-?\d+(?:\.\d+)?x-?\d+(?:\.\d+)?$/.test(v)
      ? v.split("x").map(Number)
      : [],
  );
  if (points.some((p) => p.length !== 2 || p.some((n) => Math.abs(n) > 10000)))
    return null;
  const xs = new Set(points.map((p) => p[0])),
    ys = new Set(points.map((p) => p[1]));
  if (
    xs.size !== 2 ||
    ys.size !== 2 ||
    new Set(points.map((p) => p.join(","))).size !== 4
  )
    return null;
  return {
    min: [Math.min(...xs), Math.min(...ys)],
    max: [Math.max(...xs), Math.max(...ys)],
  };
}
function settings(json: string) {
  const config = JSON.parse(json);
  const types = config.filament_type ?? [];
  requireModel(
    Array.isArray(types) && types.length <= 64,
    "Invalid filament list.",
  );
  const filaments = types.map((type: unknown, i: number) => {
    const color = config.filament_colour?.[i];
    return {
      id: i + 1,
      material:
        typeof type === "string" && /^[a-z0-9+ ._-]{1,40}$/i.test(type)
          ? type
          : "unknown",
      color:
        typeof color === "string" && /^#[a-f0-9]{6}([a-f0-9]{2})?$/i.test(color)
          ? color.slice(0, 7)
          : undefined,
    };
  });
  const printerModel =
    typeof config.printer_model === "string" &&
    /^[a-zA-Z0-9 ._+-]{1,64}$/.test(config.printer_model)
      ? config.printer_model.trim()
      : "";
  const postProcess =
    config.post_process != null &&
    config.post_process !== "" &&
    !(Array.isArray(config.post_process) && config.post_process.length === 0);
  const height = Number(config.printable_height);
  return {
    filaments,
    printerModel,
    stockMachine: stockMachine(config),
    postProcess,
    bed: rectangle(config.printable_area),
    excluded: rectangle(config.bed_exclude_area),
    heightMm: height > 0 && height < 10000 ? height : null,
  };
}
async function project(data: Buffer) {
  const zip = await fromBufferPromise(data, {
    lazyEntries: true,
    strictFileNames: true,
  });
  const names = new Set<string>();
  const reader = modelReader();
  let expanded = 0,
    profile: ReturnType<typeof settings> = settings("{}"),
    embeddedGcode = false;
  try {
    requireModel(zip.entryCount <= 512, "Too many 3MF entries.");
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName.toLowerCase();
      requireModel(
        !names.has(name) &&
          !entry.isEncrypted() &&
          !name.includes("\0") &&
          !name.includes(":") &&
          !name.split("/").includes(".") &&
          ((entry.externalFileAttributes >>> 16) & 0xf000) !== 0xa000,
        "Unsupported or duplicate archive entry.",
      );
      names.add(name);
      expanded += entry.uncompressedSize;
      requireModel(expanded <= maxExpanded, "Expanded 3MF exceeds 64 MiB.");
      if (name.endsWith(".gcode")) embeddedGcode = true;
      const stream = await zip.openReadStreamPromise(entry);
      const chunks: Buffer[] = [];
      let size = 0,
        crc = 0;
      for await (const chunk of stream) {
        size += chunk.length;
        requireModel(size <= entry.uncompressedSize);
        crc = crc32(chunk, crc);
        chunks.push(chunk);
      }
      requireModel(
        size === entry.uncompressedSize && crc === entry.crc32,
        "Corrupt 3MF entry.",
      );
      if (name.endsWith(".model"))
        reader.read(name, decoder.decode(Buffer.concat(chunks)));
      if (name === "metadata/project_settings.config") {
        requireModel(size <= 4 * 1024 * 1024, "Oversized project settings.");
        profile = settings(decoder.decode(Buffer.concat(chunks)));
      }
    }
  } finally {
    zip.close();
  }
  requireModel(names.has(root), "Expected 3D/3dmodel.model in the project.");
  return {
    ...reader.assemble(),
    ...profile,
    embeddedGcode,
    projectSettings: names.has("metadata/project_settings.config"),
  };
}
export async function auditModel(bytes: Buffer, format: "stl" | "3mf") {
  const { triangles, ...info } =
    format === "3mf"
      ? await project(bytes)
      : {
          triangles: stl(bytes),
          buildItems: 1,
          ...settings("{}"),
          embeddedGcode: false,
          projectSettings: false,
        };
  requireModel(triangles.length, "No printable triangles.");
  const mesh = analyzeMesh(triangles);
  const { min, max } = mesh.boundsMm;
  const { bed, excluded, heightMm } = info;
  if (
    bed &&
    [0, 1].some((i) => min[i] < bed.min[i] - 0.01 || max[i] > bed.max[i] + 0.01)
  )
    mesh.warnings.push(
      "Project bounds extend beyond the profile bed. Check each plate separately.",
    );
  if (heightMm && max[2] > heightMm + 0.01)
    mesh.warnings.push("Geometry exceeds the profile build height.");
  if (
    excluded &&
    [0, 1].every((i) => min[i] < excluded.max[i] && max[i] > excluded.min[i])
  )
    mesh.warnings.push(
      "Project bounding box overlaps a bed exclusion zone. Inspect cutter clearance in Studio.",
    );
  return { format, ...info, mesh };
}
