/**
 * The installed apps: every folder under the apps directory with an `app.json`, checked against
 * docs/protocol/1-manifest.md at start. A folder that does not follow the page is refused with a
 * sentence naming the file and the problem, and the others load.
 */
import { Context, Effect, Layer } from "effect";
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { appIdProblem, envProblem } from "./environment.ts";
import { checkSchema, type JsonSchema, refCycle } from "./schema.ts";
import { Settings } from "./settings.ts";

export interface Operation {
  readonly kind: "query" | "mutation";
  readonly visibility: "public" | "private";
  readonly permission: string;
  readonly input: JsonSchema;
  readonly output: JsonSchema;
  readonly errors: ReadonlyArray<string>;
  /** A larger (or smaller) input than the platform's 256 KB, up to `maxInputCap`. */
  readonly maxInputBytes?: number;
}

export interface Topic {
  readonly visibility: "public" | "private";
  readonly permission: string;
  readonly keyed: boolean;
  /**
   * Which keys a member may subscribe to (docs/protocol/3-live.md, "Who may subscribe"): any
   * (absent), only their own member id, or whichever the backend says when asked.
   */
  readonly keys?: "any" | "own" | "ask";
  readonly event: JsonSchema;
}

export interface RawRoute {
  readonly prefix: string;
  readonly visibility: "public" | "private";
  readonly permission: string;
}

export interface Catalog {
  readonly name: string;
  readonly permissions: Record<
    string,
    {
      readonly title: string;
      readonly grantedTo: "member" | "owner";
      /** Held by a backend calling with no member too (docs/protocol/2-calls.md). */
      readonly apps?: boolean;
    }
  >;
  readonly operations: Record<string, Operation>;
  readonly topics: Record<string, Topic>;
  readonly raw: ReadonlyArray<RawRoute>;
  readonly $defs: Record<string, unknown>;
  /** The catalog file as written, served at /api/w/<ws>/catalog/<name>. */
  readonly json: unknown;
}

export interface App {
  readonly id: string;
  readonly name: string;
  readonly dir: string;
  /** `dir` with links resolved: no file outside it is ever read or served. */
  readonly realDir: string;
  readonly backend: Backend | undefined;
  /** The absolute folder of the frontend's files. */
  readonly frontend: string | undefined;
  /** The absolute path of the app's icon, an SVG file in its folder, drawn in the shell's rail. */
  readonly icon: string | undefined;
  readonly api: Catalog | undefined;
  readonly uses: ReadonlyArray<string>;
}

/** One open route (docs/protocol/1-manifest.md, `backend.open`). */
export interface OpenRoute {
  readonly prefix: string;
  /** The largest request body it takes, in bytes: 1 MB unless the manifest says more. */
  readonly maxBodyBytes: number;
  /** Whether a page of any origin may read its answers (CORS, page 3): only if it says so. */
  readonly crossOrigin: boolean;
}

/** An open route's request body may be this large unless its manifest entry says more... */
export const defaultOpenBodyBytes = 1024 * 1024;
/** ...and never more than this (64 MB). */
export const maxOpenBodyBytes = 64 * 1024 * 1024;

/** How the app's backend is run (docs/protocol/1-manifest.md, `backend`). */
export interface Backend {
  readonly start: string;
  /** The variables of the platform's environment it is given, beside the usual few. */
  readonly env: ReadonlyArray<string>;
  /** Its open routes, served to callers that are not a member. */
  readonly open: ReadonlyArray<OpenRoute>;
  /** How long it is given between SIGTERM and SIGKILL when it is stopped. */
  readonly stopSeconds: number;
}

export interface AppsShape {
  readonly all: ReadonlyArray<App>;
  readonly byId: (id: string) => App | undefined;
  /** The app serving this API. */
  readonly serving: (apiName: string) => App | undefined;
}

