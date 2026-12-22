import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ executablePath: "" }));

vi.mock("@get-bb/plugin-sdk/provider-bridge", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@get-bb/plugin-sdk/provider-bridge")
  >()),
  experimental_commandOutput: async () => "codex-cli 0.159.0",
  experimental_npmLatestVersion: async () => "0.179.0",
  experimental_probeNpmGlobalPackage: async () => ({
    npmBin: "/usr/bin",
    npmGlobalPackageVersion: null,
  }),
  experimental_resolveExecutablePath: async () => state.executablePath,
}));

import { getCodexProviderInstallationRun } from "./provider-maintenance.js";

const target = "x86_64-unknown-linux-musl";
const checksum = "a".repeat(64);

describe.skipIf(process.platform === "win32")("standalone Codex", () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "bb-codex-alone-")),
    );
    vi.stubGlobal(
      "fetch",
      async () => new Response(`${checksum}  codex-package-${target}.tar.gz\n`),
    );
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await fs.rm(root, { recursive: true, force: true });
  });

  async function install(releases: string) {
    const executable = path.join(releases, "old", "bin", "codex");
    await fs.mkdir(path.dirname(executable), { recursive: true });
    await fs.writeFile(executable, Buffer.from("7f454c46", "hex"));
    await fs.writeFile(
      path.join(releases, "old", "codex-package.json"),
      JSON.stringify({
        layoutVersion: 1,
        target,
        variant: "codex",
        entrypoint: "bin/codex",
      }),
    );
    state.executablePath = path.join(root, "codex");
    await fs.symlink(executable, state.executablePath);
  }

  it("replaces a release folder that codex update refuses", async () => {
    const releases = path.join(root, "lib", "releases");
    await install(releases);
    expect(
      await getCodexProviderInstallationRun(process.env, "update"),
    ).toMatchObject({
      available: true,
      command: {
        args: expect.arrayContaining([
          checksum,
          "0.179.0",
          "releases",
          state.executablePath,
          releases,
          `rust-v0.179.0-${target}`,
        ]),
      },
      verification: { kind: "version_at_least", version: "0.179.0" },
    });
  });

  it("leaves the official installer's folder to codex update", async () => {
    await install(path.join(root, ".codex/packages/standalone/releases"));
    expect(
      await getCodexProviderInstallationRun(process.env, "update"),
    ).toMatchObject({ command: { displayCommand: "codex update" } });
  });
});
