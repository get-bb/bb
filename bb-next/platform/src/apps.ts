/**
 * The installed apps: every folder under the apps directory with an `app.json`, checked against
 * docs/protocol/1-manifest.md at start. A folder that does not follow the page is refused with a
 * sentence naming the file and the problem, and the others load.
 */
import { Context, Effect, Layer } from "effect";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { checkSchema, type JsonSchema } from "./schema.ts";
import { Settings } from "./settings.ts";

export interface Operation {
  readonly kind: "query" | "mutation";
  readonly visibility: "public" | "private";
  readonly permission: string;
  readonly input: JsonSchema;
  readonly output: JsonSchema;
  readonly errors: ReadonlyArray<string>;
}

export interface Catalog {
  readonly name: string;
  readonly permissions: Record<
    string,
    { readonly title: string; readonly grantedTo: "member" | "owner" }
  >;
  readonly operations: Record<string, Operation>;
  readonly topics: Record<string, { readonly visibility: string }>;
  readonly $defs: Record<string, unknown>;
  /** The catalog file as written, served at /api/w/<ws>/catalog/<name>. */
  readonly json: unknown;
}

export interface App {
  readonly id: string;
  readonly name: string;
  readonly dir: string;
  readonly backend: { readonly start: string } | undefined;
  /** The absolute folder of the frontend's files. */
  readonly frontend: string | undefined;
  readonly api: Catalog | undefined;
  readonly uses: ReadonlyArray<string>;
}

export interface AppsShape {
  readonly all: ReadonlyArray<App>;
  readonly byId: (id: string) => App | undefined;
  /** The app serving this API. */
  readonly serving: (apiName: string) => App | undefined;
}

export class Apps extends Context.Service<Apps, AppsShape>()("bb-next/Apps") {
  static readonly layer = Layer.effect(
    Apps,
    Effect.gen(function* () {
      const settings = yield* Settings;
      const { apps, refused } = loadApps(settings.appsDir);
      for (const sentence of refused) yield* Effect.logWarning(`refused ${sentence}`);
      return Apps.of({
        all: apps,
        byId: (id) => apps.find((app) => app.id === id),
        serving: (name) => apps.find((app) => app.api?.name === name),
      });
    }),
  );
}

class Bad extends Error {}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const appId = /^[a-z0-9-]+$/;
export const apiName = /^[a-z0-9]+(\.[a-z0-9]+){2,}$/;
const operationName = /^[A-Za-z0-9.]+$/;

