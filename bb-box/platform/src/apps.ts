/**
 * The apps the workspace runs now, and how an app's folder is read: its `app.json` and catalog,
 * checked against docs/protocol/1-manifest.md. A folder that does not follow the page is refused
 * with a sentence naming the file and the problem.
 *
 * `Apps` is the live set: which version of each app is live, as the router, the shell and the
 * backends see it. It starts with the platform's own API alone (`box`, served in process by
 * box/box.ts); installs.ts fills it at start (the apps that come with bb box and those the owner
 * installed) and changes it as apps are installed, replaced and removed.
 */
import { Context, Layer } from "effect";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { boxApiName, boxAppId, boxCatalog } from "./box/api.ts";
import { appIdProblem, envProblem } from "./environment.ts";
import { checkSchema, type JsonSchema, refCycle } from "./schema.ts";

export interface Operation {
  readonly kind: "query" | "mutation";
  /** What it does, for whoever reads the catalog: a person, an agent. */
  readonly description?: string;
  readonly visibility: "public" | "private";
  readonly permission: string;
  readonly input: JsonSchema;
  readonly output: JsonSchema;
  readonly errors: ReadonlyArray<string>;
  /** A larger (or smaller) input than the platform's 256 KB, up to `maxInputCap`. */
  readonly maxInputBytes?: number;
}

export interface Topic {
  readonly description?: string;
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
  readonly description?: string;
  readonly visibility: "public" | "private";
  readonly permission: string;
}

