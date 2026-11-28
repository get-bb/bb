import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { afterEach, describe, expect, it } from "vitest";
import { createPersonalWorkspaceHostEntry } from "./host.js";

const temporaryRoots: string[] = [];

async function createDataDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "bb-personal-workspace-plugin-"));
  temporaryRoots.push(root);
  return join(root, "plugin-data");
}

function createHarness(dataDir: string) {
  return experimental_createHostEntryHarness(
    createPersonalWorkspaceHostEntry(),
    {
      experimental_paths: { dataDir, tempDir: join(dataDir, "tmp") },
    },
  );
}

async function makeWritableRecursive(target: string): Promise<void> {
  const entry = await lstat(target).catch(() => null);
  if (entry === null || entry.isSymbolicLink()) return;
  await chmod(target, entry.mode | 0o700).catch(() => undefined);
  if (!entry.isDirectory()) return;
  for (const name of await readdir(target).catch(() => [])) {
    await makeWritableRecursive(join(target, name));
  }
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map(async (root) => {
      await makeWritableRecursive(root);
      await rm(root, { recursive: true, force: true });
    }),
  );
});

describe("personal workspace host entry", () => {
  it("kills processes still running inside a workspace before removing it", async ({
    skip,
  }) => {
    skip(
      process.platform === "win32",
      "killProcessesWithCwdUnder does not enumerate process working directories on Windows",
    );
    const dataDir = await createDataDir();
    const harness = createHarness(dataDir);
    const created = await harness.experimental_call("createWorkspace", {
      pathKey: "thr_busy",
    });
    const child = spawn(
      process.execPath,
      ["-e", "setTimeout(() => {}, 300_000)"],
      {
        cwd: created.path,
        detached: true,
        stdio: "ignore",
      },
    );
    child.unref();

    try {
      const removed = await harness.experimental_call("removeWorkspace", {
        pathKey: "thr_busy",
        path: created.path,
      });

      expect(removed).toEqual({ removed: true });
      expect(existsSync(created.path)).toBe(false);
      if (child.exitCode === null && child.signalCode === null) {
        await once(child, "exit");
      }
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("creates a thread's workspace under the plugin data dir and removes it with its contents", async () => {
    const dataDir = await createDataDir();
    const harness = createHarness(dataDir);

    const created = await harness.experimental_call("createWorkspace", {
      pathKey: "thr_a",
    });
    expect(created.path).toBe(join(dataDir, "workspaces", "thr_a"));
    expect(existsSync(created.path)).toBe(true);
    await writeFile(join(created.path, "notes.md"), "hello\n");

    expect(
      await harness.experimental_call("createWorkspace", { pathKey: "thr_a" }),
    ).toEqual(created);
    expect(existsSync(join(created.path, "notes.md"))).toBe(true);

    expect(
      await harness.experimental_call("removeWorkspace", {
        pathKey: "thr_a",
        path: created.path,
      }),
    ).toEqual({ removed: true });
    expect(existsSync(created.path)).toBe(false);
    expect(
      await harness.experimental_call("removeWorkspace", {
        pathKey: "thr_a",
        path: created.path,
      }),
    ).toEqual({ removed: false });
  });

  it("removes a workspace core made, so a migrated environment can retire", async () => {
    const dataDir = await createDataDir();
    const harness = createHarness(dataDir);
    const legacyPath = join(
      dataDir,
      "..",
      "personal-workspaces",
      "env_migrated",
    );
    await mkdir(legacyPath, { recursive: true });
    await writeFile(join(legacyPath, "notes.md"), "hello\n");

    expect(
      await harness.experimental_call("removeWorkspace", {
        pathKey: "env_migrated",
        path: legacyPath,
      }),
    ).toEqual({ removed: true });
    expect(existsSync(legacyPath)).toBe(false);
  });

  it("finds an interrupted workspace from its path key when the path is unknown", async () => {
    const dataDir = await createDataDir();
    const harness = createHarness(dataDir);
    const created = await harness.experimental_call("createWorkspace", {
      pathKey: "thr_interrupted",
    });

    expect(
      await harness.experimental_call("removeWorkspace", {
        pathKey: "thr_interrupted",
        path: null,
      }),
    ).toEqual({ removed: true });
    expect(existsSync(created.path)).toBe(false);
  });

  it("refuses a path outside the personal workspace roots", async () => {
    const dataDir = await createDataDir();
    const harness = createHarness(dataDir);
    const outside = join(dataDir, "..", "checkouts", "bb");

    await expect(
      harness.experimental_call("removeWorkspace", {
        pathKey: "outside",
        path: outside,
      }),
    ).rejects.toThrow(/outside the personal workspace roots/);
    await expect(
      harness.experimental_call("createWorkspace", { pathKey: "../escape" }),
    ).rejects.toThrow(/single path segment/);
  });

  it("removes a workspace containing read-only directories and files without modifying symlink targets outside it", async ({
    skip,
  }) => {
    skip(
      process.platform === "win32",
      "POSIX directory mode bits do not enforce unlink permissions on Windows",
    );
    const dataDir = await createDataDir();
    const harness = createHarness(dataDir);
    const created = await harness.experimental_call("createWorkspace", {
      pathKey: "thr_readonly",
    });
    const outside = join(dataDir, "..", "outside-readonly");
    await mkdir(outside, { recursive: true });
    await chmod(outside, 0o555);
    const outsideMode = (await stat(outside)).mode;

    const modCacheDir = join(
      created.path,
      ".module-cache",
      "pkg",
      "mod",
      "example.com@v1.0.0",
    );
    const modFile = join(modCacheDir, "go.mod");
    await mkdir(modCacheDir, { recursive: true });
    await writeFile(modFile, "module example.com\n");
    await symlink(outside, join(modCacheDir, "external-link"));
    await chmod(modFile, 0o444);
    await chmod(modCacheDir, 0o555);
    await chmod(join(created.path, ".module-cache", "pkg", "mod"), 0o555);

    const removed = await harness.experimental_call("removeWorkspace", {
      pathKey: "thr_readonly",
      path: created.path,
    });

    expect(removed).toEqual({ removed: true });
    expect(existsSync(created.path)).toBe(false);
    expect((await stat(outside)).mode).toBe(outsideMode);
  });
});
