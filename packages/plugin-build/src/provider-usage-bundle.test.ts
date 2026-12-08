import {
  cp,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { gzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { buildPluginApp } from "./build-plugin-app.js";
import { resolvePluginBuildToolchain } from "./toolchain.js";

const repositoryRoot = resolve(import.meta.dirname, "../../..");

it("shares host zod and lazy-loads settings in the Provider usage boot bundle", async () => {
  const pluginRoot = join(repositoryRoot, "plugins/provider-usage");
  const stageDir = await mkdtemp(join(tmpdir(), "bb-provider-usage-bundle-"));
  try {
    await cp(pluginRoot, stageDir, {
      recursive: true,
      filter: (entry) =>
        !["dist", "node_modules", ".turbo", ".bundled-runtime"].includes(
          relative(pluginRoot, entry).split(sep)[0] ?? "",
        ),
    });
    await symlink(
      join(pluginRoot, "node_modules"),
      join(stageDir, "node_modules"),
      "junction",
    );
    const tsconfig = JSON.parse(
      await readFile(join(pluginRoot, "tsconfig.json"), "utf8"),
    ) as { compilerOptions: Record<string, unknown> };
    tsconfig.compilerOptions.paths = {
      "@/components/ui/icon": [
        join(
          repositoryRoot,
          "packages/plugin-registry/flavors/components/ui/icon.tsx",
        ),
      ],
      "@/*": [join(repositoryRoot, "packages/shared-ui/src/*")],
    };
    await writeFile(
      join(stageDir, "tsconfig.json"),
      JSON.stringify(tsconfig, null, 2),
    );
    const toolchain = await resolvePluginBuildToolchain(stageDir);
    const result = await buildPluginApp(stageDir, "0.9.0-test", toolchain, {
      minify: true,
      hostProvidedZod: true,
    });
    const bundle = await readFile(result.jsPath);
    const meta = JSON.parse(await readFile(result.metaPath, "utf8")) as {
      runtimeSlots: string[];
    };
    expect(meta.runtimeSlots).toContain("zod");
    expect(bundle.toString("utf8")).not.toContain("ZodMini");
    expect(result.chunkPaths.length).toBeGreaterThan(0);
    expect(gzipSync(bundle).length).toBeLessThan(32 * 1024);
  } finally {
    await rm(stageDir, { recursive: true, force: true });
  }
});
