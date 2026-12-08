/**
 * The built starter (`pnpm build` makes `dist/`), copied where an agent's would be: a folder
 * outside the repository with nothing installed, under the platform's own test helpers.
 */
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir, type Running } from "../../../platform/test/platform.ts";

const dist = fileURLToPath(new URL("../dist", import.meta.url));
export const built = (...parts: string[]) => {
  const path = join(dist, ...parts);
  if (!existsSync(path))
    throw new Error(`${path} is missing: run pnpm build first.`);
  return path;
};

/** A folder of apps outside the repository, for `BB_BOX_APPS`. */
export const appsFolder = () => tempDir("starter-apps");

/** The starter copied into `apps` as `folder`. */
export const copyStarter = (apps: string, folder = "notes") => {
  const dir = join(apps, folder);
  cpSync(built("starter"), dir, { recursive: true });
  return dir;
};

/** `starter.tgz` unpacked into `apps` as `folder`, by the system's tar. */
export const unpackStarter = (apps: string, folder = "notes") => {
  const dir = join(apps, folder);
  execFileSync("mkdir", [dir]);
  execFileSync("tar", ["-xzf", built("starter.tgz"), "-C", dir]);
  return dir;
};

/**
 * What an agent does first, as the starter's AGENTS.md says: a new id and name in app.json, and a
 * new API name in api.json and in the page.
 */
export const rename = (dir: string, id: string, name: string) => {
  const edit = (file: string, change: (text: string) => string) =>
    writeFileSync(
      join(dir, file),
      change(readFileSync(join(dir, file), "utf8")),
    );
  edit("app.json", (text) => {
    const manifest = JSON.parse(text);
    return JSON.stringify({ ...manifest, id, name }, null, 2);
  });
  edit("api.json", (text) => {
    const catalog = JSON.parse(text);
    return JSON.stringify({ ...catalog, name: `app.local.${id}` }, null, 2);
  });
  edit("public/app.js", (text) =>
    text.replace(`bb.api("app.local.notes")`, `bb.api("app.local.${id}")`),
  );
};

/** Every file under `dir`, by its path there, with its bytes. */
export const filesOf = (dir: string) => {
  const files: Record<string, string> = {};
  const walk = (at: string) => {
    for (const name of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, name.name);
      if (name.isDirectory()) walk(path);
      else files[relative(dir, path)] = readFileSync(path).toString("base64");
    }
  };
  walk(dir);
  return files;
};

/** The pid of the app's backend: the `node server.js` under the platform whose folder is `dir`. */
export const backendPid = (platform: Running, dir: string) => {
  const parentOf = (pid: string) => {
    try {
      return readFileSync(`/proc/${pid}/stat`, "utf8")
        .split(") ")[1]!
        .split(" ")[1];
    } catch {
      return undefined;
    }
  };
  const under = (pid: string) => {
    for (let at = parentOf(pid); at !== undefined && at !== "1";) {
      if (at === String(platform.child.pid)) return true;
      at = parentOf(at);
    }
    return false;
  };
  const found = readdirSync("/proc").filter((pid) => {
    if (!/^\d+$/.test(pid) || !under(pid)) return false;
    try {
      const args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
      return (
        realpathSync(`/proc/${pid}/cwd`) === realpathSync(dir) &&
        args[0]!.endsWith("node") &&
        args[1] === "server.js"
      );
    } catch {
      return false;
    }
  });
  if (found.length !== 1)
    throw new Error(`The backend in ${dir} is not one process: ${found}`);
  return Number(found[0]);
};
