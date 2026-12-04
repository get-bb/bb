/**
 * Archives for the tests of installing apps: a tar writer that can write what an app's archive
 * must not hold (links, devices, `..`), packed with gzip; and app folders to pack, made from the
 * plain backends in fixtures/installs.
 */
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { fixture, tempDir } from "./platform.ts";

export interface TarEntry {
  readonly name: string;
  /** `0` a file (the default), `5` a folder, `1` a hard link, `2` a symbolic link, `3` a device... */
  readonly type?: string;
  readonly data?: string | Uint8Array;
  readonly mode?: number;
  readonly link?: string;
  /** Written in the header's `prefix` field rather than in its name. */
  readonly prefix?: string;
}

const field = (header: Buffer, at: number, length: number, value: string) =>
  header.write(value, at, length, "utf8");
const octal = (value: number, length: number) =>
  `${value.toString(8).padStart(length - 1, "0")}\0`;

const block = (entry: TarEntry, size: number) => {
  const header = Buffer.alloc(512);
  field(header, 0, 100, entry.name);
  field(header, 100, 8, octal(entry.mode ?? 0o644, 8));
  field(header, 108, 8, octal(0, 8));
  field(header, 116, 8, octal(0, 8));
  field(header, 124, 12, octal(size, 12));
  field(header, 136, 12, octal(0, 12));
  field(header, 148, 8, "        ");
  field(header, 156, 1, entry.type ?? "0");
  field(header, 157, 100, entry.link ?? "");
  field(header, 257, 6, "ustar\0");
  field(header, 263, 2, "00");
  field(header, 345, 155, entry.prefix ?? "");
  let sum = 0;
  for (const byte of header) sum += byte;
  field(header, 148, 8, `${sum.toString(8).padStart(6, "0")}\0 `);
  return header;
};

/**
 * An app's `.tgz` of about `megabytes` on the wire, made as it is sent: a small app with a file
 * of that many megabytes of zeros, each megabyte a gzip member of its own stored unpacked (gzip
 * members one after another unpack as one stream), so that nothing of it is held at once.
 */
export async function* largeAppArchive(id: string, megabytes: number) {
  const small = tar([
    {
      name: "app.json",
      data: JSON.stringify({ id, name: id, frontend: { dir: "public" } }),
    },
    { name: "public/index.html", data: "<h1>Large</h1>\n" },
  ]);
  const size = megabytes * 1024 * 1024;
  yield gzipSync(
    Buffer.concat([
      small.subarray(0, small.length - 1024),
      block({ name: "big.bin" }, size),
    ]),
  );
  const megabyte = gzipSync(Buffer.alloc(1024 * 1024), { level: 0 });
  for (let i = 0; i < megabytes; i++) yield megabyte;
  yield gzipSync(Buffer.alloc(1024));
}

/** A tar archive of these entries, not packed. */
export const tar = (entries: ReadonlyArray<TarEntry>) => {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    const data = Buffer.from(entry.data ?? "");
    parts.push(block(entry, data.length), data);
    const pad = (512 - (data.length % 512)) % 512;
    parts.push(Buffer.alloc(pad));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
};

/** A `.tgz` of these entries. */
export const tgz = (entries: ReadonlyArray<TarEntry>) => gzipSync(tar(entries));

/** A `.tgz` of a folder, inside `package/` as `npm pack` makes it unless `top` is given. */
export const packFolder = (dir: string, top = "package/") => {
  const entries: TarEntry[] = [];
  const walk = (at: string) => {
    for (const name of readdirSync(join(dir, at)).sort()) {
      const path = at === "" ? name : `${at}/${name}`;
      const stat = statSync(join(dir, path));
      if (stat.isDirectory()) {
        entries.push({ name: `${top}${path}/`, type: "5", mode: 0o755 });
        walk(path);
      } else {
        entries.push({
          name: `${top}${path}`,
          data: readFileSync(join(dir, path)),
          mode: stat.mode & 0o777,
        });
      }
    }
  };
  walk("");
  return tgz(entries);
};

/** What an app made by `appFolder` has. */
export interface AppSpec {
  readonly id: string;
  readonly name?: string;
  /** What its backend and its page say: a new value is new files. */
  readonly version?: string;
  /** Its backend: the plain one (fixtures/installs/backend.mjs), the silent one, or none. */
  readonly backend?: "plain" | "silent" | "none";
  /** Its page (public/index.html), unless false. */
  readonly frontend?: boolean;
  /** Its catalog: an API name, with public operations and topics. */
  readonly api?: {
    readonly name: string;
    readonly operations?: ReadonlyArray<string>;
    readonly topics?: ReadonlyArray<string>;
  };
  readonly uses?: ReadonlyArray<string>;
}

/** An app's folder, made in a temporary folder. */
export const appFolder = (spec: AppSpec) => {
  const dir = join(tempDir(`app-${spec.id}`), spec.id);
  mkdirSync(dir, { recursive: true });
  const version = spec.version ?? "1";
  const name = spec.name ?? spec.id;
  const backend = spec.backend ?? (spec.api === undefined ? "none" : "plain");
  writeFileSync(join(dir, "version.txt"), `${version}\n`);
  if (backend !== "none") {
    copyFileSync(
      fixture("installs", backend === "plain" ? "backend.mjs" : "silent.mjs"),
      join(dir, "main.mjs"),
    );
  }
  if (spec.frontend !== false) {
    mkdirSync(join(dir, "public"));
    writeFileSync(
      join(dir, "public", "index.html"),
      `<!doctype html><html><body><h1>${name} ${version}</h1></body></html>\n`,
    );
  }
  if (spec.api !== undefined) {
    const shape = (props: string[]) => ({
      type: "object",
      properties: Object.fromEntries(props.map((p) => [p, { type: "string" }])),
    });
    writeFileSync(
      join(dir, "api.json"),
      JSON.stringify({
        name: spec.api.name,
        permissions: { read: { title: "Read", grantedTo: "member" } },
        operations: Object.fromEntries(
          (spec.api.operations ?? ["hello"]).map((op) => [
            op,
            {
              kind: "query",
              visibility: "public",
              permission: "read",
              input: shape([]),
              output: shape(["version"]),
              errors: [],
            },
          ]),
        ),
        topics: Object.fromEntries(
          (spec.api.topics ?? []).map((topic) => [
            topic,
            {
              visibility: "public",
              permission: "read",
              keyed: false,
              event: {
                oneOf: [
                  {
                    type: "object",
                    properties: { type: { const: "tick" } },
                    required: ["type"],
                  },
                ],
              },
            },
          ]),
        ),
      }),
    );
  }
  writeFileSync(
    join(dir, "app.json"),
    JSON.stringify({
      id: spec.id,
      name,
      ...(backend === "none" ? {} : { backend: { start: "node main.mjs" } }),
      ...(spec.frontend === false ? {} : { frontend: { dir: "public" } }),
      ...(spec.api === undefined ? {} : { api: "api.json" }),
      ...(spec.uses === undefined ? {} : { uses: spec.uses }),
    }),
  );
  return dir;
};

/** An app's `.tgz`, as `npm pack` would make it. */
export const appArchive = (spec: AppSpec) => packFolder(appFolder(spec));
