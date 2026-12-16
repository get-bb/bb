import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pluginPackageJsonSchema } from "@bb/domain";
import { scaffoldPlugin } from "@bb/templates/plugin-scaffold";
import { expect, it, onTestFinished } from "vitest";
import { planServiceMigration } from "../plugin-service-migration.js";

async function starter(next: boolean) {
  const root = await mkdtemp(join(tmpdir(), "bb-service-report-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "source");
  await scaffoldPlugin({
    targetDir: dir,
    packageName: "bb-plugin-example",
    bbVersion: "0.9.0",
    next,
  });
  const pkg = pluginPackageJsonSchema.parse(
    JSON.parse(await readFile(join(dir, "package.json"), "utf8")),
  );
  const plan = () => planServiceMigration(dir, pkg);
  return { root, dir, pkg, plan };
}

it("keeps the V1 todo wire API for review, rather than guessing command semantics", async () => {
  const { plan } = await starter(false);
  const {
    entries: [server, app],
  } = await plan();
  expect(
    server.suggestions.filter((s) => s.kind === "wire").map((s) => s.from),
  ).toEqual(["todos_list", "todos_add", "todos_set_done", "todos_remove"]);
  expect(server.reviews.map((r) => r.code)).toEqual(
    expect.arrayContaining(["provider", "settings", "grants"]),
  );
  expect(app.reviews.map((r) => r.code)).toContain("state");
  expect(app.files).not.toContain("server.ts");
});

it("maps preview service imports, runtime entries and explicit wire aliases in the shared module", async () => {
  const { plan } = await starter(true);
  const first = await plan();
  expect(await plan()).toEqual(first);
  expect(first.entries).toHaveLength(2);
  for (const report of first.entries) {
    expect(report.suggestions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "import",
          to:
            'import { definePlugin } from "@get-bb/plugin/' +
            report.runtime +
            '";',
        }),
        expect.objectContaining({
          kind: "contract",
          from: "example:todos",
          to: "example/todos",
        }),
        expect.objectContaining({
          kind: "wire",
          file: "todos.ts",
          from: "todos_list",
          to: "state list",
        }),
        expect.objectContaining({
          kind: "wire",
          file: "todos.ts",
          from: "todos_set_done",
          to: "method setDone",
        }),
      ]),
    );
  }
});

it("resolves aliases, breaks cycles and leaves computed mappings and discovery to the author", async () => {
  const { dir, plan, pkg } = await starter(true);
  pkg.bb.host = "./host.ts";
  await writeFile(
    join(dir, "host.ts"),
    'import {defineHostPlugin} from "@get-bb/plugin-sdk/next";',
  );
  await writeFile(
    join(dir, "server.ts"),
    [
      'import {defineService as service, remote as call} from "@get-bb/plugin-sdk/next";',
      'export {thing} from "./other.js";',
      'const words = "bb.settings.define({})";',
      'export const api=service("project:reports",{ info:call({}), save:call({method:variable}), [operation]:call({}) });',
      "ctx.discover(unknown);",
      "const mod=import(getPath());",
    ].join("\n"),
  );
  await writeFile(
    join(dir, "other.ts"),
    'import "./server.js";export const thing=1;',
  );
  const {
    entries: [server, , host],
  } = await plan();
  expect(server.files).toEqual(["server.ts", "other.ts"]);
  expect(server.suggestions.filter((s) => s.kind === "wire")).toEqual([
    expect.objectContaining({
      from: "reports.info",
      to: "method info",
      line: 4,
    }),
  ]);
  expect(server.suggestions).toContainEqual(
    expect.objectContaining({
      to: 'import { method as call } from "@get-bb/plugin";',
    }),
  );
  const codes = server.reviews.map((r) => r.code);
  expect(codes).not.toContain("settings");
  expect(codes).toEqual(
    expect.arrayContaining(["alias", "registry", "opaque"]),
  );
  expect(host.reviews.map((r) => r.code)).toContain("host");
  expect(host.suggestions).toContainEqual(
    expect.objectContaining({
      to: 'import { definePlugin as defineHostPlugin } from "@get-bb/plugin/host";',
    }),
  );
});

it("does not infer grants from compiled, broken or out-of-tree code", async () => {
  const { dir, root, plan, pkg } = await starter(true);
  await mkdir(join(dir, "dist"));
  await mkdir(join(root, "outside"));
  const source = 'import {definePlugin} from "@get-bb/plugin-sdk/next";';
  await writeFile(join(root, "outside/entry.ts"), source);
  await symlink(join(root, "outside"), join(dir, "linked"), "junction");
  pkg.bb.host = "./linked/entry.ts";
  pkg.bb.app = "./dist/app.js";
  await writeFile(join(dir, "dist/app.js"), source);
  await writeFile(join(dir, "server.ts"), "const = ???");
  const {
    entries: [server, app, host],
  } = await plan();
  expect(server.reviews.map((r) => r.code)).toContain("opaque");
  expect(app.reviews.map((r) => r.code)).toContain("compiled");
  expect(host.reviews.map((r) => r.code)).toContain("missing");
  expect([
    ...server.suggestions,
    ...app.suggestions,
    ...host.suggestions,
  ]).toEqual([]);
});

it("does not assign a provider to discovery or a runtime to a shared definition", async () => {
  const { dir, plan } = await starter(true);
  await writeFile(
    join(dir, "server.ts"),
    [
      'import {definePlugin,defineService,remote} from "@get-bb/plugin-sdk/next";',
      'const lookup = defineService("usage", { current: remote({}) });',
      'export const both = definePlugin({runtime:"shared", inject:[lookup]});',
    ].join("\n"),
  );
  const [report] = (await plan()).entries;
  expect(
    report.suggestions.filter(
      (s) => s.kind === "contract" || s.from.endsWith("#definePlugin"),
    ),
  ).toEqual([]);
  expect(report.reviews.map((r) => r.code)).toEqual(
    expect.arrayContaining(["registry", "runtime"]),
  );
});
