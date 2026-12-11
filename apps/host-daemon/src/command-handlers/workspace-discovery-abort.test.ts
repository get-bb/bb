import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDeferredPromise } from "@bb/test-helpers";
import { afterEach, expect, it, vi } from "vitest";
import * as workspaceGit from "bb-environment-provider-host/workspace-git";
import {
  listWorkspacePathCandidates,
  listWorkspacePaths,
} from "./file-list.js";
import { listHostFiles, listHostPaths } from "./host-files.js";

const roots: string[] = [];

async function createRoot() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bb-discovery-abort-"));
  roots.push(root);
  return root;
}

function listingOptions() {
  return {
    followRootSymlink: false,
    includeHidden: false,
    respectGitIgnore: false,
    excludeNames: [],
    limit: 20,
  };
}

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(
    roots
      .splice(0)
      .map((root) => fs.rm(root, { recursive: true, force: true })),
  );
});

it("does not inspect the root for an already cancelled file query", async () => {
  const root = await createRoot();
  const lstat = vi.spyOn(fs, "lstat");

  await expect(
    listHostFiles(
      {
        ...listingOptions(),
        type: "host.list_files",
        path: root,
        query: "readme",
      },
      AbortSignal.abort(),
    ),
  ).rejects.toMatchObject({ code: "cancelled" });

  expect(lstat).not.toHaveBeenCalled();
});

it("does not descend further when cancellation arrives during a directory read", async () => {
  const root = await createRoot();
  await fs.mkdir(path.join(root, "docs", "archive"), { recursive: true });
  const controller = new AbortController();
  const readDirectory = fs.readdir;
  const readNames: string[] = [];
  vi.spyOn(fs, "readdir").mockImplementation(async (dir, options) => {
    const name = path.basename(String(dir));
    readNames.push(name);
    const entries = await readDirectory(dir, options);
    if (name === "docs") controller.abort();
    return entries;
  });

  await expect(
    listHostPaths(
      {
        ...listingOptions(),
        type: "host.list_paths",
        rootPaths: [root],
        includeFiles: true,
        includeDirectories: true,
      },
      controller.signal,
    ),
  ).rejects.toMatchObject({ code: "cancelled" });

  expect(readNames).toEqual([path.basename(root), "docs"]);
});

function discoveryArgs(root: string) {
  return {
    ...listingOptions(),
    root,
    includeFiles: true,
    includeDirectories: false,
  };
}

function pauseNextDirectoryRead() {
  const started = createDeferredPromise<void>();
  const resume = createDeferredPromise<void>();
  const readDirectory = fs.readdir;
  const readdir = vi
    .spyOn(fs, "readdir")
    .mockImplementationOnce(async (dir, options) => {
      started.resolve();
      await resume.promise;
      return readDirectory(dir, options);
    });
  return { readdir, started: started.promise, resume: resume.resolve };
}

it("rejects only the cancelled caller if another query shares the walk", async () => {
  const root = await createRoot();
  await fs.writeFile(path.join(root, "notes.md"), "fixture");
  const args = discoveryArgs(root);
  const controller = new AbortController();
  const survivor = new AbortController();
  const addListener = vi.spyOn(survivor.signal, "addEventListener");
  const removeListener = vi.spyOn(survivor.signal, "removeEventListener");
  const walk = pauseNextDirectoryRead();

  const first = listWorkspacePaths(args, controller.signal);
  const second = listWorkspacePaths(args, survivor.signal);
  try {
    await walk.started;
    controller.abort();
    await expect(first).rejects.toMatchObject({ code: "cancelled" });
    expect(walk.readdir).toHaveBeenCalledTimes(1);
  } finally {
    walk.resume();
    await Promise.allSettled([first, second]);
  }

  await expect(second).resolves.toMatchObject([{ path: "notes.md" }]);
  expect(removeListener).toHaveBeenCalledWith(
    "abort",
    addListener.mock.calls[0]?.[1],
  );
});

it("starts a fresh walk when the last caller cancels during a read", async () => {
  const root = await createRoot();
  await fs.mkdir(path.join(root, "child"));
  const args = discoveryArgs(root);
  const controller = new AbortController();
  const walk = pauseNextDirectoryRead();
  const abandoned = listWorkspacePaths(args, controller.signal);

  try {
    await walk.started;
    controller.abort();
    const fresh = listWorkspacePaths(args);
    await expect(abandoned).rejects.toMatchObject({ code: "cancelled" });
    await expect(fresh).resolves.toEqual([]);
    expect(
      walk.readdir.mock.calls.map(([dir]) => path.basename(String(dir))),
    ).toEqual([path.basename(root), path.basename(root), "child"]);
  } finally {
    walk.resume();
    await Promise.allSettled([abandoned]);
  }
});

it("keeps a stale-cache refresh alive when a waiting query cancels", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const root = await createRoot();
  await fs.writeFile(path.join(root, "cached.txt"), "");
  const args = discoveryArgs(root);
  const seed = listWorkspacePaths(args);
  vi.setSystemTime(Date.now() + 1_000);
  await seed;
  await fs.writeFile(path.join(root, "new.txt"), "");

  const walk = pauseNextDirectoryRead();
  const controller = new AbortController();
  try {
    vi.setSystemTime(Date.now() + 2_000);
    await expect(listWorkspacePaths(args)).resolves.toMatchObject([
      { path: "cached.txt" },
    ]);
    await walk.started;
    vi.setSystemTime(Date.now() + 30_000);
    const query = listWorkspacePaths(args, controller.signal);
    controller.abort();
    await expect(query).rejects.toMatchObject({ code: "cancelled" });
    const refresh = listWorkspacePaths(args);
    expect(walk.readdir).toHaveBeenCalledTimes(1);

    walk.resume();
    const paths = (await refresh).map((entry) => entry.path).sort();
    expect(paths).toEqual(["cached.txt", "new.txt"]);
  } finally {
    walk.resume();
  }
});

it.each(["repo detection", "ignore lookup"])(
  "passes the abort signal to Git during %s",
  async (phase) => {
    const root = await createRoot();
    const controller = new AbortController();
    const cancelledByGit = () => {
      controller.abort();
      throw new workspaceGit.WorkspaceError(
        "provision_cancelled",
        "Git cancelled",
      );
    };
    const detect = vi
      .spyOn(workspaceGit, "detectGitRepo")
      .mockImplementation(async () =>
        phase === "repo detection" ? cancelledByGit() : true,
      );
    const git = vi
      .spyOn(workspaceGit, "runGit")
      .mockImplementation(async () => cancelledByGit());
    const readdir = vi.spyOn(fs, "readdir");

    await expect(
      listWorkspacePathCandidates(
        { ...discoveryArgs(root), respectGitIgnore: true },
        controller.signal,
      ),
    ).rejects.toMatchObject({
      code: "cancelled",
      message: "Path search was cancelled",
    });
    expect(detect).toHaveBeenCalledWith(
      root,
      expect.objectContaining({ signal: controller.signal }),
    );
    if (phase === "repo detection") {
      expect(git).not.toHaveBeenCalled();
    } else {
      expect(git).toHaveBeenCalledWith(
        expect.arrayContaining(["ls-files"]),
        expect.objectContaining({ signal: controller.signal }),
      );
    }
    expect(readdir).not.toHaveBeenCalled();
  },
);
