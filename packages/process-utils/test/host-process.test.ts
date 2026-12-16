/// <reference path="../src/cross-spawn.d.ts" />
import parse from "cross-spawn/lib/parse.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostToolchain } from "../src/host-toolchain.js";
import { prepareHostPtyCommand } from "../src/host-process.js";

vi.mock("cross-spawn/lib/parse.js", () => ({ default: vi.fn() }));

const platform = Object.getOwnPropertyDescriptor(process, "platform");

function setPlatform(value: NodeJS.Platform): void {
  Object.defineProperty(process, "platform", {
    value,
    configurable: true,
  });
}

afterEach(() => {
  if (platform) Object.defineProperty(process, "platform", platform);
  vi.restoreAllMocks();
  vi.mocked(parse).mockReset();
});

describe("prepareHostPtyCommand", () => {
  it("passes Windows executables directly without cmd.exe line-break escaping", () => {
    setPlatform("win32");
    const launch = {
      command: "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
      args: [
        "-NoLogo",
        "-Command",
        "Write-Output ok # trailing comment\nif (-not $?) { exit 1 }",
      ],
      env: { PATH: "C:\\Windows" },
    };
    vi.spyOn(hostToolchain, "command").mockReturnValue(launch);

    expect(
      prepareHostPtyCommand("pwsh.exe", launch.args, {
        cwd: "C:\\work",
        env: launch.env,
      }),
    ).toEqual({
      command: launch.command,
      args: launch.args,
      env: launch.env,
    });
    expect(parse).not.toHaveBeenCalled();
  });

  it("keeps batch shims on the Windows parser path", () => {
    setPlatform("win32");
    const launch = {
      command: "C:\\Tools\\tool.cmd",
      args: ["one"],
      env: { PATH: "C:\\Tools" },
    };
    vi.spyOn(hostToolchain, "command").mockReturnValue(launch);
    vi.mocked(parse).mockReturnValue({
      command: "C:\\Windows\\System32\\cmd.exe",
      args: ["/d", "/s", "/c", '"C:\\Tools\\tool.cmd" one'],
      options: { windowsVerbatimArguments: true },
      file: launch.command,
    });

    expect(
      prepareHostPtyCommand("tool", launch.args, {
        cwd: "C:\\work",
        env: launch.env,
      }),
    ).toEqual({
      command: "C:\\Windows\\System32\\cmd.exe",
      args: '/d /s /c "C:\\Tools\\tool.cmd" one',
      env: launch.env,
    });
    expect(parse).toHaveBeenCalledWith(launch.command, launch.args, {
      cwd: "C:\\work",
      env: launch.env,
    });
  });
});
