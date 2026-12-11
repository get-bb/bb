import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { createHostWatcher } from "@bb/host-watcher";
import { provisionWorkspace } from "@bb/host-workspace";
import { initRepo, makeTempDir } from "@bb/test-helpers";
import { describe, expect, it, vi } from "vitest";
import { WatchManager } from "./watch-manager.js";

const execFileAsync = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<void> {
  await execFileAsync("git", args, { cwd });
}

async function createRepoWithSubfolder(): Promise<string> {
  const repoPath = await initRepo(
    await fs.realpath(await makeTempDir("bb-watch-subfolder-")),
  );
  await fs.mkdir(path.join(repoPath, "app"));
  await fs.writeFile(path.join(repoPath, "app", "a.ts"), "one\n", "utf8");
  await git(repoPath, ["add", "."]);
  await git(repoPath, ["commit", "-q", "-m", "app"]);
  await fs.writeFile(path.join(repoPath, "app", "a.ts"), "two\n", "utf8");
  return repoPath;
}

describe.each([
  { label: "repository root", folder: "" },
  { label: "repository subfolder", folder: "app" },
])("WatchManager with an environment at the $label", ({ folder }) => {
  it("reports work status changes when only the Git index changes", async () => {
    const repoPath = await createRepoWithSubfolder();
    const workspacePath = path.join(repoPath, folder);
    const onWorkspaceStatusChanged = vi.fn();
    const manager = new WatchManager({
      hostWatcher: createHostWatcher(),
      provisionWorkspace,
      onWorkspaceStatusChanged,
    });
    await manager.replaceWatchSet({
      generation: 1,
      workspaceTargets: [
        {
          environmentId: "env-subfolder",
          workspaceContext: { workspacePath },
          mergeBaseBranch: null,
          extraFolderPaths: [],
        },
      ],
      threadStorageTargets: [],
    });
    try {
      await vi.waitFor(
        () => {
          expect(onWorkspaceStatusChanged).toHaveBeenCalled();
        },
        { timeout: 5_000 },
      );
      onWorkspaceStatusChanged.mockClear();

      let staged = false;
      await vi.waitFor(
        async () => {
          staged = !staged;
          await git(
            repoPath,
            staged ? ["add", "app/a.ts"] : ["reset", "-q", "--", "app/a.ts"],
          );
          expect(onWorkspaceStatusChanged).toHaveBeenCalledWith({
            changeKinds: ["work-status-changed"],
            environmentId: "env-subfolder",
          });
        },
        { interval: 250, timeout: 5_000 },
      );
    } finally {
      await manager.replaceWatchSet({
        generation: 2,
        workspaceTargets: [],
        threadStorageTargets: [],
      });
    }
  });
});
