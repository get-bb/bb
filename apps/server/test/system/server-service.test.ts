import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { writeBbAppRuntimeFile } from "@bb/config/app-runtime-file";
import {
  formatServerServiceProgram,
  SERVER_SERVICE_PROGRAM_ENV_NAME,
  SERVER_SERVICE_PROGRAM_MISSING_MESSAGE,
  type ServerServiceCommandRunner,
  type ServerServicePlatform,
} from "@bb/config/server-service";
import { ApiError } from "../../src/errors.js";
import { createServerServiceService } from "../../src/services/system/server-service.js";

const LAUNCHER_PID = 4242;
const scratchDirs: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(
    scratchDirs
      .splice(0)
      .map((dir) => rm(dir, { force: true, recursive: true })),
  );
});

async function createFixture(args: { runtimePid: number | null }) {
  const root = await mkdtemp(join(tmpdir(), "bb-server-service-route-"));
  scratchDirs.push(root);
  const dataDir = join(root, "data");
  const homeDir = join(root, "home");
  await mkdir(dataDir, { recursive: true });
  await mkdir(homeDir, { recursive: true });
  if (args.runtimePid !== null) {
    await writeBbAppRuntimeFile({
      dataDir,
      entryPath: "/opt/bb/lib/node_modules/bb-app/dist/bb-app.js",
      pid: args.runtimePid,
      serverUrl: "http://127.0.0.1:38886",
      startedAt: new Date(0).toISOString(),
      surface: "cli",
      version: "0.52.0",
    });
  }
  const platform: ServerServicePlatform = {
    homeDir,
    isRoot: false,
    platform: "darwin",
    systemdBooted: false,
    uid: 501,
    userName: "ada",
  };
  const calls: string[] = [];
  const run: ServerServiceCommandRunner = (command, commandArgs) => {
    calls.push([command, ...commandArgs].join(" "));
    return Promise.resolve({
      stderr: "",
      stdout: commandArgs[0] === "print" ? "\tstate = running\n" : "",
    });
  };
  const stopLauncher = vi.fn<(pid: number) => void>();
  const env = {
    PATH: "/usr/bin",
    [SERVER_SERVICE_PROGRAM_ENV_NAME]: formatServerServiceProgram({
      electron: false,
      entryPath: "/opt/bb/lib/node_modules/bb-app/dist/bb-app.js",
      runtimePath: "/opt/node/bin/node",
    }),
  };
  const service = (overrides: { env?: NodeJS.ProcessEnv } = {}) =>
    createServerServiceService({
      dataDir,
      detectHost: () => Promise.resolve(platform),
      env: overrides.env ?? env,
      hostDaemonPort: 39123,
      launcherPid: LAUNCHER_PID,
      run,
      serverBindHost: "127.0.0.1",
      serverPort: 38886,
      stopLauncher,
    });
  return { calls, service, stopLauncher };
}

describe("server service", () => {
  it("installs the unit, then stops the launcher that owns the data directory so the service takes over", async () => {
    const fixture = await createFixture({ runtimePid: LAUNCHER_PID });
    vi.useFakeTimers({ toFake: ["setTimeout"] });

    const result = await fixture.service().install();

    expect(result.handoff).toBe("restarting");
    expect(result.status.state).toBe("running");
    expect(result.status.unsupportedReason).toBeNull();
    const serviceFile = result.status.serviceFile;
    expect(serviceFile).toMatch(/app\.getbb\.server\.[0-9a-f]{12}\.plist$/);
    const plist = await readFile(serviceFile!, "utf8");
    expect(plist).toContain("<string>--service</string>");
    expect(plist).not.toContain("--server-bind-host");
    expect(plist).toContain(
      "<string>--host-daemon-port</string>\n    <string>39123</string>",
    );
    expect(fixture.calls).toContain(
      `launchctl bootstrap gui/501 ${serviceFile!}`,
    );
    expect(fixture.stopLauncher).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    expect(fixture.stopLauncher).toHaveBeenCalledWith(LAUNCHER_PID);
  });

  it("leaves a bb it does not own running and reports that a restart is required", async () => {
    const fixture = await createFixture({ runtimePid: LAUNCHER_PID + 1 });
    vi.useFakeTimers({ toFake: ["setTimeout"] });

    const result = await fixture.service().install();

    expect(result.handoff).toBe("restart-required");
    await vi.runAllTimersAsync();
    expect(fixture.stopLauncher).not.toHaveBeenCalled();
  });

  it("refuses with a 409 and writes nothing when this bb has no installed program", async () => {
    const fixture = await createFixture({ runtimePid: LAUNCHER_PID });
    const service = fixture.service({ env: { PATH: "/usr/bin" } });

    await expect(service.getStatus()).resolves.toEqual({
      serviceFile: null,
      state: null,
      unsupportedReason: SERVER_SERVICE_PROGRAM_MISSING_MESSAGE,
    });
    const error = await service.install().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      body: {
        code: "server_service_unsupported",
        message: SERVER_SERVICE_PROGRAM_MISSING_MESSAGE,
      },
      status: 409,
    });
    expect(fixture.calls).toEqual([]);
    expect(fixture.stopLauncher).not.toHaveBeenCalled();
  });
});