export class Apps extends Context.Service<Apps, AppsShape>()("bb-box/Apps") {
  static readonly layer = Layer.effect(
    Apps,
    Effect.gen(function* () {
      const settings = yield* Settings;
      const { apps, refused } = loadApps(settings.appsDir);
      for (const sentence of refused)
        yield* Effect.logWarning(`refused ${sentence}`);
      return Apps.of({
        all: apps,
        byId: (id) => apps.find((app) => app.id === id),
        serving: (name) => apps.find((app) => app.api?.name === name),
      });
    }),
  );
}

class Bad extends Error {}

/** The largest input an operation may declare (`maxInputBytes`). */
export const maxInputCap = 2 * 1024 * 1024;

/** A backend's time between SIGTERM and SIGKILL, unless its manifest asks for more, up to the cap. */
export const defaultStopSeconds = 3;
export const maxStopSeconds = 60;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const appId = /^[a-z0-9-]+$/;
export const apiName = /^[a-z0-9]+(\.[a-z0-9]+){2,}$/;
/** An operation's or topic's name: parts of letters and digits, each starting with a letter. */
const operationName = /^[A-Za-z][A-Za-z0-9]*(\.[A-Za-z][A-Za-z0-9]*)*$/;
const topicName = operationName;

/** Every app under `appsDir`, and a sentence for each folder that was refused. */
export const loadApps = (appsDir: string) => {
  const apps: App[] = [];
  const refused: string[] = [];
  const shown = (file: string) => relative(resolve(appsDir, ".."), file);
  const entries = existsSync(appsDir) ? readdirSync(appsDir).sort() : [];
  for (const name of entries) {
    const dir = join(appsDir, name);
    let file = join(dir, "app.json");
    try {
      // A broken link or an unreadable folder refuses this app only.
      let realDir: string;
      try {
        if (!statSync(dir).isDirectory()) continue;
        realDir = realpathSync(dir);
      } catch {
        throw new Bad(
          `${shown(dir)}: the folder cannot be read (a broken link?).`,
        );
      }
      if (!existsSync(file)) continue;
      const manifest = readJson(realDir, file, shown);
      const app = checkManifest(
        manifest,
        dir,
        realDir,
        (problem) => new Bad(`${shown(file)}: ${problem}`),
      );
      let api: Catalog | undefined;
      if (typeof manifest["api"] === "string") {
        file = resolve(dir, manifest["api"]);
        if (!isInside(dir, file))
          throw new Bad(
            `${shown(join(dir, "app.json"))}: api must be a file inside the app's folder.`,
          );
        api = checkCatalog(
          readJson(realDir, file, shown),
          (problem) => new Bad(`${shown(file)}: ${problem}`),
        );
      }
      const clash =
        apps.find((other) => other.id === app.id) ??
        (api === undefined
          ? undefined
          : apps.find((other) => other.api?.name === api.name));
      if (clash !== undefined) {
        throw new Bad(
          clash.id === app.id
            ? `${shown(file)}: the id "${app.id}" is already taken by ${shown(clash.dir)}.`
            : `${shown(file)}: ${clash.id} already serves the API "${api!.name}".`,
        );
      }
      apps.push({ ...app, api });
    } catch (error) {
      if (!(error instanceof Bad)) throw error;
      refused.push(error.message);
    }
  }
  return { apps, refused };
};

/** A path prefix of a raw or open route: `/<part>...`, no `.` or `..`, no trailing `/`. */
const isPrefix = (value: unknown): value is string =>
  typeof value === "string" &&
  /^(\/[A-Za-z0-9._~-]+)+$/.test(value) &&
  !value.split("/").some((part) => part === "." || part === "..");

const openRouteKeys = new Set(["prefix", "maxBodyBytes", "crossOrigin"]);

