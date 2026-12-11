import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  SERVER_SERVICE_PROGRAM_ENV_NAME,
  SERVER_SERVICE_PROGRAM_MISSING_MESSAGE,
} from "@bb/config/server-service";
import { writeServerMovedFile } from "@bb/server-archive";
import {
  collectLogPayloads,
  runCommand,
  setupCommandOutputTestEnvironment,
} from "../helpers/command-output-harness.js";
import type { CommandRegistrar } from "../helpers/command-output-harness.js";
import { registerServerCommands } from "../../commands/server.js";

const tempDirs: string[] = [];

const register: CommandRegistrar = (program) =>
  registerServerCommands(
    program.enablePositionalOptions(),
    () => "http://server",
  );

async function createFixture(): Promise<{ dataDir: string; homeDir: string }> {
  const root = await mkdtemp(join(tmpdir(), "bb-cli-server-service-"));
  tempDirs.push(root);
  const dataDir = join(root, "data");
  const homeDir = join(root, "home");
  await mkdir(dataDir, { recursive: true });
  await mkdir(homeDir, { recursive: true });
  vi.stubEnv("HOME", homeDir);
  vi.stubEnv("USERPROFILE", homeDir);
  vi.stubEnv(
    SERVER_SERVICE_PROGRAM_ENV_NAME,
    JSON.stringify({
      electron: false,
      entryPath: join(root, "bb-app.js"),
      runtimePath: process.execPath,
    }),
  );
  return { dataDir, homeDir };
}

async function listTree(dir: string): Promise<string[]> {
  return (await readdir(dir, { recursive: true })).sort();
}

afterAll(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { force: true, recursive: true })),
  );
});

describe("bb server install-service", () => {
  setupCommandOutputTestEnvironment();

  it("refuses a server that moved to another machine without writing a unit", async () => {
    const fixture = await createFixture();
    await writeServerMovedFile(fixture.dataDir, {
      version: 1,
      moveId: "move-1",
      movedAt: 1_700_000_000_000,
      fromHostId: "host-laptop",
      toHostId: "host-desktop",
      toHostName: "desktop",
      serverUrl: "https://me.getbb.app",
      mode: "connect",
      connectHandle: "me",
      oldCopyEntries: ["bb.db"],
    });

    await expect(
      runCommand(
        ["server", "install-service", "--data-dir", fixture.dataDir, "--yes"],
        register,
      ),
    ).rejects.toThrow("process.exit:1");

    expect(collectLogPayloads(vi.mocked(console.error))).toEqual([
      `Error: The bb server in ${fixture.dataDir} moved to desktop. Use bb server install-machine-service to keep this computer connected as a machine instead.`,
    ]);
    await expect(listTree(fixture.homeDir)).resolves.toEqual([]);
  });

  it("refuses to install from a bb that has no installed program to run", async () => {
    const fixture = await createFixture();
    vi.stubEnv(SERVER_SERVICE_PROGRAM_ENV_NAME, undefined);

    await expect(
      runCommand(
        ["server", "install-service", "--data-dir", fixture.dataDir, "--yes"],
        register,
      ),
    ).rejects.toThrow("process.exit:1");

    expect(collectLogPayloads(vi.mocked(console.error))).toEqual([
      `Error: ${SERVER_SERVICE_PROGRAM_MISSING_MESSAGE}`,
    ]);
    await expect(listTree(fixture.homeDir)).resolves.toEqual([]);
    await expect(listTree(fixture.dataDir)).resolves.toEqual([]);
  });

  it.each(["--server-port", "--host-daemon-port"])(
    "rejects an invalid %s before touching the system",
    async (flag) => {
      const fixture = await createFixture();

      await expect(
        runCommand(
          [
            "server",
            "install-service",
            "--data-dir",
            fixture.dataDir,
            flag,
            "70000",
            "--yes",
          ],
          register,
        ),
      ).rejects.toThrow("process.exit:2");

      await expect(listTree(fixture.homeDir)).resolves.toEqual([]);
    },
  );
});

describe("bb server service-status and uninstall-service", () => {
  setupCommandOutputTestEnvironment();

  it("reports no service for a data directory without one", async () => {
    const fixture = await createFixture();

    await runCommand(
      ["server", "service-status", "--data-dir", fixture.dataDir, "--json"],
      register,
    );

    const status = JSON.parse(collectLogPayloads(vi.mocked(console.log))[0]!);
    expect(status).toMatchObject({
      dataDir: fixture.dataDir,
      installed: false,
      serverAnswering: false,
      serverUrl: null,
      serviceFile: null,
      state: null,
    });
  });

  it("leaves a data directory without a service untouched on uninstall", async () => {
    const fixture = await createFixture();

    await runCommand(
      [
        "server",
        "uninstall-service",
        "--data-dir",
        fixture.dataDir,
        "--yes",
        "--json",
      ],
      register,
    );

    expect(JSON.parse(collectLogPayloads(vi.mocked(console.log))[0]!)).toEqual({
      dataDir: fixture.dataDir,
      removed: false,
      serviceFile: null,
    });
  });
});
