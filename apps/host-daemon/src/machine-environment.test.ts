import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { MachineEnvironment } from "./machine-environment.js";

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("makes machine settings available to arbitrary child commands and removes stale values", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "bb-machine-env-"));
  tempDirs.push(dataDir);
  const target = { ...process.env, MACHINE_EXISTING: "original" };
  const environment = new MachineEnvironment(
    target,
    {
      MACHINE_EXISTING: "shell-original",
    },
    dataDir,
  );
  const firstEntries = [
    {
      name: "MACHINE_EXISTING",
      value: "configured",
      source: { core: "machine-environment" },
      reason: "test",
      recordValue: false,
    },
    {
      name: "MACHINE_NEW",
      value: "first",
      source: { core: "machine-environment" },
      reason: "test",
      recordValue: false,
    },
  ] as const;
  expect(environment.replace(firstEntries)).toBe(true);
  expect(environment.replace(firstEntries)).toBe(false);
  const readChild = () =>
    execFileSync(
      process.execPath,
      [
        "-e",
        "process.stdout.write(JSON.stringify([process.env.MACHINE_EXISTING, process.env.MACHINE_NEW]))",
      ],
      { env: target, encoding: "utf8" },
    );
  expect(JSON.parse(readChild())).toEqual(["configured", "first"]);
  expect(environment.shellEnvironment({ MACHINE_EXISTING: "stale" })).toEqual({
    MACHINE_EXISTING: "configured",
    MACHINE_NEW: "first",
  });
  expect(
    environment.replace([
      {
        name: "MACHINE_NEW",
        value: "second",
        source: { core: "machine-environment" },
        reason: "test",
        recordValue: false,
      },
    ]),
  ).toBe(true);
  expect(JSON.parse(readChild())).toEqual(["original", "second"]);
  expect(environment.replace([])).toBe(true);
  expect(environment.replace([])).toBe(false);
  expect(JSON.parse(readChild())).toEqual(["original", null]);
  expect(
    environment.shellEnvironment({
      MACHINE_EXISTING: "configured",
      MACHINE_NEW: "first",
    }),
  ).toEqual({ MACHINE_EXISTING: "shell-original" });
});

it("resolves server-relative entries and preserves explicitly empty values", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "bb-machine-env-"));
  tempDirs.push(dataDir);
  const target = {
    BB_SERVER_URL: "https://server.example",
    MACHINE_VALUE: "original",
  };
  const environment = new MachineEnvironment(target, {}, dataDir);
  environment.replace([
    {
      name: "MACHINE_VALUE",
      value: "",
      source: { core: "machine-environment" },
      reason: "test",
      recordValue: false,
    },
    {
      name: "MACHINE_URL",
      value: { serverPath: "/api/proxy" },
      source: { plugin: "test" },
      reason: "test",
      recordValue: false,
    },
  ]);
  expect(environment.shellEnvironment({})).toEqual({
    MACHINE_VALUE: "",
    MACHINE_URL: "https://server.example/api/proxy",
  });
});

it("applies fallback GIT_CONFIG_SYSTEM and restores original on removal", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "bb-machine-git-env-"));
  tempDirs.push(dataDir);
  const target: NodeJS.ProcessEnv = { GIT_CONFIG_SYSTEM: "/original/system" };
  const environment = new MachineEnvironment(target, {}, dataDir);
  expect(
    environment.replace([
      {
        name: "GIT_CONFIG_SYSTEM",
        value: {
          gitSystemConfig: {
            userName: "octocat",
            userEmail: "octocat@example.invalid",
          },
        },
        source: { core: "machine-git" },
        reason: "Fallback Git commit identity",
        recordValue: false,
      },
    ]),
  ).toBe(true);
  expect(target.GIT_CONFIG_SYSTEM).toContain(
    join(dataDir, "git-system-config"),
  );
  expect(environment.shellEnvironment({}).GIT_CONFIG_SYSTEM).toBe(
    target.GIT_CONFIG_SYSTEM,
  );
  expect(environment.replace([])).toBe(true);
  expect(target.GIT_CONFIG_SYSTEM).toBe("/original/system");
  expect(environment.shellEnvironment({})).toEqual({});
});
