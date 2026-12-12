import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findMachineServiceFile } from "../src/machine-service.js";
import {
  findServerServiceUnit,
  formatServerServiceProgram,
  inspectServerService,
  installServerService,
  parseLaunchdState,
  readServerServiceProgram,
  removeServerServiceUnit,
  renderLaunchdPlist,
  renderSystemdUnit,
  renderWindowsServiceScript,
  renderWindowsTask,
  resolveServerServiceUnit,
  SERVER_SERVICE_PROGRAM_ENV_NAME,
  serverServicePath,
  ServerServiceUnsupportedError,
  type ServerServiceCommandRunner,
  type ServerServiceLaunch,
  type ServerServicePlatform,
} from "../src/server-service.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { force: true, recursive: true })),
  );
});

async function createRoot(): Promise<{ dataDir: string; homeDir: string }> {
  const root = await mkdtemp(join(tmpdir(), "bb-server-service-"));
  tempDirs.push(root);
  const homeDir = join(root, "home");
  const dataDir = join(
    root,
    process.platform === "win32" ? "data & 100%" : 'data & 100% "quoted"',
  );
  await mkdir(homeDir, { recursive: true });
  await mkdir(dataDir, { recursive: true });
  return { dataDir, homeDir };
}

function host(
  overrides: Partial<ServerServicePlatform> & { homeDir: string },
): ServerServicePlatform {
  return {
    isRoot: false,
    platform: "darwin",
    systemdBooted: false,
    uid: 501,
    userName: "ada",
    ...overrides,
  };
}

const PROGRAM = {
  electron: false,
  entryPath: "/opt/bb app/lib/node_modules/bb-app/dist/bb-app.js",
  runtimePath: "/opt/node 24/bin/node",
};

function launch(dataDir: string): ServerServiceLaunch {
  return {
    dataDir,
    hostDaemonPort: null,
    path: "/opt/node 24/bin:/usr/bin",
    program: PROGRAM,
    serverBindHost: null,
    serverPort: 38886,
  };
}

function recordingRunner(
  respond: (command: string, args: readonly string[]) => string = () => "",
): { calls: string[]; run: ServerServiceCommandRunner } {
  const calls: string[] = [];
  return {
    calls,
    run: (command, args) => {
      calls.push([command, ...args].join(" "));
      return Promise.resolve({ stderr: "", stdout: respond(command, args) });
    },
  };
}

describe("server service program", () => {
  it("round-trips through the environment and rejects malformed values", () => {
    expect(
      readServerServiceProgram({
        [SERVER_SERVICE_PROGRAM_ENV_NAME]: formatServerServiceProgram(PROGRAM),
      }),
    ).toEqual(PROGRAM);
    expect(
      readServerServiceProgram({ [SERVER_SERVICE_PROGRAM_ENV_NAME]: "{" }),
    ).toBeNull();
    expect(
      readServerServiceProgram({
        [SERVER_SERVICE_PROGRAM_ENV_NAME]: JSON.stringify({ entryPath: "x" }),
      }),
    ).toBeNull();
    expect(readServerServiceProgram({})).toBeNull();
  });
});

describe("resolveServerServiceUnit", () => {
  it("names one unit per data directory on each platform", () => {
    const mac = resolveServerServiceUnit("/data/a", host({ homeDir: "/h" }));
    const otherMac = resolveServerServiceUnit(
      "/data/b",
      host({ homeDir: "/h" }),
    );
    expect(mac.kind).toBe("launchd");
    expect(mac.file).toMatch(
      /^\/h\/Library\/LaunchAgents\/app\.getbb\.server\.[0-9a-f]{12}\.plist$/u,
    );
    expect(otherMac.file).not.toBe(mac.file);

    const user = resolveServerServiceUnit(
      "/data/a",
      host({ homeDir: "/h", platform: "linux", systemdBooted: true }),
    );
    expect(user).toMatchObject({ kind: "systemd", scope: "user" });
    expect(user.file).toMatch(
      /^\/h\/\.config\/systemd\/user\/bb-server-[0-9a-f]{12}\.service$/u,
    );
    const system = resolveServerServiceUnit(
      "/data/a",
      host({
        homeDir: "/root",
        isRoot: true,
        platform: "linux",
        systemdBooted: true,
      }),
    );
    expect(system).toMatchObject({ kind: "systemd", scope: "system" });
    expect(system.file.startsWith("/data/a/systemd/bb-server-")).toBe(true);

    const task = resolveServerServiceUnit(
      "C:\\Users\\ada\\.bb",
      host({ homeDir: "C:\\Users\\ada", platform: "win32" }),
    );
    expect(task).toMatchObject({
      file: "C:\\Users\\ada\\.bb\\server-service.xml",
      kind: "task",
      script: "C:\\Users\\ada\\.bb\\server-service.ps1",
    });
  });

  it("refuses Linux without systemd and unknown platforms", () => {
    expect(() =>
      resolveServerServiceUnit(
        "/data",
        host({ homeDir: "/h", platform: "linux" }),
      ),
    ).toThrow(ServerServiceUnsupportedError);
    expect(() =>
      resolveServerServiceUnit(
        "/data",
        host({ homeDir: "/h", platform: "freebsd" }),
      ),
    ).toThrow(/freebsd/u);
  });
});