/** One entry of `backend.open`: a prefix, or a prefix with what more it allows. */
const openRouteOf = (entry: unknown): OpenRoute | undefined => {
  if (isPrefix(entry)) {
    return {
      prefix: entry,
      maxBodyBytes: defaultOpenBodyBytes,
      crossOrigin: false,
    };
  }
  if (!isObject(entry) || !isPrefix(entry["prefix"])) return undefined;
  if (Object.keys(entry).some((key) => !openRouteKeys.has(key)))
    return undefined;
  // Given only by being there: `null` is a wrong value like any other.
  const bytes =
    "maxBodyBytes" in entry ? entry["maxBodyBytes"] : defaultOpenBodyBytes;
  const crossOrigin = "crossOrigin" in entry ? entry["crossOrigin"] : false;
  if (
    typeof bytes !== "number" ||
    !Number.isInteger(bytes) ||
    bytes < 1 ||
    bytes > maxOpenBodyBytes ||
    typeof crossOrigin !== "boolean"
  )
    return undefined;
  return { prefix: entry["prefix"], maxBodyBytes: bytes, crossOrigin };
};

const isInside = (dir: string, file: string) => {
  const rel = relative(dir, file);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};

const readJson = (
  realDir: string,
  file: string,
  shown: (file: string) => string,
): Record<string, unknown> => {
  let text: string;
  let real: string;
  try {
    real = realpathSync(file);
  } catch {
    throw new Bad(`${shown(file)}: the file cannot be read.`);
  }
  // Links are followed only within the app's own folder.
  if (!isInside(realDir, real))
    throw new Bad(`${shown(file)}: it leads outside the app's folder.`);
  try {
    text = readFileSync(real, "utf8");
  } catch {
    throw new Bad(`${shown(file)}: the file cannot be read.`);
  }
  try {
    const value = JSON.parse(text);
    if (!isObject(value))
      throw new Bad(`${shown(file)}: it must hold a JSON object.`);
    return value;
  } catch (error) {
    if (error instanceof Bad) throw error;
    throw new Bad(
      `${shown(file)}: it is not valid JSON (${(error as Error).message}).`,
    );
  }
};

const checkManifest = (
  m: Record<string, unknown>,
  dir: string,
  realDir: string,
  bad: (p: string) => Bad,
) => {
  if (typeof m["id"] !== "string" || !appId.test(m["id"])) {
    throw bad(`"id" must be lowercase letters, digits and "-".`);
  }
  const idRefused = appIdProblem(m["id"]);
  if (idRefused !== undefined) throw bad(idRefused);
  if (typeof m["name"] !== "string" || m["name"].trim() === "")
    throw bad(`"name" must be a name to show.`);
  let backend: Backend | undefined;
  if (m["backend"] !== undefined) {
    const b = m["backend"];
    if (!isObject(b) || typeof b["start"] !== "string" || b["start"] === "") {
      throw bad(`"backend" must be { "start": "<a command>" }.`);
    }
    const env = b["env"] ?? [];
    const envRefused = envProblem(env);
    if (envRefused !== undefined) throw bad(envRefused);
    const given = b["open"] ?? [];
    const open = Array.isArray(given) ? given.map(openRouteOf) : [];
    if (
      !Array.isArray(given) ||
      open.some((route) => route === undefined) ||
      new Set(open.map((route) => route!.prefix)).size !== open.length
    ) {
      throw bad(
        `"backend.open" must be a list of different path prefixes like "/computers", each a string or { "prefix": "/uploads", "maxBodyBytes": <bytes, at most ${maxOpenBodyBytes}>, "crossOrigin": true } (both optional).`,
      );
    }
    const stopSeconds = b["stopSeconds"] ?? defaultStopSeconds;
    if (
      typeof stopSeconds !== "number" ||
      !Number.isInteger(stopSeconds) ||
      stopSeconds < 1 ||
      stopSeconds > maxStopSeconds
    ) {
      throw bad(
        `"backend.stopSeconds" must be a whole number of seconds from 1 to ${maxStopSeconds}.`,
      );
    }
    backend = {
      start: b["start"],
      env: env as string[],
      open: open as OpenRoute[],
      stopSeconds,
    };
  }
  let frontend: string | undefined;
  if (m["frontend"] !== undefined) {
    if (!isObject(m["frontend"]) || typeof m["frontend"]["dir"] !== "string") {
      throw bad(`"frontend" must be { "dir": "<a folder>" }.`);
    }
    frontend = resolve(dir, m["frontend"]["dir"]);
    if (!isInside(dir, frontend))
      throw bad(`"frontend.dir" must be a folder inside the app's folder.`);
    const index = join(frontend, "index.html");
    if (!existsSync(index) || !isInside(realDir, realpathSync(index))) {
      throw bad(
        `"frontend.dir" (${m["frontend"]["dir"]}) has no index.html. Build the frontend first.`,
      );
    }
  }
  if (backend === undefined && frontend === undefined)
    throw bad("an app needs a backend, a frontend, or both.");
  /** The absolute path of an SVG file inside the app's folder, links resolved, or undefined. */
  const svgFile = (path: unknown) => {
    const file = typeof path === "string" ? resolve(dir, path) : undefined;
    if (file === undefined || !file.toLowerCase().endsWith(".svg"))
      return undefined;
    try {
      const real = realpathSync(file);
      return isInside(realDir, real) && statSync(real).isFile()
        ? file
        : undefined;
    } catch {
      return undefined;
    }
  };
  let icon: string | undefined;
  if (m["icon"] !== undefined) {
    icon = svgFile(m["icon"]);
    if (icon === undefined) {
      throw bad(
        `"icon" must be the path of an SVG file inside the app's folder.`,
      );
    }
  }
  if (
    m["api"] !== undefined &&
    (typeof m["api"] !== "string" || backend === undefined)
  ) {
    throw bad(`"api" must be the path of a catalog, and needs a backend.`);
  }
  const uses = m["uses"] ?? [];
  if (
    !Array.isArray(uses) ||
    !uses.every((u) => typeof u === "string" && apiName.test(u))
  ) {
    throw bad(`"uses" must be a list of API names like "app.bb.hello".`);
  }
  return {
    id: m["id"],
    name: m["name"],
    dir,
    realDir,
    backend,
    frontend,
    icon,
    uses: uses as string[],
  };
};

