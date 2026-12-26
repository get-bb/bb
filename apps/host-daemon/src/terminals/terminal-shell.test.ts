import { describe, expect, it } from "vitest";
import {
  resolveWindowsTerminalShell,
  terminalShellArgs,
  terminalStartCommandText,
} from "./terminal-shell.js";

const POWERSHELL_7 = "C:\\Program Files\\PowerShell\\7\\pwsh.exe";
const WINDOWS_POWERSHELL =
  "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";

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
      "pnpm dev; if (-not $?) { if ($LASTEXITCODE -is [int] -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; exit 1 }",
    ]);
    expect(
      terminalShellArgs({ shell: "C:\\Windows\\System32\\cmd.exe", start }),
    ).toEqual(["/d", "/s", "/c", "pnpm dev"]);
  });

  it.each(["git status # note", "tool.exe --% literal"])(
    "keeps the exit check outside line-sensitive PowerShell syntax: %s",
    (command) => {
      const args = terminalShellArgs({
        shell: POWERSHELL_7,
        start: { mode: "command", command },
      });
      expect(args[2]).toContain(command + "\nif (-not $?)");
    },
  );

  it.each([POWERSHELL_7, WINDOWS_POWERSHELL])(
    "keeps single-line argv safe for the cmd.exe fallback with %s",
    (shell) => {
      const args = terminalShellArgs({
        shell,
        start: { mode: "argv", argv: ["git", "status", "--short"] },
      });

      expect(args.join(" ")).not.toMatch(/[\r\n]/u);
      expect(args[2]).toContain("exit $LASTEXITCODE");
    },
  );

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
