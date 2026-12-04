import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getInstalledPlugin,
  getPluginSettingsValues,
  getPluginSourceInstall,
  listPluginStateSnapshots,
  setPluginSettingsValues,
  upsertPluginSourceInstall,
  type DbConnection,
} from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import type { Logger } from "@bb/logger";
import { createAiServiceRegistry } from "../../../src/services/ai/ai-service-registry.js";
import type { PluginOfferSource } from "../../../src/services/plugins/plugin-list-plan.js";
import {
  createPluginService,
  type PluginService,
} from "../../../src/services/plugins/plugin-service.js";
import { createNoopTelemetryService } from "../../../src/services/system/telemetry.js";
import { testLogger } from "../../helpers/test-app.js";

const logger = testLogger as unknown as Logger;
const run = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<string> {
  return (await run("git", args, { cwd })).stdout.trim();
}

const STABLE_SERVER = (version: string) =>
  `export default function plugin(bb: any) { bb.log.info(${JSON.stringify(version)}); }`;

const CRASHING_SERVER = `export default function plugin(bb: any) {
  bb.background.service("unstable", { async start() {
    await (globalThis as any).__bbReconcileCrash;
  }});
}`;

interface Release {
  commit: string;
  integrity: string;
  version: string;
}

describe("plugin list reconciler with a git source", () => {
  let db: DbConnection;
  let workDir: string;
  let repo: string;
  let service: PluginService;
  let elapseWindows: (() => void)[];

  async function commitNotes(
    version: string,
    server = STABLE_SERVER(version),
  ): Promise<Release> {
    const dir = join(repo, "plugins", "notes");
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name: "bb-plugin-notes",
        version,
        bb: {
          name: "Notes",
          description: "Reconciler fixture.",
          branding: { icon: "Zap" },
          server: "./server.ts",
        },
      }),
    );
    await writeFile(join(dir, "server.ts"), server);
    return commitAll(version);
  }

  async function commitAll(message: string): Promise<Release> {
    await git(repo, ["add", "-A"]);
    await git(repo, ["commit", "-qm", message, "--allow-empty"]);
    const commit = await git(repo, ["rev-parse", "HEAD"]);
    const version = JSON.parse(
      await git(repo, ["show", `${commit}:plugins/notes/package.json`]),
    ) as { version: string };
    return {
      commit,
      integrity: await git(repo, ["rev-parse", `${commit}:plugins/notes`]),
      version: version.version,
    };
  }

  function source(
    release: Release | null,
    overrides: { install?: "automatic" | "manual"; enabled?: boolean } = {},
  ): PluginOfferSource {
    return {
      id: "acme",
      displayName: "Acme",
      offers:
        release === null
          ? []
          : [
              {
                pluginId: "notes",
                install: overrides.install ?? "automatic",
                enabled: overrides.enabled ?? true,
                release: {
                  kind: "git",
                  url: repo,
                  subdirectory: "plugins/notes",
                  commit: release.commit,
                  version: release.version,
                  integrity: release.integrity,
                },
              },
            ],
      retirements: [],
    };
  }

  function notes() {
    return service.list().find((plugin) => plugin.id === "notes");
  }

  beforeEach(async () => {
    db = createMigratedConnection();
    workDir = await mkdtemp(join(tmpdir(), "bb-plugin-list-"));
    repo = join(workDir, "repo");
    await mkdir(repo, { recursive: true });
    await git(repo, ["init", "-q", "-b", "main"]);
    await git(repo, ["config", "user.email", "test@example.com"]);
    await git(repo, ["config", "user.name", "Test"]);
    elapseWindows = [];
    service = createPluginService({
      bundledPlugins: [],
      aiServices: createAiServiceRegistry(),
      telemetry: createNoopTelemetryService(),
      db,
      hub: {
        getDaemonSessionIdForHost: () => null,
        notifyPluginChanged: () => {},
        onWatchedTargets: () => () => {},
        notifyPluginSignal: () => 0,
        notifySystem: () => {},
      },
      logger,
      dataDir: join(workDir, "data"),
      appVersion: "1.0.0",
      loadTimeoutMs: 2000,
      stabilizationWindowMs: 30_000,
      serviceRestartBaseMs: 1000,
      scheduleStabilizationWindow: (_durationMs, onElapsed) => {
        elapseWindows.push(onElapsed);
        return () => {};
      },
    });
    await service.start();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await service.stop();
    db.$client.close();
    await rm(workDir, { recursive: true, force: true });
  });

  it("installs the offered release and moves forward and back by integrity, keeping settings", async () => {
    const first = await commitNotes("0.1.0");

    await expect(
      service.reconcilePluginList([source(first)]),
    ).resolves.toMatchObject([
      { pluginId: "notes", sourceId: "acme", action: "install", problem: null },
    ]);
    expect(notes()).toMatchObject({
      version: "0.1.0",
      status: "running",
      offeredBy: {
        sourceId: "acme",
        sourceName: "Acme",
        installedBy: "source",
      },
    });
    expect(getPluginSourceInstall(db, "notes")).toMatchObject({
      releaseIntegrity: first.integrity,
    });
    setPluginSettingsValues(db, "notes", { channel: JSON.stringify("mine") });

    const second = await commitNotes("0.2.0");
    await service.reconcilePluginList([source(second)]);
    expect(getInstalledPlugin(db, "notes")).toMatchObject({
      version: "0.2.0",
      gitResolvedCommit: second.commit,
    });

    await git(repo, ["checkout", first.commit, "--", "plugins/notes"]);
    const reverted = await commitAll("revert notes");
    expect(reverted.integrity).toBe(first.integrity);
    await service.reconcilePluginList([source(reverted)]);
    expect(getInstalledPlugin(db, "notes")).toMatchObject({
      version: "0.1.0",
      gitResolvedCommit: reverted.commit,
    });
    expect(notes()).toMatchObject({ status: "running" });
    expect(getPluginSettingsValues(db, "notes")).toEqual({
      channel: JSON.stringify("mine"),
    });

    await writeFile(join(repo, "README.md"), "unrelated\n");
    const unrelated = await commitAll("readme");
    await expect(
      service.reconcilePluginList([source(unrelated)]),
    ).resolves.toEqual([]);
    expect(getInstalledPlugin(db, "notes")?.gitResolvedCommit).toBe(
      reverted.commit,
    );
  }, 60_000);

  it("keeps the user's removal and on/off choice, and uninstalls what the source stops offering", async () => {
    const first = await commitNotes("0.1.0");
    await expect(
      service.reconcilePluginList([source(first, { install: "manual" })]),
    ).resolves.toEqual([]);
    expect(notes()).toBeUndefined();

    await service.reconcilePluginList([source(first)]);
    await service.setEnabled("notes", false);
    await service.reconcilePluginList([source(first, { enabled: true })]);
    expect(notes()).toMatchObject({ enabled: false, status: "disabled" });

    await service.remove("notes");
    await expect(
      service.reconcilePluginList([source(first)]),
    ).resolves.toMatchObject([
      {
        pluginId: "notes",
        action: "skipped",
        detail: expect.stringContaining("you removed it"),
      },
    ]);
    expect(notes()).toBeUndefined();

    await service.install(`git:${repo}@${first.commit}`, {
      kind: "subdirectory",
      path: "plugins/notes",
    });
    expect(notes()).toMatchObject({ offeredBy: null });
    await service.remove("notes");

    await service.reconcilePluginList([source(first)]);
    expect(notes()).toBeUndefined();
  }, 60_000);

  it("uninstalls a plugin the source installed once it stops offering it", async () => {
    const first = await commitNotes("0.1.0");
    await service.reconcilePluginList([source(first)]);
    expect(notes()).toBeDefined();

    await expect(
      service.reconcilePluginList([source(null)]),
    ).resolves.toMatchObject([{ pluginId: "notes", action: "withdraw" }]);
    expect(notes()).toBeUndefined();
    expect(getPluginSourceInstall(db, "notes")).toBeUndefined();
  }, 60_000);

  it("keeps a plugin the user installed from a source after the source stops offering it", async () => {
    const first = await commitNotes("0.1.0");
    await service.install(`git:${repo}@${first.commit}`, {
      kind: "subdirectory",
      path: "plugins/notes",
    });
    upsertPluginSourceInstall(db, {
      pluginId: "notes",
      sourceId: "acme",
      sourceName: "Acme",
      installedBy: "user",
      releaseIntegrity: first.integrity,
      releaseCommit: first.commit,
      updatedAt: 1,
    });

    await expect(
      service.reconcilePluginList([source(null)]),
    ).resolves.toMatchObject([{ pluginId: "notes", action: "withdraw" }]);
    expect(notes()).toMatchObject({ status: "running", offeredBy: null });
    expect(getPluginSourceInstall(db, "notes")).toBeUndefined();
  }, 60_000);

  it("returns from a release change without waiting for the crash window, and rolls a crash back in the background", async () => {
    const first = await commitNotes("0.1.0");
    await service.reconcilePluginList([source(first)]);
    let crash!: (error: Error) => void;
    vi.stubGlobal(
      "__bbReconcileCrash",
      new Promise<void>((_resolve, reject) => {
        crash = reject;
      }),
    );
    const unstable = await commitNotes("0.2.0", CRASHING_SERVER);

    await expect(
      service.reconcilePluginList([source(unstable)]),
    ).resolves.toMatchObject([
      { pluginId: "notes", action: "change-release", problem: null },
    ]);
    expect(elapseWindows).toHaveLength(1);
    expect(getInstalledPlugin(db, "notes")).toMatchObject({
      gitResolvedCommit: unstable.commit,
    });

    crash(new Error("service exploded"));
    await vi.waitFor(() =>
      expect(getInstalledPlugin(db, "notes")).toMatchObject({
        gitResolvedCommit: first.commit,
        lastFailureVersion: unstable.commit,
      }),
    );
    await vi.waitFor(() =>
      expect(notes()).toMatchObject({ status: "running" }),
    );

    await expect(
      service.reconcilePluginList([source(unstable)]),
    ).resolves.toMatchObject([
      {
        pluginId: "notes",
        action: "skipped",
        detail: expect.stringContaining("failed to start and was rolled back"),
      },
    ]);
  }, 60_000);

  it("keeps a release that survives the crash window and drops its rollback snapshot", async () => {
    const first = await commitNotes("0.1.0");
    await service.reconcilePluginList([source(first)]);
    const second = await commitNotes("0.2.0");
    await service.reconcilePluginList([source(second)]);
    expect(listPluginStateSnapshots(db, "notes")).toHaveLength(1);

    for (const elapse of elapseWindows.splice(0)) elapse();
    await vi.waitFor(() =>
      expect(listPluginStateSnapshots(db, "notes")).toHaveLength(0),
    );
    expect(getInstalledPlugin(db, "notes")).toMatchObject({
      gitResolvedCommit: second.commit,
      lastFailureVersion: null,
    });
  }, 60_000);
});
