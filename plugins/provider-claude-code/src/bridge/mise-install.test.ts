import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { miseInstallCommand, resolveMiseInstall } from "./mise-install.js";

describe.skipIf(process.platform === "win32")("mise-managed Claude", () => {
  let root: string;
  let wrapper: string;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), "bb-mise-")));
    wrapper = path.join(root, "command-wrappers", "claude");
    await mkdir(path.dirname(wrapper));
    await symlink(path.join(root, "mise"), wrapper);
  });

  afterEach(() => rm(root, { recursive: true, force: true }));

  async function resolve(tool: string, version: string, requested: string) {
    const listed = JSON.stringify([
      { version, requested_version: requested, active: true },
    ]);
    const mise = path.join(root, "mise");
    await writeFile(
      mise,
      `#!/bin/sh\ncase "$1" in which) echo '${tool}' ;; ls) echo '${listed}' ;; *) exit 1 ;; esac\n`,
    );
    await chmod(mise, 0o755);
    return resolveMiseInstall({
      executablePath: wrapper,
      name: "claude",
      currentVersion: "2.1.355",
      targetVersion: "2.1.356",
      env: process.env,
    });
  }

  it.each(["latest", "2", "2.1"])(
    "installs the exact target for a %s request",
    async (requested) => {
      const install = await resolve("claude", "2.1.355", requested);
      expect(install && miseInstallCommand(install)).toEqual({
        command: path.join(root, "mise"),
        args: ["install", "--yes", "claude@2.1.356"],
        displayCommand: "mise install --yes claude@2.1.356",
      });
    },
  );

  it("leaves a pinned version alone", async () => {
    expect(await resolve("claude", "2.1.355", "2.1.355")).toBeNull();
  });

  it("does not mistake the Node install behind an npm package for Claude", async () => {
    expect(await resolve("node", "24.1.0", "latest")).toBeNull();
  });
});