describe("unit rendering", () => {
  it("escapes paths in the launchd plist and keeps bb running", () => {
    const plist = renderLaunchdPlist(
      { file: "/h/x.plist", kind: "launchd", label: "app.getbb.server.abc" },
      launch('/data & <dir> "q"'),
    );
    expect(plist).toContain(
      "<string>/data &amp; &lt;dir&gt; &quot;q&quot;</string>",
    );
    expect(plist).toContain("<string>--service</string>");
    expect(plist).toContain(
      "<key>PATH</key><string>/opt/node 24/bin:/usr/bin</string>",
    );
    expect(plist).toContain("<key>KeepAlive</key><true/>");
    expect(plist).toContain("<key>RunAtLoad</key><true/>");
    expect(plist).not.toContain("ELECTRON_RUN_AS_NODE");
    expect(plist).toContain(
      "<string>--server-port</string>\n    <string>38886</string>",
    );
  });

  it("runs the desktop app's Electron as node", () => {
    const plist = renderLaunchdPlist(
      { file: "/h/x.plist", kind: "launchd", label: "app.getbb.server.abc" },
      { ...launch("/data"), program: { ...PROGRAM, electron: true } },
    );
    expect(plist).toContain(
      "<key>ELECTRON_RUN_AS_NODE</key><string>1</string>",
    );
  });

  it("quotes systemd arguments and doubles percent signs", () => {
    const unit = renderSystemdUnit(
      {
        file: "/h/u.service",
        kind: "systemd",
        name: "bb-server-abc",
        scope: "user",
      },
      { ...launch('/data/100% "x"'), serverBindHost: "0.0.0.0" },
    );
    expect(unit).toContain(
      'ExecStart="/opt/node 24/bin/node" "/opt/bb app/lib/node_modules/bb-app/dist/bb-app.js" "--service" "--data-dir" "/data/100%% \\"x\\"" "--server-port" "38886" "--server-bind-host" "0.0.0.0"',
    );
    expect(unit).toContain('Environment="BB_DATA_DIR=/data/100%% \\"x\\""');
    expect(unit).toContain('WorkingDirectory=/data/100%% "x"\n');
    expect(unit).toContain("Restart=always");
    expect(unit).toContain("WantedBy=default.target");
    expect(
      renderSystemdUnit(
        {
          file: "/d/u.service",
          kind: "systemd",
          name: "bb-server-abc",
          scope: "system",
        },
        launch("/data"),
      ),
    ).toContain("WantedBy=multi-user.target");
  });

  it("quotes PowerShell values and loops the Windows task script", () => {
    const script = renderWindowsServiceScript({
      ...launch("C:\\Users\\o'neil\\.bb"),
      path: "C:\\node;C:\\Windows",
      program: {
        electron: false,
        entryPath: "C:\\bb\\dist\\bb-app.js",
        runtimePath: "C:\\node\\node.exe",
      },
    });
    expect(script).toContain("$env:BB_DATA_DIR = 'C:\\Users\\o''neil\\.bb'");
    expect(script).toContain(
      "& 'C:\\node\\node.exe' 'C:\\bb\\dist\\bb-app.js' '--service' '--data-dir' 'C:\\Users\\o''neil\\.bb'",
    );
    expect(script).toContain("while ($true) {");
    const task = renderWindowsTask(
      {
        file: "C:\\d\\server-service.xml",
        kind: "task",
        name: "bb server abc",
        script: "C:\\d\\server-service.ps1",
      },
      launch("C:\\d"),
      "DESK\\ada",
    );
    expect(task).toContain("<UserId>DESK\\ada</UserId>");
    expect(task).toContain("<LogonTrigger>");
    expect(task).toContain("<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>");
    expect(task).toContain("-File &quot;C:\\d\\server-service.ps1&quot;");
  });
});

describe("serverServicePath", () => {
  it("puts the runtime's directory first and keeps system fallbacks", () => {
    expect(
      serverServicePath({
        inheritedPath: "/Users/ada/.local/bin:/usr/bin",
        platform: "darwin",
        runtimePath: "/opt/node/bin/node",
      }),
    ).toBe(
      "/opt/node/bin:/Users/ada/.local/bin:/usr/bin:/usr/local/bin:/bin:/usr/sbin:/sbin",
    );
  });
});

