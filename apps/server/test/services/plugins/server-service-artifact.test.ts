import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { it, expect } from "vitest";
import { z } from "zod";
import {
  derivePluginId,
  PLUGIN_SDK_MAJOR,
  PLUGIN_SDK_VERSION,
} from "@bb/domain";
import {
  pluginServiceManifestSchema,
  type PluginServiceContract,
} from "@bb/domain/plugin-service-contract";
import {
  buildPluginServer,
  resolvePluginBuildToolchain,
} from "@bb/plugin-build";
import { execHostFile, hostToolchain } from "@bb/process-utils";
import {
  selectServiceProvider,
  type ServiceEntry,
  ServiceGraph,
} from "@bb/plugin-runtime";

import {
  readServerServiceArtifact,
  serverServiceSource,
  verifyServiceExport,
} from "../../../src/services/plugins/server-service-artifact.js";

const tasks: PluginServiceContract = {
  id: "tasks",
  runtime: "server",
  version: "2.0.0",
  members: {
    get: {
      kind: "state",
      schema: { id: { type: "string" }, output: { type: "string" } },
    },
  },
};
const empty = { format: 1, provides: [], inject: [], optional: [] };
const coreNames = new Set(["threads"]);
const primary = "bb-plugin-tasks";
const consumer = "bb-plugin-reader";
const alternate = "bb-plugin-acme";
const obsolete = "bb-plugin-old";

function npm(cwd: string, ...args: string[]) {
  return execHostFile(
    process.execPath,
    [
      hostToolchain.bundledNpmCli(),
      ...args,
      "--offline",
      "--cache",
      join(cwd, ".npm-cache"),
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--no-update-notifier",
    ],
    { cwd },
  );
}

async function project(dir: string) {
  await mkdir(dir);
  await writeFile(join(dir, "package.json"), JSON.stringify({ private: true }));
  return dir;
}

async function buildFixtures(work: string) {
  const author = await project(join(work, "author"));
  const toolchain = await resolvePluginBuildToolchain(work, {
    onFetchStart() {
      throw new Error("Packed test requires the workspace build toolchain");
    },
  });
  async function pack(name: string, version: string) {
    const dir = join(author, name);
    await mkdir(dir);
    const contract = name === obsolete ? { ...tasks, version: "1.4.0" } : tasks;
    const localApi = name === primary || name === obsolete;
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name,
        version,
        type: "module",
        files: ["dist", ...(localApi ? ["api.js"] : [])],
        exports: {
          ".": "./dist/server.js",
          ...(localApi ? { "./api": "./api.js" } : {}),
        },
        bb: {
          name,
          description: "Packed service fixture",
          branding: { icon: "Zap" },
          server: "./server.ts",
        },
      }),
    );
    if (localApi)
      await writeFile(
        join(dir, "api.js"),
        `export const Tasks = ${JSON.stringify(contract)};`,
      );
    const source = localApi ? "./api.js" : `${primary}/api`;
    const declaration =
      name === consumer
        ? "{format:1,provides:[],optional:[],inject:[{contract:Tasks,range:'^2'}]}"
        : "{format:1,provides:[Tasks],optional:[],inject:[]}";
    await writeFile(
      join(dir, "declarations.js"),
      `import { Tasks } from "${source}"; export const services = ${declaration};`,
    );
    const implementation =
      name === consumer
        ? `export let packedReader;
           export let packedStops = 0;
           export function apply(scope) {
             const tasks = scope.get("tasks");
             scope.effect(() => {
               packedReader = () => tasks.get("task_1");
               return () => { if (scope.signal.aborted) packedStops++; };
             });
           }`
        : name === obsolete
          ? "throw new Error('incompatible entry evaluated');"
          : `export function apply(scope) {
               scope.provide("tasks", {get: (_caller, id) => "${name}:" + id});
             }`;
    await writeFile(
      join(dir, "server.ts"),
      `export { services } from "./declarations.js"; ${implementation}`,
    );
    const declared: unknown = await import(
      pathToFileURL(join(dir, "declarations.js")).href
    );
    const { services } = z
      .object({ services: pluginServiceManifestSchema })
      .parse(declared);
    await buildPluginServer(dir, "0.0.0-test", toolchain, {
      serviceManifest: services,
    });
    await npm(dir, "pack", "--pack-destination", work);
    return join(work, `${name}-${version}.tgz`);
  }
  const original = await pack(primary, "2.4.0");
  await npm(author, "install", original);
  const [acme, reader, old] = await Promise.all([
    pack(alternate, "7.1.0"),
    pack(consumer, "0.3.0"),
    pack(obsolete, "11.0.0"),
  ]);
  return {
    reader,
    old,
    a: { name: primary, id: derivePluginId(primary), tarball: original },
    b: { name: alternate, id: "renamed-install", tarball: acme },
  };
}

