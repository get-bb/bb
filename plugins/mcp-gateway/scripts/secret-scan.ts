import { lstat, open, readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
export const MIN_SECRET_LENGTH = 8;
export const PROVIDER_CONFIG_PATHS = [
  ".claude",
  ".claude.json",
  ".codex",
  ".config/opencode",
  ".gemini",
  ".cursor",
  ".mcp.json",
] as const;

export interface Hit {
  file: string;
  offset: number;
  secret: number;
  form: string;
}

export interface ScanResult {
  hits: Hit[];
  files: number;
  bytes: number;
  unreadable: string[];
}

interface Needle {
  bytes: Buffer;
  secret: number;
  form: string;
}

function needlesFor(secrets: readonly string[]): Needle[] {
  const needles: Needle[] = [];
  secrets.forEach((secret, index) => {
    const forms = new Map<string, string>([
      ["raw", secret],
      ["base64", Buffer.from(secret).toString("base64").replace(/=+$/u, "")],
      ["base64url", Buffer.from(secret).toString("base64url")],
      ["url", encodeURIComponent(secret)],
      ["json", JSON.stringify(secret).slice(1, -1)],
    ]);
    const seen = new Set<string>();
    for (const [form, text] of forms) {
      if (seen.has(text)) continue;
      seen.add(text);
      needles.push({ bytes: Buffer.from(text), secret: index + 1, form });
    }
  });
  return needles;
}

async function scanFile(
  file: string,
  needles: readonly Needle[],
  chunkSize: number,
): Promise<{ hits: Hit[]; bytes: number }> {
  const overlap = Math.max(...needles.map((needle) => needle.bytes.length)) - 1;
  const handle = await open(file, "r");
  const hits: Hit[] = [];
  const found = new Set<string>();
  let bytes = 0;
  try {
    let carry = Buffer.alloc(0);
    let carryStart = 0;
    for (;;) {
      const chunk = Buffer.alloc(chunkSize);
      const { bytesRead } = await handle.read(chunk, 0, chunkSize, null);
      if (bytesRead === 0) break;
      bytes += bytesRead;
      const window = Buffer.concat([carry, chunk.subarray(0, bytesRead)]);
      for (const needle of needles) {
        let at = window.indexOf(needle.bytes);
        while (at !== -1) {
          const offset = carryStart + at;
          const key = needle.secret + ":" + needle.form + ":" + offset;
          if (!found.has(key)) {
            found.add(key);
            hits.push({
              file,
              offset,
              secret: needle.secret,
              form: needle.form,
            });
          }
          at = window.indexOf(needle.bytes, at + 1);
        }
      }
      const keep = Math.min(overlap, window.length);
      carryStart += window.length - keep;
      carry = window.subarray(window.length - keep);
    }
  } finally {
    await handle.close();
  }
  return { hits, bytes };
}

async function* filesUnder(
  path: string,
  unreadable: string[],
): AsyncGenerator<string> {
  let stat;
  try {
    stat = await lstat(path);
  } catch {
    return;
  }
  if (stat.isSymbolicLink()) return;
  if (stat.isFile()) {
    yield path;
    return;
  }
  if (!stat.isDirectory()) return;
  let entries: string[];
  try {
    entries = (await readdir(path)).sort();
  } catch {
    unreadable.push(path);
    return;
  }
  for (const entry of entries) yield* filesUnder(join(path, entry), unreadable);
}
export async function scanForSecrets(input: {
  secrets: readonly string[];
  paths: readonly string[];
  chunkSize?: number;
}): Promise<ScanResult> {
  const secrets = input.secrets.filter((secret) => secret.length > 0);
  if (secrets.length === 0) throw new Error("no secrets to look for");
  const short = secrets.findIndex(
    (secret) => secret.length < MIN_SECRET_LENGTH,
  );
  if (short !== -1) {
    throw new Error(
      `secret #${short + 1} is shorter than ${MIN_SECRET_LENGTH} characters; it would match by chance`,
    );
  }
  const needles = needlesFor(secrets);
  const chunkSize = Math.max(input.chunkSize ?? 1 << 20, 1);
  const result: ScanResult = { hits: [], files: 0, bytes: 0, unreadable: [] };
  const done = new Set<string>();
  for (const path of input.paths) {
    for await (const file of filesUnder(resolve(path), result.unreadable)) {
      if (done.has(file)) continue;
      done.add(file);
      try {
        const scanned = await scanFile(file, needles, chunkSize);
        result.files += 1;
        result.bytes += scanned.bytes;
        result.hits.push(...scanned.hits);
      } catch {
        result.unreadable.push(file);
      }
    }
  }
  return result;
}

const USAGE = `Usage: secret-scan --secrets-file <file> [--secret-env <NAME>]... [--data-dir <dir>] [--home <dir>] [<path>...]

Looks for known test secrets (raw, base64, base64url, URL- or JSON-escaped) in
bb's data directory (database, logs, thread transcripts), in agents' config
under a HOME (${PROVIDER_CONFIG_PATHS.join(", ")}) and in any other path.
Secrets are read from a file (one per line) or from environment variables,
never from the command line. Prints only file, offset and which secret: never
a secret. Exits 0 when nothing is found, 1 on a hit, 2 on a usage error.`;

export async function main(argv: readonly string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        "secrets-file": { type: "string", multiple: true },
        "secret-env": { type: "string", multiple: true },
        "data-dir": { type: "string", multiple: true },
        home: { type: "string", multiple: true },
        help: { type: "boolean" },
      },
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(USAGE);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help === true) {
    console.log(USAGE);
    return 0;
  }
  const secrets: string[] = [];
  for (const file of values["secrets-file"] ?? []) {
    const text = await readFile(file, "utf8");
    secrets.push(...text.split(/\r?\n/u).filter((line) => line.length > 0));
  }
  for (const name of values["secret-env"] ?? []) {
    const value = process.env[name];
    if (value === undefined || value === "") {
      console.error(`${name} is not set`);
      return 2;
    }
    secrets.push(value);
  }
  const homes = values.home ?? [];
  const paths = [
    ...(values["data-dir"] ?? []),
    ...homes.flatMap((home) =>
      PROVIDER_CONFIG_PATHS.map((entry) =>
        join(home === "~" ? homedir() : home, entry),
      ),
    ),
    ...positionals,
  ];
  if (paths.length === 0) {
    console.error("nothing to scan: pass --data-dir, --home or a path");
    console.error(USAGE);
    return 2;
  }
  let result: ScanResult;
  try {
    result = await scanForSecrets({ secrets, paths });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
  for (const hit of result.hits) {
    console.log(
      `HIT ${hit.file} offset ${hit.offset} (secret #${hit.secret}, ${hit.form})`,
    );
  }
  for (const path of result.unreadable) console.error(`could not read ${path}`);
  console.log(
    `${result.hits.length === 0 ? "clean" : `${result.hits.length} hit(s)`}: ${secrets.length} secret(s) in ${result.files} file(s), ${result.bytes} bytes`,
  );
  return result.hits.length === 0 ? 0 : 1;
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === new URL("file://" + resolve(process.argv[1])).href
) {
  process.exitCode = await main(process.argv.slice(2));
}
