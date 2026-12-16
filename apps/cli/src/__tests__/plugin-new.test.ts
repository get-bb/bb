import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLUGIN_SDK_VERSION } from "@bb/domain";
import { RESERVED_BB_CLI_COMMANDS } from "@bb/domain/plugin-cli";
import { hostToolchain } from "@bb/process-utils";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  registerPluginCommands,
  resolveNewPluginTarget,
} from "../commands/plugin.js";
import { installFakeNpm } from "./helpers/fake-npm.js";

describe("resolveNewPluginTarget", () => {
  it.each([
    "Hello",
    "bb-plugin-",
    "@acme/hello",
    "@acme/bb-plugin-Hello",
    "@acme/team/bb-plugin-hello",
  ])("rejects %s", (name) => {
    expect(resolveNewPluginTarget(name)).toBeNull();
  });

  it.each(RESERVED_BB_CLI_COMMANDS)("rejects reserved id %s", (id) => {
    expect(resolveNewPluginTarget(id)).toBeNull();
    expect(resolveNewPluginTarget(`bb-plugin-${id}`)).toBeNull();
    expect(resolveNewPluginTarget(`@acme/bb-plugin-${id}`)).toBeNull();
  });
});

describe("bb plugin new dependency install", () => {
  const originalCwd = process.cwd();
  let workDir: string;
  let logged: string[];
  let warned: string[];

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), "bb-plugin-new-"));
    process.chdir(workDir);
    await installFakeNpm(workDir);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("BB_THREAD_ID", "");
    logged = [];
    warned = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown) => {
      logged.push(String(line));
    });
    vi.spyOn(console, "warn").mockImplementation((line: unknown) => {
      warned.push(String(line));
    });
  });

  afterEach(async () => {
    process.chdir(originalCwd);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await rm(workDir, { recursive: true, force: true });
  });

  async function runPluginNew(args: string[]): Promise<void> {
    const program = new Command();
    program.exitOverride();
    registerPluginCommands(program, () => "http://localhost");
    await program.parseAsync(["node", "bb", "plugin", "new", ...args]);
  }

  async function isInstalled(
    directoryName: string,
    packageName: string,
  ): Promise<boolean> {
    return stat(join(workDir, directoryName, "node_modules", packageName))
      .then(() => true)
      .catch(() => false);
  }

  it("installs the packages the plugin needs to build under NODE_ENV=production", async () => {
    await runPluginNew(["prod-env"]);

    expect(await isInstalled("bb-plugin-prod-env", "zod")).toBe(true);
    expect(await isInstalled("bb-plugin-prod-env", "typescript")).toBe(true);
    expect(await isInstalled("bb-plugin-prod-env", "clsx")).toBe(true);
    expect(warned).toEqual([]);
    expect(logged).toContain("Installed dependencies (npm install).");
    expect(logged).not.toContain("  npm install --include=dev");
  });

  it("opts in to Next with an SDK pin that survives production installs", async () => {
    await runPluginNew(["extras", "--next"]);
    const dir = join(workDir, "bb-plugin-extras");
    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
    expect(pkg.dependencies["@get-bb/plugin-sdk"]).toBe(PLUGIN_SDK_VERSION);
    expect(pkg.devDependencies["@get-bb/plugin-sdk"]).toBeUndefined();
    expect(pkg.dependencies.valibot).toBeDefined();
    expect(pkg.dependencies.zod).toBeUndefined();
    expect(await readFile(join(dir, "server.ts"), "utf8")).toContain(
      "definePlugin({ inject, apply })",
    );
    const app = await readFile(join(dir, "app.tsx"), "utf8");
    expect(app).toContain('runtime: "app"');
    expect(app).toContain("useObserve(todos.list())");
    const server = await readFile(join(dir, "server.ts"), "utf8");
    expect(server).toContain("items.set(");
    expect(server).not.toContain("ctx.invalidate");
    expect(app).not.toMatch(/legacy|useRealtime|refetch/);
    expect(await readFile(join(dir, "todos.ts"), "utf8")).toContain(
      'defineService("extras:todos"',
    );
    expect(await readFile(join(dir, "README.md"), "utf8")).toContain(
      "extras:extras",
    );
  });

  it("leaves the private services starter offline and separate from --next", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await runPluginNew(["@acme/bb-plugin-hello", "--services"]);
    expect(fetch).not.toHaveBeenCalled();
    expect(await isInstalled("bb-plugin-hello", "@get-bb/plugin")).toBe(false);
    const root = join(workDir, "bb-plugin-hello");
    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    expect(pkg).toMatchObject({
      name: "@acme/bb-plugin-hello",
      private: true,
      scripts: {
        build: "npm run declarations && bb plugin build --services",
        test: "tsc -p . && node --test provider.test.mjs",
      },
      dependencies: { "@get-bb/plugin": "0.0.0-next.0" },
    });
    expect(pkg.dependencies["@get-bb/plugin-sdk"]).toBeUndefined();
    expect(await readFile(join(root, "services.ts"), "utf8")).toContain(
      '"example/hello"',
    );
    expect(logged.join(" ")).toContain("Dependencies were not installed");
    await expect(
      runPluginNew(["both", "--services", "--next"]),
    ).rejects.toThrow(/cannot be used|conflicts/i);
  });

  it("accepts a tree npm hoisted to a workspace root", async () => {
    await writeFile(
      join(workDir, "package.json"),
      JSON.stringify({ name: "host", private: true, workspaces: ["*"] }),
    );
    vi.stubEnv("BB_TEST_NPM_HOIST_TO", workDir);

    await runPluginNew(["hoisted"]);

    expect(await isInstalled("bb-plugin-hoisted", "zod")).toBe(false);
    expect(warned).toEqual([]);
    expect(logged).toContain("Installed dependencies (npm install).");
  });

  it("does not report success when npm exits 0 without installing the tree", async () => {
    vi.stubEnv("BB_TEST_NPM_ALWAYS_OMIT_DEV", "1");

    await runPluginNew(["silent-omit"]);

    expect(await isInstalled("bb-plugin-silent-omit", "typescript")).toBe(
      false,
    );
    expect(logged).not.toContain("Installed dependencies (npm install).");
    expect(warned.join("\n")).toMatch(
      /npm install reported success but .*\btypescript\b.* missing from node_modules/,
    );
    expect(logged).toContain("  npm install --include=dev");
  });

  it("pins the scaffold to this bb's SDK version", async () => {
    await runPluginNew(["pinned"]);

    const manifest: { devDependencies: Record<string, string> } = JSON.parse(
      await readFile(join(workDir, "bb-plugin-pinned", "package.json"), "utf8"),
    );
    expect(manifest.devDependencies["@get-bb/plugin-sdk"]).toBe(
      PLUGIN_SDK_VERSION,
    );
    expect(await isInstalled("bb-plugin-pinned", "@get-bb/plugin-sdk")).toBe(
      true,
    );
    expect(warned).toEqual([]);
  });

  it("warns, without failing, when this bb's SDK version is not on npm yet", async () => {
    vi.stubEnv("BB_TEST_NPM_VIEW", "missing");

    await runPluginNew(["unpublished"]);

    expect(logged).toContain(
      "Created bb-plugin-unpublished/ (bb-plugin-unpublished).",
    );
    const warnings = warned.join("\n");
    expect(warnings).toContain(
      `@get-bb/plugin-sdk ${PLUGIN_SDK_VERSION} — this bb's SDK version — was not found on npm`,
    );
    expect(warnings).toContain("npm pack");
  });

  it("treats a 404 for the package itself as a positive miss", async () => {
    vi.stubEnv("BB_TEST_NPM_VIEW", "e404");

    await runPluginNew(["missing-package"]);

    expect(warned.join("\n")).toContain(
      `@get-bb/plugin-sdk ${PLUGIN_SDK_VERSION} — this bb's SDK version — was not found on npm`,
    );
  });

  it("warns rather than failing when the registry cannot be reached", async () => {
    vi.stubEnv("BB_TEST_NPM_VIEW", "error");

    await runPluginNew(["offline"]);

    expect(logged).toContain("Created bb-plugin-offline/ (bb-plugin-offline).");
    expect(warned.join("\n")).toContain("could not reach the npm registry");
    expect(warned.join("\n")).not.toContain("was not found on npm");
  });

  it("passes npm's own reason through when the install fails", async () => {
    vi.stubEnv("BB_TEST_NPM_INSTALL", "fail");

    await runPluginNew(["npm-broken"]);

    const warnings = warned.join("\n");
    expect(warnings).toContain("Could not run npm install");
    expect(warnings).toContain("npm error code EPERM");
    expect(warnings).toContain("Your cache folder contains root-owned files");
  });

  it("keeps stderr details when a failed install also writes stdout", async () => {
    vi.stubEnv("BB_TEST_NPM_INSTALL", "fail-noisy-stdout");

    await runPluginNew(["npm-noisy"]);

    const warnings = warned.join("\n");
    expect(warnings).toContain("npm error code EPERM");
    expect(warnings).not.toContain("progress line");
  });

  it("stays silent and succeeds when the bb server is unreachable", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("fetch failed"))),
    );

    await runPluginNew(["untracked"]);

    expect(logged).toContain(
      "Created bb-plugin-untracked/ (bb-plugin-untracked).",
    );
    expect(warned).toEqual([]);
    expect(errors).not.toHaveBeenCalled();
  });

  it("gives up on a bb server that never answers", async () => {
    let aborted = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              aborted = true;
              reject(init.signal?.reason);
            });
          }),
      ),
    );

    await runPluginNew(["stalled"]);

    expect(aborted).toBe(true);
    expect(logged).toContain("  bb plugin install .");
    expect(warned).toEqual([]);
  }, 10_000);

  it("falls back to the manual step when npm is not on PATH", async () => {
    const command = hostToolchain.command.bind(hostToolchain);
    vi.spyOn(hostToolchain, "command").mockImplementation(
      (name, args, options) => {
        const launch = command(name, args, options);
        return name === "npm"
          ? { ...launch, command: join(workDir, "empty-bin", "npm") }
          : launch;
      },
    );

    await runPluginNew(["no-npm"]);

    expect(warned.join("\n")).toContain("Could not run npm install");
    expect(logged).toContain("  npm install --include=dev");
    expect(warned.join("\n")).toContain("could not reach the npm registry");
    expect(warned.join("\n")).not.toContain("was not found on npm");
  });
});
