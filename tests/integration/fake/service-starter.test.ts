import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execHostFile } from "@bb/process-utils";
import { createNodeBbSdk } from "@bb/sdk";
import { expect, it, onTestFinished } from "vitest";
import { installTasksContracts } from "../../../packages/tasks-api/test/consumer.js";
import { INTEGRATION_APP_VERSION } from "../helpers/builtin-plugin-fixture.js";
import { createIntegrationFetch } from "../helpers/fetch.js";
import { withHarness } from "../helpers/harness.js";

it("builds the private starter from offline tarballs, installs the compiled pair and preserves data through reload", async () => {
  const root = await mkdtemp(join(tmpdir(), "bb-services-reader-"));
  onTestFinished(() =>
    rm(root, { recursive: true, force: true, maxRetries: 3 }),
  );
  const author = join(root, "bb-plugin-hello");
  const cli = (cwd: string, ...args: string[]) =>
    execHostFile(
      process.execPath,
      [
        "--conditions=source",
        "--import",
        import.meta.resolve("tsx"),
        join(import.meta.dirname, "../../../apps/cli/src/index.ts"),
        "plugin",
        ...args,
      ],
      {
        cwd,
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          TEMP: root,
          TMP: root,
          HOME: root,
          USERPROFILE: root,
          NODE_ENV: "test",
          BB_APP_VERSION: INTEGRATION_APP_VERSION,
          BB_DATA_DIR: join(root, "data"),
          npm_config_offline: "true",
        },
      },
    );

  await cli(root, "new", "hello", "--services");
  expect(await readdir(author)).not.toContain("node_modules");
  const { npm } = await installTasksContracts(author, {
    react: true,
    starter: true,
  });
  const modules = join(author, "node_modules/@get-bb");
  expect(await readdir(modules)).toEqual(["plugin"]);
  expect(await readdir(join(modules, "plugin"))).not.toContain("src");
  await npm("run", "test");
  await npm("run", "declarations");
  const build = () => cli(author, "build", "--services");
  await build();
  const output = join(author, ".bb-preview/package");
  const server = join(output, "dist/server.js");
  const previous = await readFile(server);
  const declarations = join(author, "services.json");
  const saved = await readFile(declarations, "utf8");
  await writeFile(declarations, "{}");
  await expect(build()).rejects.toThrow();
  expect(await readFile(server)).toEqual(previous);
  await writeFile(declarations, saved);

  await withHarness(async (h) => {
    const { plugins } = createNodeBbSdk({
      baseUrl: h.serverUrl,
      fetch: createIntegrationFetch(h.server.localAuthorization),
    });
    const entry = await plugins.install({ source: "path:" + output });
    expect(entry.status, entry.statusDetail ?? "install").toBe("running");
    expect(entry.app.bundle?.jsUrl).toContain("bb_services=1");
    const call = (member: string, input?: string) =>
      plugins.experimental_callService({
        contractId: "example/hello",
        providerId: entry.id,
        member,
        input,
      });
    expect(await call("current")).toBe("Hello from bb!");
    expect(await call("save", "A new message")).toBe("A new message");
    await expect(call("save", "")).rejects.toThrow();
    await build();
    await plugins.reload({ pluginId: entry.id });
    expect(await call("current")).toBe("A new message");
  });
}, 120_000);
