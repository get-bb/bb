import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  commandOutput,
  compareVersions,
  downloadedInstallerCommand,
  formatCommand,
  installationVerification,
  npmGlobalInstallSource,
  probeNpmGlobalPackage,
  readCliVersion,
  resolveExecutablePath,
  versionFrom,
} from "./provider-maintenance-kit.js";

afterEach(() => vi.unstubAllEnvs());

describe("provider maintenance kit", () => {
  it("reads a CLI version through a native launcher after closing stdin", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "bb cli version é-"));
    try {
      const script = path.join(dir, "version.cjs");
      await writeFile(
        script,
        'require("node:fs").readFileSync(0); console.log("tool 1.2.3");',
      );
      const executable = path.join(
        dir,
        process.platform === "win32" ? "version.cmd" : "version",
      );
      await writeFile(
        executable,
        process.platform === "win32"
          ? `@echo off\r\n"${process.execPath}" "%~dp0version.cjs" %*\r\n`
          : `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' '${script.replaceAll("'", "'\\''")}' "$@"\n`,
        { mode: 0o755 },
      );
      expect(await readCliVersion(executable, process.env)).toBe("1.2.3");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 15_000);

  it.skipIf(process.platform === "win32")(
    "probes with the bridge's own env when a caller passes none",
    async () => {
      const dir = await mkdtemp(path.join(tmpdir(), "bb-cli-probe-env-"));
      try {
        const executable = path.join(dir, "probe-cli");
        await writeFile(
          executable,
          '#!/bin/sh\necho "probe-cli $PROBE_CLI_VERSION ${PROBE_CLI_MARKER:-unset}"\n',
          { mode: 0o755 },
        );
        await chmod(executable, 0o755);
        vi.stubEnv("PATH", `${dir}${path.delimiter}${process.env.PATH ?? ""}`);
        vi.stubEnv("PROBE_CLI_VERSION", "4.5.6");
        vi.stubEnv("PROBE_CLI_MARKER", "inherited");

        expect(await resolveExecutablePath("probe-cli")).toBe(executable);
        expect(await readCliVersion("probe-cli")).toBe("4.5.6");
        expect(await commandOutput("probe-cli", [])).toBe(
          "probe-cli 4.5.6 inherited",
        );
        expect(
          await commandOutput("probe-cli", [], {
            ...process.env,
            PROBE_CLI_MARKER: "explicit",
          }),
        ).toBe("probe-cli 4.5.6 explicit");
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    15_000,
  );

  it.skipIf(process.platform === "win32")(
    "reads npm's JSON when npm prints warnings to stderr",
    async () => {
      const dir = await mkdtemp(path.join(tmpdir(), "bb-npm-warnings-"));
      try {
        const executable = path.join(dir, "npm");
        await writeFile(
          executable,
          [
            "#!/bin/sh",
            `echo 'npm warn Unknown user config "clang". [see npm help npmrc]' >&2`,
            `if [ "$1" = prefix ]; then echo '${dir}'; exit 0; fi`,
            `echo '{"dependencies":{"@scope/tool":{"version":"1.2.3"}}}'`,
            "",
          ].join("\n"),
          { mode: 0o755 },
        );
        await chmod(executable, 0o755);

        expect(
          await probeNpmGlobalPackage("@scope/tool", {
            ...process.env,
            PATH: `${dir}${path.delimiter}${process.env.PATH ?? ""}`,
          }),
        ).toEqual({
          npmBin: path.join(dir, "bin"),
          npmGlobalPackageVersion: "1.2.3",
        });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    15_000,
  );

  it("compares the numeric core of CLI versions, prerelease below release", () => {
    expect(compareVersions("0.135.9", "0.136.0")).toBeLessThan(0);
    expect(compareVersions("0.136.0-beta.1", "0.136.0")).toBeLessThan(0);
    expect(compareVersions("0.136.0", "0.136.0-beta.1")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "0.136.0")).toBeGreaterThan(0);
    expect(compareVersions("1.2.3", "1.2.3")).toBe(0);
  });

  it.each([
    ["1.0.0-alpha", "1.0.0-alpha.1"],
    ["1.0.0-alpha.1", "1.0.0-alpha.beta"],
    ["1.0.0-alpha.beta", "1.0.0-beta"],
    ["1.0.0-beta", "1.0.0-beta.2"],
    ["1.0.0-beta.2", "1.0.0-beta.11"],
    ["1.0.0-beta.9", "1.0.0-beta.10"],
    ["1.0.0-beta.11", "1.0.0-rc.1"],
    ["1.0.0-rc.2", "1.0.0-rc.10"],
    ["1.0.0-rc.10", "1.0.0"],
    ["1.0.0-9", "1.0.0-alpha"],
    ["1.0.0-B", "1.0.0-a"],
    ["1.0.0-alpha.2", "1.0.0-alpha.2.1"],
    ["1.0.0", "1.0.1-alpha"],
  ])("orders %s below %s in both directions", (older, newer) => {
    expect(compareVersions(older, newer)).toBeLessThan(0);
    expect(compareVersions(newer, older)).toBeGreaterThan(0);
    expect(compareVersions(older, older)).toBe(0);
  });

  it("ignores build metadata for precedence", () => {
    expect(compareVersions("1.0.0+build.9", "1.0.0+build.10")).toBe(0);
    expect(compareVersions("1.0.0-beta.2+x", "1.0.0-beta.2+y")).toBe(0);
    expect(compareVersions("1.0.0-beta.9+x", "1.0.0-beta.10+y")).toBeLessThan(
      0,
    );
  });

  it.each([
    "not-a-version",
    "",
    "1.0",
    "1.0.0.1",
    "01.0.0",
    "1.0.0-beta.01",
    "1.0.0-beta..1",
    "1.0.0-",
    "1.0.0+",
    "tool 1.0.0",
    "1.0.0 trailing",
  ])("rejects invalid version %j in either operand", (invalid) => {
    expect(() => compareVersions(invalid, "0.0.0")).toThrow(TypeError);
    expect(() => compareVersions("0.0.0", invalid)).toThrow(TypeError);
  });

  it("reads the version out of a CLI banner", () => {
    expect(versionFrom("codex-cli 0.150.0")).toBe("0.150.0");
    expect(versionFrom("v2.1.0-beta.3\n")).toBe("2.1.0-beta.3");
    expect(versionFrom("no version here")).toBeNull();
    expect(versionFrom(null)).toBeNull();
  });

  it.each([
    "1.2.3-2026.01.15",
    "0.5.0-01",
    "1.2.3-beta..1",
    "1.2.3-beta.",
    "1.2.3-",
    "1.2.3+",
    "1.2.3+build..1",
    "1.2.3.4",
    "01.2.3",
  ])("returns null for invalid CLI version %s", (version) => {
    expect(versionFrom(`codex ${version}`)).toBeNull();
  });

  it("preserves valid prereleases and build metadata", () => {
    const version = versionFrom("codex 1.2.3-beta.10+2026.01.15");
    expect(version).toBe("1.2.3-beta.10+2026.01.15");
    expect(compareVersions(version!, "1.2.3-beta.9")).toBeGreaterThan(0);
  });

  it.skipIf(process.platform === "win32").each([
    ["1.2.3-2026.01.15", ""],
    ["0.5.0-01", " >&2"],
    ["1.2.3-beta..1", ""],
  ])("returns null when --version reports %s", async (version, redirect) => {
    const dir = await mkdtemp(path.join(tmpdir(), "bb-cli-invalid-version-"));
    try {
      const executable = path.join(dir, "invalid-version-cli");
      await writeFile(
        executable,
        `#!/bin/sh\necho "codex ${version}"${redirect}\n`,
      );
      await chmod(executable, 0o755);
      expect(await readCliVersion(executable, process.env)).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("quotes only the arguments a shell would mangle", () => {
    expect(
      formatCommand("npm", ["install", "-g", "@openai/codex@latest"]),
    ).toBe("npm install -g @openai/codex@latest");
    expect(formatCommand("sh", ["-c", "echo 'hi' && ls"])).toBe(
      "sh -c 'echo '\\''hi'\\'' && ls'",
    );
  });

  it("attributes an executable inside npm's global bin to npm", () => {
    const npmBin = path.join(path.sep, "usr", "local", "bin");
    expect(
      npmGlobalInstallSource({
        installed: true,
        executablePath: path.join(npmBin, "codex"),
        npmBin,
      }),
    ).toBe("npmGlobal");
    expect(
      npmGlobalInstallSource({
        installed: true,
        executablePath: path.join(path.sep, "opt", "homebrew", "bin", "codex"),
        npmBin,
      }),
    ).toBe("external");
    expect(
      npmGlobalInstallSource({ installed: true, executablePath: null, npmBin }),
    ).toBe("external");
    expect(
      npmGlobalInstallSource({
        installed: false,
        executablePath: null,
        npmBin: null,
      }),
    ).toBe("notInstalled");
  });

  it("verifies an update against the latest version, or a change when the registry was unreachable", () => {
    expect(
      installationVerification(
        { currentVersion: "1.0.0", latestVersion: "1.1.0" },
        "update",
      ),
    ).toEqual({ kind: "version_at_least", version: "1.1.0" });
    expect(
      installationVerification(
        { currentVersion: "1.0.0", latestVersion: null },
        "update",
      ),
    ).toEqual({ kind: "version_changed", previousVersion: "1.0.0" });
    expect(
      installationVerification(
        { currentVersion: null, latestVersion: null },
        "install",
      ),
    ).toEqual({ kind: "installed" });
  });

  it("runs a PowerShell installer on Windows only when one is published", () => {
    expect(
      downloadedInstallerCommand("https://example.test/install.sh", {
        platform: "win32",
        powershellUrl: "https://example.test/install.ps1",
      }),
    ).toEqual({
      command: "powershell.exe",
      args: [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        "irm https://example.test/install.ps1 | iex",
      ],
      displayCommand: "irm https://example.test/install.ps1 | iex",
    });
    expect(
      downloadedInstallerCommand("https://example.test/install.sh", {
        platform: "linux",
        powershellUrl: "https://example.test/install.ps1",
      }).command,
    ).toBe("sh");
    expect(
      downloadedInstallerCommand("https://example.test/install.sh", {
        platform: "win32",
      }).command,
    ).toBe("sh");
  });
});
