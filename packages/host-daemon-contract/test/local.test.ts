import { describe, expect, it } from "vitest";
import {
  PATHS_EXIST_MAX_PATHS,
  pathsExistRequestSchema,
  providerCliInstallEventSchema,
  providerCliInstallRequestSchema,
  providerCliStatusResponseSchema,
} from "../src/index.js";

describe("pathsExistRequestSchema", () => {
  it("dedupes repeated paths", () => {
    const result = pathsExistRequestSchema.parse({
      paths: ["/a", "/a", "/b"],
    });
    expect(result.paths).toEqual(["/a", "/b"]);
  });

  it("rejects oversized batches", () => {
    const oversized = Array.from(
      { length: PATHS_EXIST_MAX_PATHS + 1 },
      (_, i) => `/p${i}`,
    );
    expect(() => pathsExistRequestSchema.parse({ paths: oversized })).toThrow();
  });
});

describe("provider CLI schemas", () => {
  it("accepts status for provider CLIs", () => {
    expect(
      providerCliStatusResponseSchema.parse({
        codex: {
          displayName: "Codex",
          executableName: "codex",
          executablePath: null,
          installed: false,
          installSource: "notInstalled",
          currentVersion: null,
          latestVersion: "0.133.0",
          minimumSupportedVersion: "0.136.0",
          npmPackageName: "@openai/codex",
          npmGlobalPackageVersion: null,
          installAction: {
            kind: "install",
            label: "Install",
            command: "npm install -g @openai/codex@latest",
          },
          needsUpdate: false,
          versionUnsupported: false,
        },
        "claude-code": {
          displayName: "Claude Code",
          executableName: "claude",
          executablePath: "/opt/homebrew/bin/claude",
          installed: true,
          installSource: "npmGlobal",
          currentVersion: "2.1.147",
          latestVersion: "2.1.148",
          minimumSupportedVersion: null,
          npmPackageName: "@anthropic-ai/claude-code",
          npmGlobalPackageVersion: "2.1.147",
          installAction: {
            kind: "update",
            label: "Update",
            command: "claude update",
          },
          needsUpdate: true,
          versionUnsupported: false,
        },
        "acp-grok": {
          displayName: "Grok Build",
          executableName: "grok",
          executablePath: null,
          installed: false,
          installSource: "notInstalled",
          currentVersion: null,
          latestVersion: null,
          minimumSupportedVersion: null,
          npmPackageName: null,
          npmGlobalPackageVersion: null,
          installAction: {
            kind: "install",
            label: "Install",
            command:
              'tmp=$(mktemp "${TMPDIR:-/tmp}/provider-cli-install.XXXXXX") && trap \'rm -f "$tmp"\' EXIT && curl -fsSL https://x.ai/cli/install.sh -o "$tmp" && bash "$tmp"',
          },
          needsUpdate: false,
          versionUnsupported: false,
        },
      })["claude-code"].needsUpdate,
    ).toBe(true);

    expect(
      providerCliStatusResponseSchema.parse({
        codex: {
          displayName: "Codex",
          executableName: "codex",
          executablePath: "/usr/local/bin/codex",
          installed: true,
          installSource: "npmGlobal",
          currentVersion: "0.133.0",
          latestVersion: "0.133.0",
          minimumSupportedVersion: "0.136.0",
          npmPackageName: "@openai/codex",
          npmGlobalPackageVersion: "0.133.0",
          installAction: {
            kind: "update",
            label: "Update",
            command: "codex update",
          },
          needsUpdate: false,
          versionUnsupported: true,
        },
        "claude-code": {
          displayName: "Claude Code",
          executableName: "claude",
          executablePath: null,
          installed: false,
          installSource: "notInstalled",
          currentVersion: null,
          latestVersion: "2.1.148",
          minimumSupportedVersion: null,
          npmPackageName: "@anthropic-ai/claude-code",
          npmGlobalPackageVersion: null,
          installAction: {
            kind: "install",
            label: "Install",
            command:
              'tmp=$(mktemp "${TMPDIR:-/tmp}/provider-cli-install.XXXXXX") && trap \'rm -f "$tmp"\' EXIT && curl -fsSL https://claude.ai/install.sh -o "$tmp" && bash "$tmp"',
          },
          needsUpdate: false,
          versionUnsupported: false,
        },
        "acp-grok": {
          displayName: "Grok Build",
          executableName: "grok",
          executablePath: "/Users/me/.local/bin/grok",
          installed: true,
          installSource: "external",
          currentVersion: null,
          latestVersion: null,
          minimumSupportedVersion: null,
          npmPackageName: null,
          npmGlobalPackageVersion: null,
          installAction: null,
          needsUpdate: false,
          versionUnsupported: false,
        },
      })["claude-code"].installAction,
    ).toMatchObject({ kind: "install" });
  });

  it("accepts install requests and streamed install events", () => {
    expect(
      providerCliInstallRequestSchema.parse({
        provider: "codex",
        actionKind: "update",
      }),
    ).toEqual({ provider: "codex", actionKind: "update" });
    expect(
      providerCliInstallEventSchema.parse({
        type: "output",
        provider: "claude-code",
        stream: "stderr",
        text: "installing\n",
      }),
    ).toMatchObject({ type: "output", stream: "stderr" });
  });
});