describe("install, find, and remove", () => {
  it("bootstraps a launchd agent and finds it by data directory", async () => {
    const { dataDir, homeDir } = await createRoot();
    const platform = host({ homeDir });
    const runner = recordingRunner();
    const result = await installServerService({
      dataDir,
      env: {
        PATH: "/usr/bin",
        [SERVER_SERVICE_PROGRAM_ENV_NAME]: formatServerServiceProgram(PROGRAM),
      },
      host: platform,
      hostDaemonPort: 39123,
      run: runner.run,
      serverBindHost: null,
      serverPort: 38886,
    });
    expect(result.unit.kind).toBe("launchd");
    expect(runner.calls).toEqual([
      `launchctl bootout gui/501 ${result.unit.file}`,
      `launchctl bootstrap gui/501 ${result.unit.file}`,
    ]);
    const plist = await readFile(result.unit.file, "utf8");
    expect(plist).toContain("<string>--service</string>");
    expect(plist).toContain(
      "<string>--host-daemon-port</string>\n    <string>39123</string>",
    );
    expect(await findServerServiceUnit(dataDir, platform)).toEqual(result.unit);
    expect(
      await findMachineServiceFile({ dataDir, homeDir, platform: "darwin" }),
    ).toBeNull();

    await removeServerServiceUnit({
      host: platform,
      run: runner.run,
      unit: result.unit,
    });
    expect(await findServerServiceUnit(dataDir, platform)).toBeNull();
  });

  it("enables a systemd user unit and turns lingering on", async () => {
    const { dataDir, homeDir } = await createRoot();
    const platform = host({
      homeDir,
      platform: "linux",
      systemdBooted: true,
    });
    const runner = recordingRunner((command, args) =>
      command === "loginctl" && args[0] === "show-user" ? "no\n" : "",
    );
    const result = await installServerService({
      dataDir,
      env: {
        PATH: "/usr/bin",
        [SERVER_SERVICE_PROGRAM_ENV_NAME]: formatServerServiceProgram(PROGRAM),
      },
      host: platform,
      hostDaemonPort: null,
      run: runner.run,
      serverBindHost: null,
      serverPort: null,
    });
    if (result.unit.kind !== "systemd") throw new Error("expected systemd");
    const service = `${result.unit.name}.service`;
    expect(runner.calls).toEqual([
      "systemctl --user show-environment",
      "systemctl --user daemon-reload",
      `systemctl --user enable ${service}`,
      `systemctl --user restart ${service}`,
      "loginctl show-user ada --property=Linger --value",
      "loginctl enable-linger ada",
    ]);
    expect(result.lingerEnabled).toBe(true);
    const unitText = await readFile(result.unit.file, "utf8");
    expect(unitText).not.toContain("--server-port");
    expect(unitText).not.toContain("--host-daemon-port");
  });

  it("reports why a bb without an installed program cannot install", async () => {
    const { dataDir, homeDir } = await createRoot();
    const platform = host({ homeDir });
    const runner = recordingRunner();
    await expect(
      installServerService({
        dataDir,
        env: {},
        host: platform,
        hostDaemonPort: null,
        run: runner.run,
        serverBindHost: null,
        serverPort: null,
      }),
    ).rejects.toThrow(ServerServiceUnsupportedError);
    expect(runner.calls).toEqual([]);
    const inspection = await inspectServerService({
      dataDir,
      env: {},
      host: platform,
      run: runner.run,
    });
    expect(inspection.unit).toBeNull();
    expect(inspection.unsupportedReason).toMatch(/installed bb/u);
  });
});

describe("failed installs", () => {
  it("removes the unit when the service manager rejects it", async () => {
    const { dataDir, homeDir } = await createRoot();
    const platform = host({
      homeDir,
      platform: "linux",
      systemdBooted: true,
    });
    const calls: string[] = [];
    const run: ServerServiceCommandRunner = (command, args) => {
      calls.push([command, ...args].join(" "));
      return args.includes("restart")
        ? Promise.reject(new Error("bad unit file setting"))
        : Promise.resolve({ stderr: "", stdout: "" });
    };
    await expect(
      installServerService({
        dataDir,
        env: {
          PATH: "/usr/bin",
          [SERVER_SERVICE_PROGRAM_ENV_NAME]:
            formatServerServiceProgram(PROGRAM),
        },
        host: platform,
        hostDaemonPort: null,
        run,
        serverBindHost: null,
        serverPort: null,
      }),
    ).rejects.toThrow(/bad unit file setting/u);
    expect(await findServerServiceUnit(dataDir, platform)).toBeNull();
    expect(calls.some((call) => call.includes("disable --now"))).toBe(true);
  });
});

describe("parseLaunchdState", () => {
  it("reads the job state from launchctl print", () => {
    expect(parseLaunchdState("\tstate = running\n\tpid = 42\n")).toBe(
      "running",
    );
    expect(parseLaunchdState("\tstate = not running\n")).toBe("stopped");
  });
});