const checkCatalog = (
  c: Record<string, unknown>,
  bad: (p: string) => Bad,
): Catalog => {
  if (typeof c["name"] !== "string" || !apiName.test(c["name"])) {
    throw bad(
      `"name" must be at least three parts of lowercase letters and digits, separated by dots.`,
    );
  }
  const defs = c["$defs"] ?? {};
  if (!isObject(defs)) throw bad(`"$defs" must be an object of schemas.`);
  for (const [key, schema] of Object.entries(defs)) {
    const problem = checkSchema(schema, `$defs.${key}`, defs);
    if (problem !== undefined) throw bad(problem);
  }
  const cycle = refCycle(defs);
  if (cycle !== undefined) {
    throw bad(
      `$defs.${cycle} leads back to itself without a property or an item between.`,
    );
  }
  const permissions = c["permissions"];
  if (!isObject(permissions))
    throw bad(`"permissions" must be an object of permission bundles.`);
  for (const [key, p] of Object.entries(permissions)) {
    if (
      !isObject(p) ||
      typeof p["title"] !== "string" ||
      (p["grantedTo"] !== "member" && p["grantedTo"] !== "owner") ||
      (p["apps"] !== undefined && typeof p["apps"] !== "boolean")
    ) {
      throw bad(
        `permissions.${key} must be { "title": "...", "grantedTo": "member" or "owner" }, with "apps": true or false if it says.`,
      );
    }
  }
  const operations = c["operations"] ?? {};
  if (!isObject(operations)) throw bad(`"operations" must be an object.`);
  for (const [key, op] of Object.entries(operations)) {
    const at = `operations.${key}`;
    if (!operationName.test(key))
      throw bad(
        `${at}: an operation's name is parts of letters and digits, each starting with a letter, separated by ".".`,
      );
    if (!isObject(op)) throw bad(`${at} must be an object.`);
    if (op["kind"] !== "query" && op["kind"] !== "mutation")
      throw bad(`${at}.kind must be "query" or "mutation".`);
    checkAccess(op, at, permissions, bad);
    for (const part of ["input", "output"] as const) {
      const problem = checkSchema(op[part], `${at}.${part}`, defs);
      if (problem !== undefined) throw bad(problem);
    }
    const limit = op["maxInputBytes"];
    if (
      limit !== undefined &&
      (typeof limit !== "number" ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > maxInputCap)
    ) {
      throw bad(
        `${at}.maxInputBytes must be a whole number of bytes from 1 to ${maxInputCap}.`,
      );
    }
    if (
      !Array.isArray(op["errors"]) ||
      !op["errors"].every(
        (e) => typeof e === "string" && /^[A-Z][A-Za-z0-9]*$/.test(e),
      )
    ) {
      throw bad(`${at}.errors must be a list of error names like "TooRude".`);
    }
  }
  const topics = c["topics"] ?? {};
  if (!isObject(topics)) throw bad(`"topics" must be an object.`);
  for (const [key, topic] of Object.entries(topics)) {
    const at = `topics.${key}`;
    if (!topicName.test(key))
      throw bad(
        `${at}: a topic's name is parts of letters and digits, each starting with a letter, separated by ".".`,
      );
    if (!isObject(topic)) throw bad(`${at} must be an object.`);
    checkAccess(topic, at, permissions, bad);
    if (typeof topic["keyed"] !== "boolean")
      throw bad(`${at}.keyed must be true or false.`);
    // Left out, it is "any"; given, it must be one of the three, and only on a keyed topic.
    const keys = topic["keys"] === undefined ? "any" : topic["keys"];
    if (keys !== "any" && keys !== "own" && keys !== "ask") {
      throw bad(`${at}.keys must be "any", "own" or "ask".`);
    }
    if (topic["keys"] !== undefined && !topic["keyed"]) {
      throw bad(`${at}.keys is only for a keyed topic.`);
    }
    const problem = checkSchema(topic["event"], `${at}.event`, defs);
    if (problem !== undefined) throw bad(problem);
    const shapes = (topic["event"] as Record<string, unknown>)["oneOf"];
    const typed = (shape: unknown) => {
      if (
        !isObject(shape) ||
        shape["type"] !== "object" ||
        !isObject(shape["properties"])
      )
        return false;
      const type = shape["properties"]["type"];
      return (
        isObject(type) &&
        typeof type["const"] === "string" &&
        Array.isArray(shape["required"]) &&
        shape["required"].includes("type")
      );
    };
    if (!Array.isArray(shapes) || !shapes.every(typed)) {
      throw bad(
        `${at}.event must be a "oneOf" of objects that each have a required constant "type".`,
      );
    }
  }
  const raw = c["raw"] ?? [];
  if (!Array.isArray(raw)) throw bad(`"raw" must be a list of routes.`);
  const prefixes = new Set<string>();
  for (const [i, route] of raw.entries()) {
    const at = `raw[${i}]`;
    if (!isObject(route) || !isPrefix(route["prefix"])) {
      throw bad(
        `${at}.prefix must be a path like "/echo", with no trailing "/".`,
      );
    }
    if (prefixes.has(route["prefix"]))
      throw bad(`${at}.prefix "${route["prefix"]}" is declared twice.`);
    prefixes.add(route["prefix"]);
    checkAccess(route, at, permissions, bad);
  }
  return {
    name: c["name"],
    permissions: permissions as Catalog["permissions"],
    operations: operations as unknown as Catalog["operations"],
    topics: topics as unknown as Catalog["topics"],
    raw: raw as RawRoute[],
    $defs: defs,
    json: c,
  };
};

const checkAccess = (
  item: Record<string, unknown>,
  at: string,
  permissions: Record<string, unknown>,
  bad: (p: string) => Bad,
) => {
  if (item["visibility"] !== "public" && item["visibility"] !== "private") {
    throw bad(`${at}.visibility must be "public" or "private".`);
  }
  if (
    typeof item["permission"] !== "string" ||
    !Object.hasOwn(permissions, item["permission"])
  ) {
    throw bad(`${at}.permission must name one of the catalog's permissions.`);
  }
};