/** Every app under `appsDir`, and a sentence for each folder that was refused. */
export const loadApps = (appsDir: string) => {
  const apps: App[] = [];
  const refused: string[] = [];
  const shown = (file: string) => relative(resolve(appsDir, ".."), file);
  const folders = existsSync(appsDir)
    ? readdirSync(appsDir)
        .sort()
        .map((name) => join(appsDir, name))
        .filter((dir) => statSync(dir).isDirectory() && existsSync(join(dir, "app.json")))
    : [];
  for (const dir of folders) {
    let file = join(dir, "app.json");
    try {
      const manifest = readJson(file, shown);
      const app = checkManifest(manifest, dir, (problem) => new Bad(`${shown(file)}: ${problem}`));
      let api: Catalog | undefined;
      if (typeof manifest["api"] === "string") {
        file = resolve(dir, manifest["api"]);
        if (!isInside(dir, file))
          throw new Bad(
            `${shown(join(dir, "app.json"))}: api must be a file inside the app's folder.`,
          );
        api = checkCatalog(
          readJson(file, shown),
          (problem) => new Bad(`${shown(file)}: ${problem}`),
        );
      }
      const clash =
        apps.find((other) => other.id === app.id) ??
        (api === undefined ? undefined : apps.find((other) => other.api?.name === api.name));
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

const isInside = (dir: string, file: string) => {
  const rel = relative(dir, file);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};

const readJson = (file: string, shown: (file: string) => string): Record<string, unknown> => {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new Bad(`${shown(file)}: the file cannot be read.`);
  }
  try {
    const value = JSON.parse(text);
    if (!isObject(value)) throw new Bad(`${shown(file)}: it must hold a JSON object.`);
    return value;
  } catch (error) {
    if (error instanceof Bad) throw error;
    throw new Bad(`${shown(file)}: it is not valid JSON (${(error as Error).message}).`);
  }
};

const checkManifest = (m: Record<string, unknown>, dir: string, bad: (p: string) => Bad) => {
  if (typeof m["id"] !== "string" || !appId.test(m["id"])) {
    throw bad(`"id" must be lowercase letters, digits and "-".`);
  }
  if (typeof m["name"] !== "string" || m["name"].trim() === "")
    throw bad(`"name" must be a name to show.`);
  let backend: { start: string } | undefined;
  if (m["backend"] !== undefined) {
    if (
      !isObject(m["backend"]) ||
      typeof m["backend"]["start"] !== "string" ||
      m["backend"]["start"] === ""
    ) {
      throw bad(`"backend" must be { "start": "<a command>" }.`);
    }
    backend = { start: m["backend"]["start"] };
  }
  let frontend: string | undefined;
  if (m["frontend"] !== undefined) {
    if (!isObject(m["frontend"]) || typeof m["frontend"]["dir"] !== "string") {
      throw bad(`"frontend" must be { "dir": "<a folder>" }.`);
    }
    frontend = resolve(dir, m["frontend"]["dir"]);
    if (!isInside(dir, frontend))
      throw bad(`"frontend.dir" must be a folder inside the app's folder.`);
    if (!existsSync(join(frontend, "index.html"))) {
      throw bad(
        `"frontend.dir" (${m["frontend"]["dir"]}) has no index.html. Build the frontend first.`,
      );
    }
  }
  if (backend === undefined && frontend === undefined)
    throw bad("an app needs a backend, a frontend, or both.");
  if (m["api"] !== undefined && (typeof m["api"] !== "string" || backend === undefined)) {
    throw bad(`"api" must be the path of a catalog, and needs a backend.`);
  }
  const uses = m["uses"] ?? [];
  if (!Array.isArray(uses) || !uses.every((u) => typeof u === "string" && apiName.test(u))) {
    throw bad(`"uses" must be a list of API names like "app.bb.hello".`);
  }
  return { id: m["id"], name: m["name"], dir, backend, frontend, uses: uses as string[] };
};

const checkCatalog = (c: Record<string, unknown>, bad: (p: string) => Bad): Catalog => {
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
  const permissions = c["permissions"];
  if (!isObject(permissions)) throw bad(`"permissions" must be an object of permission bundles.`);
  for (const [key, p] of Object.entries(permissions)) {
    if (
      !isObject(p) ||
      typeof p["title"] !== "string" ||
      (p["grantedTo"] !== "member" && p["grantedTo"] !== "owner")
    ) {
      throw bad(`permissions.${key} must be { "title": "...", "grantedTo": "member" or "owner" }.`);
    }
  }
  const operations = c["operations"] ?? {};
  if (!isObject(operations)) throw bad(`"operations" must be an object.`);
  for (const [key, op] of Object.entries(operations)) {
    const at = `operations.${key}`;
    if (!operationName.test(key))
      throw bad(`${at}: an operation's name uses letters, digits and ".".`);
    if (!isObject(op)) throw bad(`${at} must be an object.`);
    if (op["kind"] !== "query" && op["kind"] !== "mutation")
      throw bad(`${at}.kind must be "query" or "mutation".`);
    checkAccess(op, at, permissions, bad);
    for (const part of ["input", "output"] as const) {
      const problem = checkSchema(op[part], `${at}.${part}`, defs);
      if (problem !== undefined) throw bad(problem);
    }
    if (
      !Array.isArray(op["errors"]) ||
      !op["errors"].every((e) => typeof e === "string" && /^[A-Z][A-Za-z0-9]*$/.test(e))
    ) {
      throw bad(`${at}.errors must be a list of error names like "TooRude".`);
    }
  }
  const topics = c["topics"] ?? {};
  if (!isObject(topics)) throw bad(`"topics" must be an object.`);
  for (const [key, topic] of Object.entries(topics)) {
    const at = `topics.${key}`;
    if (!isObject(topic)) throw bad(`${at} must be an object.`);
    checkAccess(topic, at, permissions, bad);
    if (typeof topic["keyed"] !== "boolean") throw bad(`${at}.keyed must be true or false.`);
    const problem = checkSchema(topic["event"], `${at}.event`, defs);
    if (problem !== undefined) throw bad(problem);
    if (!Array.isArray((topic["event"] as Record<string, unknown>)["oneOf"])) {
      throw bad(`${at}.event must be a "oneOf" of event shapes.`);
    }
  }
  const raw = c["raw"] ?? [];
  if (!Array.isArray(raw)) throw bad(`"raw" must be a list of routes.`);
  for (const [i, route] of raw.entries()) {
    const at = `raw[${i}]`;
    if (
      !isObject(route) ||
      typeof route["prefix"] !== "string" ||
      !/^\/[A-Za-z0-9._~\-/]*$/.test(route["prefix"])
    ) {
      throw bad(`${at}.prefix must be a path starting with "/".`);
    }
    checkAccess(route, at, permissions, bad);
  }
  return {
    name: c["name"],
    permissions: permissions as Catalog["permissions"],
    operations: operations as unknown as Catalog["operations"],
    topics: topics as Catalog["topics"],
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
  if (typeof item["permission"] !== "string" || !(item["permission"] in permissions)) {
    throw bad(`${at}.permission must name one of the catalog's permissions.`);
  }
};
