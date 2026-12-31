import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { inspectWorkspaceProcesses } from "./workspace-processes.js";

it.skipIf(process.platform !== "win32")(
  "blocks recovery for a nested cwd and a mapped file until their owners exit",
  async ({ onTestFinished }) => {
    const root = await mkdtemp(path.join(tmpdir(), "bb-inspection-"));
    const workspace = path.join(root, "project [1] ' тест");
    const nested = path.join(workspace, "sub");
    const sibling = workspace + "-other";
    const file = path.join(nested, "mapped.bin");
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    await mkdir(nested, { recursive: true });
    await mkdir(sibling);
    await writeFile(file, "X");

    const inside = spawn(process.execPath, ["-e", "process.stdin.resume()"], {
      cwd: nested,
    });
    const mapped = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `$ErrorActionPreference = 'Stop'
         $map = [IO.MemoryMappedFiles.MemoryMappedFile]::CreateFromFile($env:TEST_FILE)
         $view = $map.CreateViewAccessor()
         $map.Dispose()
         [Console]::WriteLine($view.ReadByte(0))
         [Console]::ReadLine() | Out-Null
         $view.Dispose()`,
      ],
      { cwd: sibling, env: { ...process.env, TEST_FILE: file } },
    );
    const children = [inside, mapped];
    const stop = async () => {
      await Promise.all(
        children.map(async (child) => {
          if (child.exitCode !== null || child.signalCode !== null) return;
          const exited = once(child, "exit");
          child.kill();
          await exited;
        }),
      );
    };
    onTestFinished(stop);
    const [ready] = await once(mapped.stdout, "data");
    expect(Number(String(ready).trim())).toBe("X".charCodeAt(0));
    const inspection = await inspectWorkspaceProcesses(workspace);
    expect(inspection.supported).toBe(true);
    expect(inspection.pids).toContain(inside.pid);
    expect(inspection.pids).toContain(mapped.pid);
    await stop();
    const clear = { supported: true, pids: [], unreadablePids: [] };
    expect(await inspectWorkspaceProcesses(workspace)).toEqual(clear);
    await rm(nested, { recursive: true });
    expect(await inspectWorkspaceProcesses(workspace)).toEqual(clear);
    await rm(workspace, { recursive: true });
    expect(await inspectWorkspaceProcesses(workspace)).toEqual(clear);
  },
  45_000,
);

it.skipIf(process.platform !== "win32")(
  "refuses an incomplete inspection without walking a junction",
  async ({ onTestFinished }) => {
    const root = await mkdtemp(path.join(tmpdir(), "bb-junction-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const workspace = path.join(root, "workspace");
    const outside = path.join(root, "outside");
    await mkdir(workspace);
    await mkdir(outside);
    await symlink(outside, path.join(workspace, "link"), "junction");
    const warn = vi.fn();
    expect(await inspectWorkspaceProcesses(workspace, { warn })).toEqual({
      supported: false,
      pids: [],
      unreadablePids: [],
    });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        workspacePath: workspace,
        error: expect.any(Error),
      }),
      expect.stringContaining("inspection failed"),
    );
  },
);