export interface Catalog {
  readonly name: string;
  /** What the API is for, for whoever reads the catalog. */
  readonly description?: string;
  readonly permissions: Record<
    string,
    {
      readonly title: string;
      readonly description?: string;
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

/** An app's folder, read and checked: one version of the app. */
export interface AppFolder {
  readonly id: string;
  readonly name: string;
  readonly dir: string;
  /** `dir` with links resolved: no file outside it is ever read or served. */
  readonly realDir: string;
  readonly backend: Backend | undefined;
  /** The absolute folder of the frontend's files. */
  readonly frontend: string | undefined;
  /** The absolute path of the app's icon, an SVG file in its folder, drawn in the shell's rail. */
  readonly itemQuery?: string;
  readonly icon: string | undefined;
  readonly api: Catalog | undefined;
  /** The catalog's file, when there is one. */
  readonly apiFile: string | undefined;
  readonly uses: ReadonlyArray<string>;
  /**
   * How the box builds a version before it is checked and started (docs/protocol/1-manifest.md,
   * `build`): command lines run in turn in the version's folder. Empty when there is nothing to
   * build.
   */
  readonly build: ReadonlyArray<string>;
}

/** An app as the workspace runs it: the folder of its live version, and that version's number. */
export interface App extends AppFolder {
  readonly version: number;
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

/** What changed in the live set: an app put in (installed, or another version live), or taken out. */
export type AppsChange =
  | {
      readonly kind: "live";
      readonly app: App;
      readonly before: App | undefined;
    }
  | { readonly kind: "removed"; readonly app: App };

export interface AppsShape {
  /** Every app with a live version, in the order of their ids. */
  readonly all: ReadonlyArray<App>;
  readonly byId: (id: string) => App | undefined;
  /** The app serving this API. */
  readonly serving: (apiName: string) => App | undefined;
  /** Names the set as it is now: another value after every change. */
  readonly version: () => string;
  /** Runs `listener` after each change. Returns a function that stops it. */
  readonly onChange: (listener: (change: AppsChange) => void) => () => void;
  /** Makes `app` the live version of its id (installs.ts only). */
  readonly put: (app: App) => void;
  /** Takes the app out of the set (installs.ts only). */
  readonly drop: (id: string) => void;
}

export class Apps extends Context.Service<Apps, AppsShape>()("bb-box/Apps") {
  static readonly layer = Layer.sync(Apps, () => {
    const live = new Map<string, App>([[platformApp.id, platformApp]]);
    let sorted: ReadonlyArray<App> = [platformApp];
    const epoch = randomBytes(4).toString("hex");
    let changes = 0;
    const listeners = new Set<(change: AppsChange) => void>();
    const changed = (change: AppsChange) => {
      sorted = [...live.values()].sort((a, b) =>
        a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
      );
      changes++;
      for (const listener of listeners) {
        try {
          listener(change);
        } catch (error) {
          process.stderr.write(
            `A change of the apps was not passed on: ${String(error)}\n`,
          );
        }
      }
    };
    return Apps.of({
      get all() {
        return sorted;
      },
      byId: (id) => live.get(id),
      serving: (name) => sorted.find((app) => app.api?.name === name),
      version: () => `${epoch}.${changes}`,
      onChange: (listener) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      put: (app) => {
        const before = live.get(app.id);
        live.set(app.id, app);
        changed({ kind: "live", app, before });
      },
      drop: (id) => {
        const app = live.get(id);
        if (app === undefined) return;
        live.delete(id);
        changed({ kind: "removed", app });
      },
    });
  });
}

class Bad extends Error {}

/**
 * In `uses`, every public API in the workspace, now and later (docs/protocol/1-manifest.md):
 * never counted as a dependency, so it neither keeps an app from installing nor goes with
 * another's removal.
 */
export const everyApi = "*";

/**
 * Whether `app`'s frame, backend and tokens may use the API `name` at all: it serves it, lists
 * it in `uses`, or uses every API. Which of its items they may use is callers.ts's (`mayUse`):
 * a private one only the app that serves it, and never with a token.
 */
export const mayUseApi = (app: AppFolder, name: string) =>
  app.api?.name === name ||
  app.uses.includes(name) ||
  app.uses.includes(everyApi);

/** The apps serving an API `app` may use (`mayUseApi`), among `all`. */
export const usableServers = (app: AppFolder, all: ReadonlyArray<App>) =>
  all.filter(
    (server) => server.api !== undefined && mayUseApi(app, server.api.name),
  );

/** The most command lines a manifest's `build` may have. */
export const maxBuildCommands = 20;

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
  const apps: AppFolder[] = [];
  const refused: string[] = [];
  const from = resolve(appsDir, "..");
  const entries = existsSync(appsDir) ? readdirSync(appsDir).sort() : [];
  for (const name of entries) {
    const dir = join(appsDir, name);
    const loaded = loadApp(dir, from);
    if (loaded === undefined) continue;
    if (typeof loaded === "string") {
      refused.push(loaded);
      continue;
    }
    const shown = (file: string) => relative(from, file);
    const clash =
      apps.find((other) => other.id === loaded.id) ??
      (loaded.api === undefined
        ? undefined
        : apps.find((other) => other.api?.name === loaded.api!.name));
    if (clash !== undefined) {
      const file =
        clash.id === loaded.id ? join(dir, "app.json") : loaded.apiFile!;
      refused.push(
        clash.id === loaded.id
          ? `${shown(file)}: the id "${loaded.id}" is already taken by ${shown(clash.dir)}.`
          : `${shown(file)}: ${clash.id} already serves the API "${loaded.api!.name}".`,
      );
      continue;
    }
    apps.push(loaded);
  }
  return { apps, refused };
};

/** What of an app's `app.json` is read before its build: enough to know which app it is and how. */
export interface ManifestHead {
  readonly id: string;
  readonly name: string;
  readonly build: ReadonlyArray<string>;
}

/**
 * An app's `app.json`, read and checked before its build (docs/installing-apps.md, "Builds"):
 * every rule of the manifest but those that look at files the build may make (the frontend's
 * `index.html`, the icon, the catalog's file). The sentence that refuses it, or undefined for a
 * folder with no `app.json`.
 */
export const readManifest = (
  dir: string,
  from: string,
): ManifestHead | string | undefined => {
  const loaded = loadApp(dir, from, false);
  return typeof loaded === "object"
    ? { id: loaded.id, name: loaded.name, build: loaded.build }
    : loaded;
};

/**
 * One app's folder, read and checked; or the sentence that refuses it, naming the file as a path
 * from `from`; or undefined for a folder with no `app.json` (not an app). With `files` false,
 * what the build may make is not looked at (`readManifest`), and the answer has no catalog.
 */
export const loadApp = (
  dir: string,
  from: string,
  files = true,
): AppFolder | string | undefined => {
  const shown = (file: string) => relative(from, file) || ".";
  let file = join(dir, "app.json");
  try {
    // A broken link or an unreadable folder refuses this app only.
    let realDir: string;
    try {
      if (!statSync(dir).isDirectory()) return undefined;
      realDir = realpathSync(dir);
    } catch {
      throw new Bad(
        `${shown(dir)}: the folder cannot be read (a broken link?).`,
      );
    }
    if (!existsSync(file)) return undefined;
    const manifest = readJson(realDir, file, shown);
    const app = checkManifest(
      manifest,
      dir,
      realDir,
      (problem) => new Bad(`${shown(file)}: ${problem}`),
      files,
    );
    let api: Catalog | undefined;
    let apiFile: string | undefined;
    if (typeof manifest["api"] === "string") {
      file = apiFile = resolve(dir, manifest["api"]);
      if (!isInside(dir, file))
        throw new Bad(
          `${shown(join(dir, "app.json"))}: api must be a file inside the app's folder.`,
        );
      if (!files) return { ...app, api: undefined, apiFile };
      api = checkCatalog(
        readJson(realDir, file, shown),
        (problem) => new Bad(`${shown(file)}: ${problem}`),
      );
    }
    if (app.itemQuery !== undefined) {
      const op = api?.operations[app.itemQuery];
      if (op?.kind !== "query" || op.visibility !== "public")
        throw new Bad(
          `${shown(file)}: itemQuery must name a public query in this app's catalog.`,
        );
    }
    return { ...app, api, apiFile };
  } catch (error) {
    if (!(error instanceof Bad)) throw error;
    return error.message;
  }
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
  files: boolean,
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
    if (
      files &&
      (!existsSync(index) || !isInside(realDir, realpathSync(index)))
    ) {
      throw bad(
        `"frontend.dir" (${m["frontend"]["dir"]}) has no index.html. Build the frontend first, or have the box build it ("build").`,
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
    icon = files
      ? svgFile(m["icon"])
      : typeof m["icon"] === "string" &&
          m["icon"].toLowerCase().endsWith(".svg") &&
          isInside(dir, resolve(dir, m["icon"]))
        ? resolve(dir, m["icon"])
        : undefined;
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
  const itemQuery = m["itemQuery"];
  if (
    itemQuery !== undefined &&
    (typeof itemQuery !== "string" ||
      !operationName.test(itemQuery) ||
      frontend === undefined ||
      m["api"] === undefined)
  )
    throw bad(
      '"itemQuery" must name an operation of an app with an API and a frontend.',
    );
  const uses = m["uses"] ?? [];
  if (
    !Array.isArray(uses) ||
    !uses.every(
      (u) => typeof u === "string" && (u === everyApi || apiName.test(u)),
    )
  ) {
    throw bad(
      `"uses" must be a list of API names like "app.bb.hello", or "*" for every public API in the workspace.`,
    );
  }
  const build = m["build"] ?? [];
  if (
    !Array.isArray(build) ||
    build.length > maxBuildCommands ||
    !build.every(
      (command) =>
        typeof command === "string" &&
        command.trim() !== "" &&
        !command.includes("\n"),
    )
  ) {
    throw bad(
      `"build" must be a list of command lines, at most ${maxBuildCommands}, each run in turn in the app's folder: ["npm ci", "npm run build"].`,
    );
  }
  return {
    id: m["id"],
    name: m["name"],
    dir,
    realDir,
    backend,
    frontend,
    icon,
    ...(itemQuery === undefined ? {} : { itemQuery }),
    uses: uses as string[],
    build: build as string[],
  };
};

const checkCatalog = (
  c: Record<string, unknown>,
  bad: (p: string) => Bad,
  platform = false,
): Catalog => {
  if (typeof c["name"] !== "string" || !apiName.test(c["name"])) {
    throw bad(
      `"name" must be at least three parts of lowercase letters and digits, separated by dots.`,
    );
  }
  if (c["name"] === boxApiName && !platform) {
    throw bad(`"name": ${boxApiName} is bb box's own API.`);
  }
  checkDescription(c, "the API", bad);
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
    checkDescription(p, `permissions.${key}`, bad);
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
    checkDescription(op, at, bad);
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
    checkDescription(topic, at, bad);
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
    checkDescription(route, at, bad);
  }
  return {
    name: c["name"],
    ...(c["description"] === undefined
      ? {}
      : { description: c["description"] as string }),
    permissions: permissions as Catalog["permissions"],
    operations: operations as unknown as Catalog["operations"],
    topics: topics as unknown as Catalog["topics"],
    raw: raw as RawRoute[],
    $defs: defs,
    json: c,
  };
};

/** An optional `description`: words for whoever reads the catalog, a person or an agent. */
const checkDescription = (
  item: Record<string, unknown>,
  at: string,
  bad: (p: string) => Bad,
) => {
  if (
    item["description"] !== undefined &&
    typeof item["description"] !== "string"
  ) {
    throw bad(
      `${at === "the API" ? '"description"' : `${at}.description`} must be a string.`,
    );
  }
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

/**
 * The platform's own API as an app of the live set (docs/installing-apps.md, step 2): the id
 * `box`, which no app may take, with no folder of files, no backend and no page. The router and
 * the raw routes serve it in process (box/box.ts); it is never installed, replaced or removed.
 */
export const platformApp: App = (() => {
  const here = dirname(fileURLToPath(import.meta.url));
  let api: Catalog;
  try {
    api = checkCatalog(
      boxCatalog as unknown as Record<string, unknown>,
      (problem) => new Bad(problem),
      true,
    );
  } catch (error) {
    throw new Error(
      `The platform's own catalog is wrong: ${(error as Error).message}`,
    );
  }
  return {
    id: boxAppId,
    name: "bb box",
    dir: here,
    realDir: here,
    backend: undefined,
    frontend: undefined,
    icon: undefined,
    api,
    apiFile: undefined,
    uses: [],
    build: [],
    version: 1,
  };
})();
