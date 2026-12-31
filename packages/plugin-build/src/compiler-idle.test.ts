import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";
import { buildPluginApp } from "./build-plugin-app.js";
import { buildPluginServer } from "./build-plugin-server.js";
import { resolvePluginBuildToolchain } from "./toolchain.js";

it("stops the compiler only after the last overlapping build settles", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bb-plugin-idle-"));
  try {
    const toolchain = await resolvePluginBuildToolchain(dir);
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name: "bb-plugin-idle",
        version: "1.0.0",
        bb: {
          name: "Quiet",
          description: "Idle test",
          branding: { icon: "Zap" },
          server: "./server.ts",
          app: "./app.ts",
        },
      }),
    );
    await writeFile(join(dir, "server.ts"), "export default () => 42;");
    await writeFile(join(dir, "app.ts"), "export default () => 0;");

    const shim = join(dir, "compiler.mjs");
    await writeFile(
      shim,
      `
      import * as compiler from ${JSON.stringify(toolchain.esbuild)};
      export const started = Promise.withResolvers();
      export const finish = Promise.withResolvers();
      export let stops = 0;
      export async function build(options) {
        if (options.platform === "node") return compiler.build(options);
        started.resolve();
        await finish.promise;
        throw new Error("app build failed");
      }
      export function stop() {
        stops++;
        return compiler.stop();
      }
    `,
    );
    const tc = { ...toolchain, esbuild: pathToFileURL(shim).href };
    const compiler = await import(tc.esbuild);
    const build = () => buildPluginServer(dir, "1.0.0", tc);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await build();
    vi.advanceTimersByTime(30_000);
    const app = buildPluginApp(dir, "1.0.0", { ...tc });
    await compiler.started.promise;
    vi.advanceTimersByTime(60_000);
    expect(compiler.stops).toBe(0);
    await build();
    vi.advanceTimersByTime(60_000);
    expect(compiler.stops).toBe(0);
    compiler.finish.resolve();
    await expect(app).rejects.toThrow("app build failed");
    vi.advanceTimersByTime(59_999);
    expect(compiler.stops).toBe(0);
    vi.advanceTimersByTime(1);
    expect(compiler.stops).toBe(1);

    const { jsPath } = await build();
    expect(await readFile(jsPath, "utf8")).toContain("42");
    vi.advanceTimersByTime(60_000);
    expect(compiler.stops).toBe(2);
  } finally {
    vi.useRealTimers();
    await rm(dir, { recursive: true, force: true });
  }
});