async function preflight(
  root: string,
  packageName: string,
  pluginId = derivePluginId(packageName),
) {
  const path = join(root, packageName);
  const manifest: unknown = JSON.parse(
    await readFile(join(path, "package.json"), "utf8"),
  );
  const { version } = z
    .object({ name: z.literal(packageName), version: z.string() })
    .parse(manifest);
  const raw = await readFile(join(path, "dist", "server.meta.json"), "utf8");
  return readServerServiceArtifact(raw, {
    pluginId,
    packageName,
    pluginVersion: version,
    coreNames,
  });
}

async function load(root: string, name: string, entry: ServiceEntry) {
  const file = join(root, name, "dist", "server.js");
  const exports: unknown = await import(pathToFileURL(file).href);
  const { services } = z.object({ services: z.unknown() }).parse(exports);
  verifyServiceExport(entry, services);
  return { services, exports };
}

it("preflights packed providers and executes the same consumer with either installed binding", async () => {
  const work = await mkdtemp(join(tmpdir(), "bb-service-pack-"));
  try {
    const { reader, old, a, b } = await buildFixtures(work);
    for (const [first, second] of [
      [a, b],
      [b, a],
    ] as const) {
      const dir = await project(join(work, first.id));
      const root = join(dir, "node_modules");
      await npm(dir, "install", reader, old, first.tarball);
      const request = await preflight(root, consumer);
      const v1 = await preflight(root, obsolete);
      const required = [request, v1];
      expect(selectServiceProvider("tasks", required)).toEqual({
        status: "waiting",
        reason: "old: needs tasks ^2, found 1.4.0",
      });

      const initial = await preflight(root, first.name, first.id);
      const probe = z.object({
        packedReader: z.function({ input: [], output: z.string() }),
        packedStops: z.number(),
      });
      const errors: unknown[] = [];
      const graph = new ServiceGraph((_id, error) => {
        errors.push(error);
      });
      const evaluations: string[] = [];
      const source = (name: string, entry: ServiceEntry) =>
        serverServiceSource(entry, async () => {
          evaluations.push(name);
          return import(
            pathToFileURL(join(root, name, "dist", "server.js")).href
          );
        });
      await graph.install(source(consumer, request), source(obsolete, v1));
      expect(evaluations).toEqual([]);
      await graph.install(source(first.name, initial));
      const user = await load(root, consumer, request);
      const service = await load(root, first.name, initial);
      expect(service.services.provides[0]).toEqual(
        user.services.inject[0]?.contract,
      );
      expect(service.services.provides[0]).not.toBe(
        user.services.inject[0]?.contract,
      );
      const firstRun = probe.parse(user.exports).packedReader;
      expect(firstRun()).toBe(first.name + ":task_1");
      await npm(dir, "install", second.tarball);
      const added = await preflight(root, second.name, second.id);
      await graph.install(source(second.name, added));
      expect(evaluations).toEqual([first.name, consumer]);
      await graph.select("tasks", second.id);
      expect(probe.parse(user.exports).packedReader()).toBe(
        second.name + ":task_1",
      );
      expect(firstRun).toThrow();
      expect(probe.parse(user.exports).packedStops).toBe(1);
      await expect(graph.select("tasks", v1.pluginId)).rejects.toThrow(
        "needs tasks ^2, found 1.4.0",
      );
      expect(probe.parse(user.exports).packedReader()).toBe(
        second.name + ":task_1",
      );
      expect(evaluations).toEqual([
        first.name,
        consumer,
        second.name,
        consumer,
      ]);
      await graph.stop();
      expect(probe.parse(user.exports).packedReader).toThrow();
      expect(probe.parse(user.exports).packedStops).toBe(2);
      expect(errors).toEqual([]);
      expect(
        selectServiceProvider("tasks", [...required, initial, added]),
      ).toEqual({
        status: "waiting",
        reason: "Choose a provider for tasks: renamed-install, tasks",
      });
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}, 60000);

it("does not apply a changed grant or displace a working reader", async () => {
  const graph = new ServiceGraph(() => {});
  const services = { ...empty, format: 1 as const };
  const reader = { pluginId: "reader", manifest: services };
  let applied = 0;
  const load = async () => ({
    services,
    apply() {
      applied++;
    },
  });
  await graph.install(serverServiceSource(reader, load));
  await expect(
    graph.install(
      serverServiceSource(reader, async () => ({
        ...(await load()),
        services: { ...services, provides: [tasks] },
      })),
    ),
  ).rejects.toThrow("differ");
  expect(applied).toBe(1);
  expect(graph.plan.active.has("reader")).toBe(true);
  await graph.stop();
});

it("rejects missing, stale and conflicting declarations before application", () => {
  const install = {
    pluginId: "renamed",
    packageName: primary,
    pluginVersion: "2.4.0",
    coreNames,
  };
  const metadata = {
    artifactFormatVersion: 1,
    sdkMajor: PLUGIN_SDK_MAJOR,
    sdkVersion: PLUGIN_SDK_VERSION,
    pluginId: "tasks",
    pluginVersion: install.pluginVersion,
    builtWith: {
      bbVersion: "0.0.0-test",
      pluginSdkVersion: PLUGIN_SDK_VERSION,
    },
  };
  const services = { ...empty, provides: [tasks] };
  const raw = JSON.stringify({ ...metadata, serviceManifest: services });
  expect(() =>
    readServerServiceArtifact(
      JSON.stringify({
        sdkMajor: PLUGIN_SDK_MAJOR,
        sdkVersion: PLUGIN_SDK_VERSION,
        serviceManifest: services,
      }),
      install,
    ),
  ).toThrow("artifactFormatVersion");
  expect(() =>
    readServerServiceArtifact(JSON.stringify(metadata), install),
  ).toThrow();
  expect(() =>
    readServerServiceArtifact(raw, { ...install, packageName: alternate }),
  ).toThrow("pluginId");
  expect(() =>
    readServerServiceArtifact(raw, { ...install, pluginVersion: "7.1.0" }),
  ).toThrow("pluginVersion");
  const preflight = readServerServiceArtifact(raw, install);
  expect(preflight.pluginId).toBe("renamed");
  expect(() => verifyServiceExport(preflight, undefined)).toThrow();
  expect(() =>
    verifyServiceExport(preflight, {
      ...services,
      optional: [{ contract: tasks, range: "^2" }],
    }),
  ).toThrow("differ");
  expect(() =>
    verifyServiceExport(preflight, {
      ...empty,
      provides: [{ ...tasks, version: "2.1.0" }],
    }),
  ).toThrow("differ");
  expect(() => verifyServiceExport(preflight, services)).not.toThrow();
});

it("checks select settings before importing a service entry", () => {
  const accepts = (options: unknown, fallback?: unknown) =>
    pluginServiceManifestSchema.safeParse({
      format: 1,
      inject: [],
      optional: [],
      provides: [],
      settings: {
        wait: { type: "select", label: "Wait", options, default: fallback },
      },
    }).success;
  expect(accepts(["one", "two"], "two")).toBe(true);
  expect(accepts(["one"])).toBe(true);
  expect(accepts([])).toBe(false);
  expect(accepts(["one", "one"])).toBe(false);
  expect(accepts(["  "])).toBe(false);
  expect(accepts(["one", false])).toBe(false);
  expect(accepts(["one"], "two")).toBe(false);
});

it("checks integer limits and defaults in service artifacts", () => {
  const accepts = (min: number, max: number, value?: number) =>
    pluginServiceManifestSchema.safeParse({
      format: 1,
      inject: [],
      optional: [],
      provides: [],
      settings: {
        runs: {
          type: "number",
          label: "Runs",
          integer: { min, max },
          default: value,
        },
      },
    }).success;
  expect(accepts(1, 32, 4)).toBe(true);
  expect(accepts(-1, 1)).toBe(true);
  expect(accepts(0, 0, 0)).toBe(true);
  expect(accepts(32, 1)).toBe(false);
  expect(accepts(1.1, 32)).toBe(false);
  expect(accepts(1, 2 ** 53)).toBe(false);
  expect(accepts(1, 32, 33)).toBe(false);
  expect(accepts(1, 32, 1.1)).toBe(false);
});
