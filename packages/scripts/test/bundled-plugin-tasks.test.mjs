import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BUNDLED_PLUGINS } from "../../../apps/server/src/services/plugins/builtin-registry.ts";

const root = resolve(import.meta.dirname, "../../..");
const turboSource = readFileSync(resolve(root, "turbo.json"), "utf8");
const turbo = JSON.parse(turboSource.replace(/^\s*\/\/.*$/gm, ""));

describe("bundled plugin task graph", () => {
  it("prepares every registered plugin before assembly with separate output ownership", () => {
    const expected = BUNDLED_PLUGINS.map(({ name }) => {
      const manifest = JSON.parse(
        readFileSync(resolve(root, "plugins", name, "package.json"), "utf8"),
      );
      expect(manifest.scripts["prepare:bundled"]).toBe(
        "bb-plugin-build prepare-bundled",
      );
      expect(manifest.devDependencies["@bb/plugin-build"]).toBe("workspace:*");
      return manifest.name;
    });
    const bundle = JSON.parse(
      readFileSync(
        resolve(root, "packages/bundled-plugins/package.json"),
        "utf8",
      ),
    );
    expect(Object.keys(bundle.dependencies).sort()).toEqual(expected.sort());
    const assembly = turbo.tasks["@bb/bundled-plugins#build"];
    expect(assembly.dependsOn).toEqual([
      "^prepare:bundled",
      "@bb/server#generate:bb-official-marketplace",
    ]);
    expect(assembly.outputs).toEqual(["dist/**"]);
    const plugin = turbo.tasks["prepare:bundled"];
    expect(plugin.outputs).toEqual([".bundled-runtime/**"]);
    expect(plugin.dependsOn).toEqual(["topo", "^build"]);
    expect(plugin.inputs).toContain("!.bundled-runtime/**");
    expect(plugin.inputs).toContain("!dist/**");
    expect(
      plugin.inputs.some((input) => input.includes("$TURBO_ROOT$/plugins/")),
    ).toBe(false);
  });

  it("keeps @bb/server#build inputs free of generated bb-guide API index files", () => {
    const serverBuild = turbo.tasks["@bb/server#build"];
    expect(serverBuild.dependsOn).toContain(
      "bb-plugin-bb-guide#generate:api-index",
    );
    expect(serverBuild.inputs).toContain(
      "!$TURBO_ROOT$/plugins/bb-guide/skills/bb-plugin-authoring/references/*-api-index.md",
    );
  });

  it("relies on Turbo task dependencies instead of nested builds in desktop package scripts", () => {
    const desktopManifest = JSON.parse(
      readFileSync(resolve(root, "apps/desktop/package.json"), "utf8"),
    );
    for (const scriptName of ["package", "package:linux", "package:win"]) {
      const task = turbo.tasks[`@bb/desktop#${scriptName}`];
      expect(task.dependsOn).toEqual(["bb-app#build", "@bb/desktop#build"]);
      const script = desktopManifest.scripts[scriptName];
      expect(script).not.toContain("prepare-runtime");
      expect(script).not.toContain("pnpm run build");
    }
    expect(turbo.tasks["@bb/desktop#start"].dependsOn).toEqual([
      "bb-app#build",
      "@bb/desktop#build",
    ]);
  });
});
