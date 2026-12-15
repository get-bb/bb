import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  execPortableFile,
  terminateWindowsProcessTrees,
} from "@bb/process-utils";
import { expect, it, onTestFinished, vi } from "vitest";
import { stopGitBashProcessGroup } from "./git-bash-process-group.js";

vi.mock("@bb/process-utils", () => ({
  execPortableFile: vi.fn(),
  terminateWindowsProcessTrees: vi.fn(),
}));

it("stops the hook shell before killing the command it is waiting for", async () => {
  const shell = spawn(process.execPath, ["-e", "process.stdin.resume()"]);
  onTestFinished(() => {
    shell.kill("SIGKILL");
  });
  await once(shell, "spawn");
  if (shell.pid === undefined) throw new Error("Hook shell did not start");
  const member = shell.pid + 1;
  vi.mocked(execPortableFile)
    .mockResolvedValueOnce({ stdout: `${shell.pid}\n${member}\n`, stderr: "" })
    .mockResolvedValueOnce({ stdout: "", stderr: "" });
  vi.mocked(terminateWindowsProcessTrees).mockImplementation(async (pids) => {
    expect(shell.exitCode !== null || shell.signalCode !== null).toBe(true);
    expect(pids).toEqual([member]);
    return true;
  });

  await expect(
    stopGitBashProcessGroup({
      child: shell,
      processGroup: Promise.resolve(42),
      bashPath: "bash.exe",
      env: {},
    }),
  ).resolves.toEqual({ treeTermination: "confirmed" });
  expect(terminateWindowsProcessTrees).toHaveBeenCalledOnce();
});
