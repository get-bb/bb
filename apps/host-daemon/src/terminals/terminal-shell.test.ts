import { describe, expect, it } from "vitest";
import {
  resolveWindowsTerminalShell,
  terminalShellArgs,
  terminalStartCommandText,
} from "./terminal-shell.js";

const POWERSHELL_7 = "C:\\Program Files\\PowerShell\\7\\pwsh.exe";
const WINDOWS_POWERSHELL =
  "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
const POWERSHELL_EXIT_CODE_SUFFIX =
  "\nif (-not $?) { if ($LASTEXITCODE -is [int] -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; exit 1 }";

describe("terminal shell policy", () => {
  it("passes a command in each shell's own syntax", () => {
    const start = { mode: "command", command: "pnpm dev" } as const;
    expect(terminalShellArgs({ shell: "/bin/zsh", start })).toEqual([
      "-lc",
      "pnpm dev",
    ]);
    expect(terminalShellArgs({ shell: POWERSHELL_7, start })).toEqual([
      "-NoLogo",
      "-Command",
      `pnpm dev${POWERSHELL_EXIT_CODE_SUFFIX}`,
    ]);
    expect(
      terminalShellArgs({ shell: "C:\\Windows\\System32\\cmd.exe", start }),
    ).toEqual(["/d", "/s", "/c", "pnpm dev"]);
  });

  it("preserves PowerShell comments, trailing separators, and backtick escapes", () => {
    for (const shell of [POWERSHELL_7, WINDOWS_POWERSHELL]) {
      for (const command of [
        "Write-Output one",
        "Write-Output one;",
        "Write-Output one;  ; ",
        "Write-Output one # trailing comment",
        "Write-Output before\nWrite-Output after",
        "Write-Output before`;",
        "Write-Output before` ",
        "Write-Output 'spaces and ; semicolons'",
      ]) {
        expect(
          terminalShellArgs({
            shell,
            start: { mode: "command", command },
          }),
        ).toEqual([
          "-NoLogo",
          "-Command",
          `${command}${POWERSHELL_EXIT_CODE_SUFFIX}`,
        ]);
      }
    }
  });

  it("starts an interactive POSIX shell as a login shell and leaves Windows shells alone", () => {
    const start = { mode: "shell" } as const;
    expect(terminalShellArgs({ shell: "/bin/zsh", start })).toEqual(["-l"]);
    expect(terminalShellArgs({ shell: "/usr/bin/bash", start })).toEqual([
      "-l",
    ]);
    expect(terminalShellArgs({ shell: POWERSHELL_7, start })).toEqual([
      "-NoLogo",
    ]);
    expect(terminalShellArgs({ shell: WINDOWS_POWERSHELL, start })).toEqual([
      "-NoLogo",
    ]);
    expect(
      terminalShellArgs({ shell: "C:\\Windows\\System32\\cmd.exe", start }),
    ).toEqual([]);
  });

  it("quotes an argument list for the shell that will parse it", () => {
    const start = {
      mode: "argv",
      argv: ["C:\\Program Files\\tool.exe", "hello world", "it's", ""],
    } as const;
    expect(terminalStartCommandText("powershell", start)).toBe(
      "& 'C:\\Program Files\\tool.exe' 'hello world' 'it''s' ''",
    );
    expect(terminalStartCommandText("cmd", start)).toBe(
      '"C:\\Program Files\\tool.exe" "hello world" "it\'s" ""',
    );
    expect(terminalStartCommandText("posix", start)).toBe(
      "'C:\\Program Files\\tool.exe' 'hello world' 'it'\"'\"'s' ''",
    );
    expect(
      terminalStartCommandText("cmd", {
        mode: "argv",
        argv: ["git", "status", "--short"],
      }),
    ).toBe("git status --short");
    expect(
      terminalShellArgs({
        shell: "/bin/zsh",
        start: { mode: "argv", argv: ["echo", "a b"] },
      }),
    ).toEqual(["-lc", "echo 'a b'"]);
    const multilineArgv = ["C:\\Tools\\echo.exe", "line one\nline two"];
    const multilineCommand = terminalStartCommandText("powershell", {
      mode: "argv",
      argv: multilineArgv,
    });
    expect(multilineCommand).toBe(
      "& 'C:\\Tools\\echo.exe' 'line one\nline two'",
    );
    expect(
      terminalShellArgs({
        shell: POWERSHELL_7,
        start: { mode: "argv", argv: multilineArgv },
      }),
    ).toEqual([
      "-NoLogo",
      "-Command",
      `${multilineCommand}${POWERSHELL_EXIT_CODE_SUFFIX}`,
    ]);
  });

  it("prefers PowerShell 7 on PATH, then Windows PowerShell, then ComSpec", async () => {
    const env = {
      Path: "C:\\tools;C:\\Program Files\\PowerShell\\7",
      SystemRoot: "C:\\Windows",
      ComSpec: "C:\\Windows\\System32\\cmd.exe",
    };
    const existing = (paths: string[]) => async (filePath: string) =>
      paths.includes(filePath);

    expect(
      await resolveWindowsTerminalShell({
        env,
        fileExists: existing([POWERSHELL_7, WINDOWS_POWERSHELL]),
      }),
    ).toBe(POWERSHELL_7);
    expect(
      await resolveWindowsTerminalShell({
        env,
        fileExists: existing([WINDOWS_POWERSHELL]),
      }),
    ).toBe(WINDOWS_POWERSHELL);
    expect(
      await resolveWindowsTerminalShell({ env, fileExists: existing([]) }),
    ).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(
      await resolveWindowsTerminalShell({ env: {}, fileExists: existing([]) }),
    ).toBe("cmd.exe");
  });
});
