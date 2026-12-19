import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { createServer as createNetServer } from "node:net";
import { delimiter, dirname, join } from "node:path";
import { CLI_LAUNCHER_MARKER } from "@bb/config/cli-command";
import {
  BB_PROD_HOST_DAEMON_PORT,
  BB_PROD_SERVER_PORT,
} from "@bb/config/runtime";
import { HOST_DAEMON_SYSTEMD_SERVICE_DIRECTIVES } from "@bb/host-daemon-contract";
import {
  createProcessLifeline,
  killProcessesReferencingPath,
} from "@bb/test-helpers";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT_PATH = new URL(
  "../../src/assets/install-machine.sh",
  import.meta.url,
);
const createdDirectories: string[] = [];
const FIXTURE_ARTIFACT_DIGEST = createHash("sha256")
  .update("fixture-tarball")
  .digest("hex");

function createFixture(): { binDir: string; dataDir: string; homeDir: string } {
  const root = mkdtempSync(join(tmpdir(), "bb-install-script-test-"));
  createdDirectories.push(root);
  const binDir = join(root, "bin");
  const dataDir = join(root, "data");
  const homeDir = join(root, "home");
  mkdirSync(binDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(homeDir, { recursive: true });
  writeFileSync(join(root, "package.json"), '{"type":"commonjs"}\n');
  symlinkSync(process.execPath, join(binDir, "node"));
  writeExecutable(
    join(binDir, "sleep"),
    '#!/bin/sh\ncase "$1" in 1) exec /bin/sleep 0.1 ;; *) exec /bin/sleep "$@" ;; esac\n',
  );
  return { binDir, dataDir, homeDir };
}

async function getEphemeralPort(): Promise<number> {
  const reservation = createNetServer();
  await new Promise<void>((resolve, reject) => {
    reservation.once("error", reject);
    reservation.listen(0, "127.0.0.1", resolve);
  });
  const address = reservation.address();
  if (address === null || typeof address === "string") {
    throw new Error("Expected a TCP port");
  }
  await new Promise<void>((resolve, reject) => {
    reservation.close((error) => (error ? reject(error) : resolve()));
  });
  return address.port;
}

async function assignFixtureDaemonPort(dataDir: string): Promise<string> {
  let port: number;
  do {
    port = await getEphemeralPort();
  } while (port === BB_PROD_SERVER_PORT || port === BB_PROD_HOST_DAEMON_PORT);
  writeFileSync(join(dataDir, "host-daemon-port"), `${port}\n`);
  return String(port);
}

function writeExecutable(path: string, contents: string): void {
  writeFileSync(path, contents);
  chmodSync(path, 0o755);
}

type Fixture = ReturnType<typeof createFixture>;

function writeRestartingSystemdUser(fixture: Fixture): void {
  writeExecutable(join(fixture.binDir, "uname"), "#!/bin/sh\necho Linux\n");
  writeExecutable(
    join(fixture.binDir, "systemctl"),
    `#!/bin/sh
printf '%s\n' "$*" >>"${join(fixture.dataDir, "systemctl.log")}"
if [ "$*" = "--user restart bb-host-daemon-machine-getbb-app-host-test.service" ]; then
  port=$(sed -n '1p' "${join(fixture.dataDir, "host-daemon-port")}")
  BB_DATA_DIR="${fixture.dataDir}" "${join(fixture.dataDir, "npm/bin/bb-app")}" host-daemon --host-daemon-port "$port" --server-url https://machine.getbb.app >/dev/null 2>&1 &
  echo $! >"${join(fixture.dataDir, "service-daemon.pid")}"
fi
`,
  );
}

function createScriptEnv(
  fixture: Fixture,
  env: Record<string, string | undefined>,
): NodeJS.ProcessEnv {
  return {
    ...process.env,
    BB_DATA_DIR: fixture.dataDir,
    BB_ENROLLMENT: bootstrapBundle(),
    HOME: fixture.homeDir,
    PATH: [fixture.binDir, "/usr/bin", "/bin"].join(delimiter),
    ...env,
  };
}

function runScript(
  args: string[],
  fixture: Fixture,
  env: Record<string, string | undefined> = {},
) {
  return spawnSync("sh", [SCRIPT_PATH.pathname, ...args], {
    encoding: "utf8",
    env: createScriptEnv(fixture, env),
  });
}

const BOOTSTRAP_ARGS = ["--bootstrap-env", "BB_ENROLLMENT"];

function bootstrapBundle(serverUrl = "https://machine.getbb.app"): string {
  return JSON.stringify({
    hostId: "host-test",
    serverUrl,
    credential: "join-secret",
    expiresAt: 4102444800000,
  });
}

function writeJoinedState(
  fixture: ReturnType<typeof createFixture>,
  serverUrl = "https://machine.getbb.app",
  hostId = "host-test",
): void {
  writeFileSync(
    join(fixture.dataDir, "auth.json"),
    JSON.stringify({ hostId, hostKey: "secret", hostType: "persistent" }),
  );
  writeFileSync(
    join(fixture.dataDir, "config.json"),
    JSON.stringify({ serverUrl }),
  );
}

function createEnrollingBbAppScript(args: {
  hostId: string;
  invocationPath?: string;
  statusServerUrl?: string;
  daemonHoldSource?: string;
}): string {
  const recordInvocation =
    args.invocationPath === undefined
      ? ""
      : `fs.writeFileSync(${JSON.stringify(args.invocationPath)}, cliArgs.join("\\n") + "\\n");`;
  return `#!/usr/bin/env node
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const cliArgs = process.argv.slice(2);
const option = (name) => {
  const index = cliArgs.indexOf(name);
  return index === -1 ? undefined : cliArgs[index + 1];
};
const dataDir = process.env.BB_DATA_DIR;
const hostId = ${JSON.stringify(args.hostId)};
if (cliArgs[0] === "machine" && cliArgs[1] === "enroll") {
  const bundle = JSON.parse(process.env[option("--bootstrap-env")]);
  const enrolledUrl = new URL(bundle.serverUrl);
  if (enrolledUrl.hostname === "localhost") enrolledUrl.hostname = "127.0.0.1";
  const authPath = path.join(dataDir, "auth.json");
  if (fs.existsSync(authPath)) {
    if (JSON.parse(fs.readFileSync(authPath, "utf8")).hostId !== bundle.hostId) {
      process.stderr.write("Refusing to overwrite a different machine identity\\n");
      process.exit(1);
    }
    process.exit(0);
  }
  fs.writeFileSync(
    path.join(dataDir, "enrollment-argv"),
    JSON.stringify(cliArgs) + "\\n",
  );
  fs.writeFileSync(
    path.join(dataDir, "auth.json"),
    JSON.stringify({ hostId: bundle.hostId, hostKey: "secret" }) + "\\n",
  );
  fs.writeFileSync(
    path.join(dataDir, "config.json"),
    JSON.stringify({ serverUrl: enrolledUrl.href.replace(/\\/$/u, "") }) +
      "\\n",
  );
  process.exit(0);
}
${recordInvocation}
${args.daemonHoldSource ?? ""}
const port = Number(option("--host-daemon-port"));
const serverUrl = option("--server-url");
const statusServerUrl = ${JSON.stringify(args.statusServerUrl)} ?? serverUrl;
fs.writeFileSync(
  path.join(dataDir, "auth.json"),
  JSON.stringify({ hostId, hostKey: "secret" }) + "\\n",
);
const configPath = path.join(dataDir, "config.json");
if (!fs.existsSync(configPath)) {
  fs.writeFileSync(configPath, JSON.stringify({ serverUrl }) + "\\n");
}
const server = http.createServer((request, response) => {
  if (request.url !== "/status") {
    response.writeHead(404).end();
    return;
  }
  fs.writeFileSync(path.join(dataDir, "served-status-port"), String(port));
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({ connected: true, hostId, serverUrl: statusServerUrl }));
});
server.listen(port, "127.0.0.1");
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`;
}

function writeServerInstallTools(
  fixture: ReturnType<typeof createFixture>,
  artifactStatus: 200 | 404 | 500,
  artifactDigest = FIXTURE_ARTIFACT_DIGEST,
  transientFailures = 0,
  artifactBody = "fixture-tarball",
): void {
  const curlLog = join(fixture.dataDir, "curl.log");
  const curlConfigLog = join(fixture.dataDir, "curl-config.log");
  const curlAttemptsLog = join(fixture.dataDir, "curl-attempts.log");
  const npmLog = join(fixture.dataDir, "npm.log");
  writeExecutable(
    join(fixture.binDir, "curl"),
    `#!/bin/sh
printf '%s\n' "$*" >>"${curlLog}"
case "$*" in
  *)
    output=
    headers=
    retries=0
    unchanged=no
    case "$*" in *'If-None-Match: "sha256-${artifactDigest}"'*) unchanged=yes ;; esac
    while [ "$#" -gt 0 ]; do
      if [ "$1" = --output ]; then output=$2; shift 2
      elif [ "$1" = --dump-header ]; then headers=$2; shift 2
      elif [ "$1" = --retry ]; then retries=$2; shift 2
      elif [ "$1" = --config ]; then cat "$2" >>"${curlConfigLog}"; shift 2
      else shift
      fi
    done
    attempt=0
    while [ "$attempt" -lt '${transientFailures}' ]; do
      printf '%s\n' 504 >>"${curlAttemptsLog}"
      if [ "$attempt" -ge "$retries" ]; then
        printf '%s' 504
        exit 0
      fi
      attempt=$((attempt + 1))
    done
    printf '%s\n' '${artifactStatus}' >>"${curlAttemptsLog}"
    [ -z "$headers" ] || printf '%s\n' 'HTTP/1.1 ${artifactStatus}' 'x-bb-artifact-sha256: ${artifactDigest}' >"$headers"
    if [ "$unchanged" = yes ] && [ '${artifactStatus}' = 200 ]; then
      printf '%s' 304
    else
      [ -z "$output" ] || printf '%s' '${Buffer.from(artifactBody).toString("base64")}' | base64 --decode >"$output"
      printf '%s' '${artifactStatus}'
    fi
    ;;
esac
`,
  );
  const bbAppTemplatePath = join(fixture.dataDir, "bb-app-template");
  writeExecutable(
    bbAppTemplatePath,
    createEnrollingBbAppScript({ hostId: "host-test" }),
  );
  writeExecutable(
    join(fixture.binDir, "npm"),
    `#!/bin/sh
printf '%s\n' "$*" >>"${npmLog}"
prefix=
while [ "$#" -gt 0 ]; do
  if [ "$1" = --prefix ]; then prefix=$2; shift 2; else shift; fi
done
[ -n "$prefix" ] || exit 2
mkdir -p "$prefix/bin"
cp "${bbAppTemplatePath}" "$prefix/bin/bb-app"
chmod +x "$prefix/bin/bb-app"
cp "${bbAppTemplatePath}" "$prefix/bin/bb"
chmod +x "$prefix/bin/bb"
mkdir -p "$prefix/lib/node_modules/bb-app/host-daemon/dist"
printf '%s\n' 'fixture' >"$prefix/lib/node_modules/bb-app/host-daemon/dist/daemon-bundle.mjs"
for module in node-pty @parcel/watcher; do
  mkdir -p "$prefix/lib/node_modules/bb-app/node_modules/$module"
  if [ -z "$FAKE_NPM_SKIP_NATIVE_MODULES" ]; then
    printf '%s\n' 'module.exports = {};' >"$prefix/lib/node_modules/bb-app/node_modules/$module/index.js"
  fi
done
`,
  );
}

function writeEnrollingBbApp(
  fixture: ReturnType<typeof createFixture>,
  invocationPath: string,
  hostId = "host-test",
  statusServerUrl?: string,
  daemonHoldSource?: string,
): void {
  writeExecutable(
    join(fixture.binDir, "bb-app"),
    createEnrollingBbAppScript({
      hostId,
      invocationPath,
      statusServerUrl,
      daemonHoldSource,
    }),
  );
  writeEnrollingBb(fixture, hostId);
}

function writeEnrollingBb(
  fixture: ReturnType<typeof createFixture>,
  hostId = "host-test",
): void {
  writeExecutable(
    join(fixture.binDir, "bb"),
    createEnrollingBbAppScript({ hostId }),
  );
}

function writeCurlArtifactMock(
  fixture: ReturnType<typeof createFixture>,
  artifactStatus: number,
): void {
  writeExecutable(
    join(fixture.binDir, "curl"),
    `#!/bin/sh
output=
while [ "$#" -gt 0 ]; do
  if [ "$1" = --output ]; then output=$2; shift 2; else shift; fi
done
[ -z "$output" ] || printf '%s' 'fixture-tarball' >"$output"
printf '%s' '${artifactStatus}'
`,
  );
}

function writeUnreachableUserBus(fixture: Fixture, init: string): void {
  writeExecutable(join(fixture.binDir, "uname"), "#!/bin/sh\necho Linux\n");
  writeExecutable(join(fixture.binDir, "id"), "#!/bin/sh\necho 1000\n");
  writeExecutable(join(fixture.binDir, "ps"), `#!/bin/sh\necho ${init}\n`);
  writeExecutable(
    join(fixture.binDir, "systemd-detect-virt"),
    "#!/bin/sh\nexit 1\n",
  );
  writeExecutable(join(fixture.binDir, "systemctl"), "#!/bin/sh\nexit 1\n");
  writeExecutable(join(fixture.binDir, "loginctl"), "#!/bin/sh\nexit 1\n");
}

function serviceSettingsAddedSinceFirstUnit(unit: string): string[] {
  const lines = unit.split("\n").map((line) => line.trim());
  const start = lines.indexOf("[Service]");
  const end = lines.findIndex(
    (line, index) => index > start && line.startsWith("["),
  );
  return lines
    .slice(start + 1, end === -1 ? undefined : end)
    .filter(
      (line) =>
        line !== "" &&
        !/^(ExecStart|Environment|Restart|RestartSec)=/u.test(line),
    );
}

afterEach(async () => {
  for (const directory of createdDirectories.splice(0)) {
    await killProcessesReferencingPath(directory);
    rmSync(directory, { force: true, recursive: true });
  }
});

const describeOnPosix = process.platform === "win32" ? describe.skip : describe;

describeOnPosix("machine install script", { timeout: 15_000 }, () => {
  it.each([
    { uid: 0, unset: true },
    { uid: 501, unset: true },
    { uid: 501, unset: false },
  ])(
    "resolves an unset HOME and preserves explicit HOME: %j",
    ({ uid, unset }) => {
      const fixture = createFixture();
      const homeScript =
        'const home = require("node:os").homedir(); if (!require("node:path").isAbsolute(home)) process.exit(1); process.stdout.write(home);';
      rmSync(join(fixture.binDir, "node"));
      writeExecutable(
        join(fixture.binDir, "node"),
        `#!/bin/sh
if [ "$1" = -e ] && [ "$2" = '${homeScript}' ]; then
  : >'${join(fixture.dataDir, "resolved-home")}'
  printf '%s' '${fixture.homeDir}'
  exit 0
fi
exec '${process.execPath}' "$@"
`,
      );
      writeExecutable(join(fixture.binDir, "id"), `#!/bin/sh\necho ${uid}\n`);
      writeExecutable(join(fixture.binDir, "npm"), "#!/bin/sh\nexit 19\n");
      writeCurlArtifactMock(fixture, 404);
      const result = runScript(BOOTSTRAP_ARGS, fixture, {
        HOME: unset ? undefined : fixture.homeDir,
      });
      expect(result.status).not.toBe(0);
      expect(result.stderr).not.toContain("HOME");
      expect(existsSync(join(fixture.dataDir, "resolved-home"))).toBe(unset);
      expect(existsSync(join(fixture.homeDir, ".local/bin/bb"))).toBe(true);
      expect(existsSync(join(fixture.dataDir, "auth.json"))).toBe(false);
    },
  );

  it("rejects missing required flags with usage", () => {
    const fixture = createFixture();
    const result = runScript(["--host-id", "host-only"], fixture);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain(
      "Usage: install.sh --bootstrap-env <NAME> [--host-daemon-port <port>]",
    );
  });

  it("starts an owned daemon that has no service under launcher supervision", async () => {
    const fixture = createFixture();
    mkdirSync(join(fixture.homeDir, ".bb-machines", "owned"), {
      recursive: true,
    });
    const dataDir = realpathSync(
      join(fixture.homeDir, ".bb-machines", "owned"),
    );
    writeJoinedState({ ...fixture, dataDir });
    await assignFixtureDaemonPort(dataDir);
    const invocationPath = join(dataDir, "invocation");
    mkdirSync(join(dataDir, "npm", "bin"), { recursive: true });
    writeExecutable(
      join(dataDir, "npm", "bin", "bb-app"),
      createEnrollingBbAppScript({ hostId: "host-test", invocationPath }),
    );

    const started = runScript(
      ["--start", "--host-id", "host-test", "--data-dir", dataDir],
      fixture,
    );

    expect(started.status, started.stderr).toBe(0);
    expect(readFileSync(invocationPath, "utf8").trim().split("\n")).toEqual([
      "host-daemon",
      "--auto-update",
      "--supervise",
      "--host-daemon-port",
      readFileSync(join(dataDir, "host-daemon-port"), "utf8").trim(),
      "--server-url",
      "https://machine.getbb.app",
    ]);
  });

  it("stops and uninstalls an owned Linux service through installer flags", () => {
    const fixture = createFixture();
    mkdirSync(join(fixture.homeDir, ".bb-machines", "owned"), {
      recursive: true,
    });
    const dataDir = realpathSync(
      join(fixture.homeDir, ".bb-machines", "owned"),
    );
    writeJoinedState({ ...fixture, dataDir });
    writeFileSync(join(dataDir, "host-daemon-port"), "40000\n");
    const serviceDir = join(fixture.homeDir, ".config", "systemd", "user");
    const serviceName = "bb-host-daemon-machine-getbb-app-host-test.service";
    const servicePath = join(serviceDir, serviceName);
    mkdirSync(serviceDir, { recursive: true });
    writeFileSync(
      servicePath,
      `[Service]\nEnvironment="BB_DATA_DIR=${dataDir}"\n`,
    );
    writeExecutable(
      join(fixture.binDir, "uname"),
      "#!/bin/sh\nprintf '%s\\n' Linux\n",
    );
    const systemctlLog = join(fixture.homeDir, "systemctl.log");
    writeExecutable(
      join(fixture.binDir, "systemctl"),
      `#!/bin/sh\nprintf '%s\\n' "$*" >>${JSON.stringify(systemctlLog)}\n`,
    );
    const stopped = runScript(
      ["--stop", "--host-id", "host-test", "--data-dir", dataDir],
      fixture,
    );
    expect(stopped.status, stopped.stderr).toBe(0);
    expect(existsSync(dataDir)).toBe(true);
    expect(readFileSync(systemctlLog, "utf8")).toContain(
      `--user stop ${serviceName}`,
    );
    const uninstalled = runScript(
      ["--uninstall", "--host-id", "host-test", "--data-dir", dataDir],
      fixture,
    );
    expect(uninstalled.status, uninstalled.stderr).toBe(0);
    expect(existsSync(dataDir)).toBe(false);
    expect(readFileSync(systemctlLog, "utf8")).toContain(
      `--user disable --now ${serviceName}`,
    );
  });

  it("stops and uninstalls a Linux service after a server move rewrote its server URL", () => {
    const fixture = createFixture();
    mkdirSync(join(fixture.homeDir, ".bb-machines", "machine.getbb.app"), {
      recursive: true,
    });
    const dataDir = realpathSync(
      join(fixture.homeDir, ".bb-machines", "machine.getbb.app"),
    );
    writeJoinedState(
      { ...fixture, dataDir },
      "https://desk.tailnet.example:38886",
    );
    writeFileSync(join(dataDir, "host-daemon-port"), "40000\n");
    const serviceDir = join(fixture.homeDir, ".config", "systemd", "user");
    const serviceName = "bb-host-daemon-machine-getbb-app-host-test.service";
    const servicePath = join(serviceDir, serviceName);
    const otherServiceName = "bb-host-daemon-other-example-host-test.service";
    mkdirSync(serviceDir, { recursive: true });
    writeFileSync(
      servicePath,
      `[Service]\nExecStart="node" "bb-app" host-daemon --server-url "https://desk.tailnet.example:38886"\nEnvironment="BB_DATA_DIR=${dataDir}"\n`,
    );
    writeFileSync(
      join(serviceDir, otherServiceName),
      `[Service]\nEnvironment="BB_DATA_DIR=${dataDir}-other"\n`,
    );
    writeExecutable(
      join(fixture.binDir, "uname"),
      "#!/bin/sh\nprintf '%s\\n' Linux\n",
    );
    const systemctlLog = join(fixture.homeDir, "systemctl.log");
    writeExecutable(
      join(fixture.binDir, "systemctl"),
      `#!/bin/sh\nprintf '%s\\n' "$*" >>${JSON.stringify(systemctlLog)}\n`,
    );

    const stopped = runScript(
      ["--stop", "--host-id", "host-test", "--data-dir", dataDir],
      fixture,
    );
    expect(stopped.status, stopped.stderr).toBe(0);
    expect(readFileSync(systemctlLog, "utf8")).toBe(
      `--user stop ${serviceName}\n`,
    );

    const uninstalled = runScript(
      ["--uninstall", "--host-id", "host-test", "--data-dir", dataDir],
      fixture,
    );
    expect(uninstalled.status, uninstalled.stderr).toBe(0);
    expect(existsSync(dataDir)).toBe(false);
    expect(existsSync(servicePath)).toBe(false);
    expect(existsSync(join(serviceDir, otherServiceName))).toBe(true);
    expect(readFileSync(systemctlLog, "utf8")).toBe(
      `--user stop ${serviceName}\n--user disable --now ${serviceName}\n--user daemon-reload\n`,
    );
  });

  it("boots out a macOS launch agent after a server move rewrote its server URL", () => {
    const fixture = createFixture();
    mkdirSync(join(fixture.homeDir, ".bb-machines", "machine.getbb.app"), {
      recursive: true,
    });
    const dataDir = realpathSync(
      join(fixture.homeDir, ".bb-machines", "machine.getbb.app"),
    );
    writeJoinedState({ ...fixture, dataDir }, "https://desk.tailnet.example");
    writeFileSync(join(dataDir, "host-daemon-port"), "40000\n");
    const agentDir = join(fixture.homeDir, "Library", "LaunchAgents");
    const agentPath = join(
      agentDir,
      "app.getbb.host-daemon.machine-getbb-app-host-test.plist",
    );
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(
      agentPath,
      `<plist><dict><key>EnvironmentVariables</key><dict><key>BB_DATA_DIR</key><string>${dataDir}</string></dict></dict></plist>\n`,
    );
    writeExecutable(join(fixture.binDir, "uname"), "#!/bin/sh\necho Darwin\n");
    const launchctlLog = join(fixture.homeDir, "launchctl.log");
    writeExecutable(
      join(fixture.binDir, "launchctl"),
      `#!/bin/sh\nprintf '%s\\n' "$*" >>${JSON.stringify(launchctlLog)}\n`,
    );

    const stopped = runScript(
      ["--stop", "--host-id", "host-test", "--data-dir", dataDir],
      fixture,
    );

    expect(stopped.status, stopped.stderr).toBe(0);
    expect(readFileSync(launchctlLog, "utf8")).toBe(
      `bootout gui/${process.getuid?.()} ${agentPath}\n`,
    );
  });

  it("refuses lifecycle actions when several services reference the machine data directory", () => {
    const fixture = createFixture();
    mkdirSync(join(fixture.homeDir, ".bb-machines", "machine.getbb.app"), {
      recursive: true,
    });
    const dataDir = realpathSync(
      join(fixture.homeDir, ".bb-machines", "machine.getbb.app"),
    );
    writeJoinedState({ ...fixture, dataDir }, "https://desk.tailnet.example");
    writeFileSync(join(dataDir, "host-daemon-port"), "40000\n");
    const serviceDir = join(fixture.homeDir, ".config", "systemd", "user");
    mkdirSync(serviceDir, { recursive: true });
    for (const serviceName of [
      "bb-host-daemon-machine-getbb-app-host-test.service",
      "bb-host-daemon-machine-getbb-app.service",
    ]) {
      writeFileSync(
        join(serviceDir, serviceName),
        `[Service]\nEnvironment="BB_DATA_DIR=${dataDir}"\n`,
      );
    }
    writeExecutable(
      join(fixture.binDir, "uname"),
      "#!/bin/sh\nprintf '%s\\n' Linux\n",
    );
    const systemctlLog = join(fixture.homeDir, "systemctl.log");
    writeExecutable(
      join(fixture.binDir, "systemctl"),
      `#!/bin/sh\nprintf '%s\\n' "$*" >>${JSON.stringify(systemctlLog)}\n`,
    );

    const uninstalled = runScript(
      ["--uninstall", "--host-id", "host-test", "--data-dir", dataDir],
      fixture,
    );

    expect(uninstalled.status).toBe(1);
    expect(uninstalled.stderr).toContain(
      "Machine data directory is referenced by several services.",
    );
    expect(existsSync(dataDir)).toBe(true);
    expect(existsSync(systemctlLog)).toBe(false);
  });

  function createFixtureWithoutNode(): Fixture {
    const fixture = createFixture();
    rmSync(join(fixture.binDir, "node"));
    symlinkSync("/bin/sh", join(fixture.binDir, "sh"));
    symlinkSync("/bin/cat", join(fixture.binDir, "cat"));
    return fixture;
  }

  it("reports a missing Node.js before reading the bootstrap bundle", () => {
    const fixture = createFixtureWithoutNode();
    const result = runScript(BOOTSTRAP_ARGS, fixture, { PATH: fixture.binDir });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("bb-app requires Node.js 22.19 or newer");
    expect(result.stderr).toContain("Version managers such as mise");
    expect(result.stderr).not.toContain("Usage:");
    expect(existsSync(join(fixture.dataDir, "auth.json"))).toBe(false);
  });

  it("still reports wrong arguments as usage when Node.js is missing", () => {
    const fixture = createFixtureWithoutNode();
    const result = runScript(["--adopt"], fixture, { PATH: fixture.binDir });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain("Usage: install.sh --bootstrap-env <NAME>");
  });

  it("rejects an invalid explicit host-daemon port", () => {
    const fixture = createFixture();
    const result = runScript(
      [...BOOTSTRAP_ARGS, "--host-daemon-port", "0"],
      fixture,
    );

    expect(result.status).toBe(2);
    expect(result.stderr).toContain(
      "--host-daemon-port must be an integer between 1 and 65535",
    );
  });

  it("rejects a bootstrap bundle carrying an unusable server URL", () => {
    const fixture = createFixture();
    const result = runScript(BOOTSTRAP_ARGS, fixture, {
      BB_ENROLLMENT: bootstrapBundle("not-a-url"),
    });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain("Usage: install.sh --bootstrap-env <NAME>");
    expect(result.stderr).not.toContain("TypeError");
    expect(existsSync(join(fixture.dataDir, "auth.json"))).toBe(false);
  });

  it("prefers the newly installed CLI and honors an explicit machine directory", () => {
    const fixture = createFixture();
    writeServerInstallTools(fixture, 200);
    writeExecutable(join(fixture.binDir, "npm"), "#!/bin/sh\nexit 19\n");
    runScript(BOOTSTRAP_ARGS, fixture, { BB_INSTALL_SKIP_SERVICE: "1" });
    const olderCli = join(
      fixture.homeDir,
      ".bb-machines",
      "older",
      "npm",
      "bin",
      "bb",
    );
    mkdirSync(dirname(olderCli), { recursive: true });
    writeExecutable(olderCli, "#!/bin/sh\necho wrong-installation\n");
    const installedCli = join(fixture.dataDir, "npm", "bin", "bb");
    mkdirSync(dirname(installedCli), { recursive: true });
    writeExecutable(installedCli, '#!/bin/sh\nprintf "%s" "$BB_DATA_DIR"\n');
    const shim = join(fixture.homeDir, ".local", "bin", "bb");
    const explicit = spawnSync(
      shim,
      ["machine", "uninstall", "--host-id", "host-test"],
      { env: createScriptEnv(fixture, {}), encoding: "utf8" },
    );
    expect(explicit.status).toBe(0);
    expect(explicit.stdout).toBe(fixture.dataDir);
    writeExecutable(installedCli, "#!/bin/sh\necho current-installation\n");
    const env = createScriptEnv(fixture, {});
    delete env.BB_DATA_DIR;
    const selected = spawnSync(shim, ["machine", "enroll"], {
      env,
      encoding: "utf8",
    });
    expect(selected.status).toBe(0);
    expect(selected.stdout.trim()).toBe("current-installation");
  });

  it("routes the machine shim to the launcher bb maintains after in-app updates", () => {
    const fixture = createFixture();
    writeServerInstallTools(fixture, 200);
    writeExecutable(join(fixture.binDir, "npm"), "#!/bin/sh\nexit 19\n");
    runScript(BOOTSTRAP_ARGS, fixture, { BB_INSTALL_SKIP_SERVICE: "1" });
    const writeCli = (path: string, output: string) => {
      mkdirSync(dirname(path), { recursive: true });
      writeExecutable(path, `#!/bin/sh\necho ${output}\n`);
    };
    writeCli(join(fixture.dataDir, "npm", "bin", "bb"), "enrollment-package");
    const launcher = join(fixture.dataDir, "bin", "bb");
    writeCli(launcher, "updated-launcher");
    const otherDir = join(fixture.homeDir, ".bb-machines", "other");
    writeCli(join(otherDir, "npm", "bin", "bb"), "other-package");
    writeCli(join(otherDir, "bin", "bb"), "other-launcher");
    const shim = join(fixture.homeDir, ".local", "bin", "bb");
    const env = createScriptEnv(fixture, {});
    delete env.BB_DATA_DIR;
    const runShim = (extraEnv: NodeJS.ProcessEnv) => {
      const result = spawnSync(shim, ["--version"], {
        env: { ...env, ...extraEnv },
        encoding: "utf8",
      });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.trim();
    };

    expect(runShim({})).toBe("updated-launcher");
    expect(runShim({ BB_DATA_DIR: otherDir })).toBe("other-launcher");
    rmSync(launcher);
    rmSync(join(fixture.dataDir, "npm"), { recursive: true });
    expect(runShim({})).toBe("other-launcher");
  });

  it("points the data dir's bb launcher at the machine package unless a running bb owns it", () => {
    const fixture = createFixture();
    writeServerInstallTools(fixture, 200);
    const install = () => {
      const result = runScript(BOOTSTRAP_ARGS, fixture, {
        BB_INSTALL_SKIP_SERVICE: "1",
      });
      expect(result.status, result.stderr).toBe(0);
    };
    const launcher = join(fixture.dataDir, "bin", "bb");
    const shim = join(fixture.homeDir, ".local", "bin", "bb");
    const runShim = () => {
      const result = spawnSync(shim, ["--version"], {
        env: createScriptEnv(fixture, {}),
        encoding: "utf8",
      });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.trim();
    };

    install();
    writeExecutable(
      join(fixture.dataDir, "npm", "bin", "bb"),
      "#!/bin/sh\necho machine-package\n",
    );
    expect(readFileSync(launcher, "utf8")).toContain(CLI_LAUNCHER_MARKER);
    expect(runShim()).toBe("machine-package");

    writeExecutable(
      launcher,
      `#!/bin/sh\n# ${CLI_LAUNCHER_MARKER}\necho running-app\n`,
    );
    install();
    expect(runShim()).toBe("running-app");

    writeFileSync(join(fixture.dataDir, "server-moved.json"), "{}\n");
    install();
    expect(runShim()).toBe("machine-package");

    const foreign = "#!/bin/sh\necho someone-else\n";
    writeExecutable(launcher, foreign);
    install();
    expect(readFileSync(launcher, "utf8")).toBe(foreign);
  });

  it("publishes cleanup before package installation can fail", () => {
    const fixture = createFixture();
    writeServerInstallTools(fixture, 200);
    writeExecutable(join(fixture.binDir, "npm"), "#!/bin/sh\nexit 19\n");
    const result = runScript(BOOTSTRAP_ARGS, fixture, {
      BB_INSTALL_SKIP_SERVICE: "1",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Could not install bb-app");
    const shim = join(fixture.homeDir, ".local", "bin", "bb");
    expect(existsSync(shim)).toBe(true);
    const cleanup = spawnSync(
      shim,
      ["machine", "uninstall", "--host-id", "host-test"],
      { env: createScriptEnv(fixture, {}), encoding: "utf8" },
    );
    expect(cleanup.status, cleanup.stderr).toBe(0);
    expect(existsSync(join(fixture.dataDir, "auth.json"))).toBe(false);
    expect(existsSync(join(fixture.dataDir, "install-daemon.pid"))).toBe(false);
  });

  it.each([{ container: false }, { container: true }])(
    "enrolls privately with portable service selection (%j)",
    ({ container }) => {
      const fixture = createFixture();
      writeCurlArtifactMock(fixture, 404);
      writeEnrollingBbApp(
        fixture,
        join(fixture.dataDir, "daemon-invocation"),
        "host-test",
      );
      writeExecutable(
        join(fixture.binDir, "bb"),
        `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const bundle = JSON.parse(process.env.BB_ENROLLMENT);
fs.writeFileSync(path.join(process.env.BB_DATA_DIR, "enrollment-argv"), JSON.stringify(process.argv.slice(2)));
fs.writeFileSync(path.join(process.env.BB_DATA_DIR, "auth.json"), JSON.stringify({hostId: bundle.hostId, hostKey: "durable-test"}));
fs.writeFileSync(path.join(process.env.BB_DATA_DIR, "config.json"), JSON.stringify({serverUrl: bundle.serverUrl}));
`,
      );
      if (container) {
        writeExecutable(
          join(fixture.binDir, "uname"),
          "#!/bin/sh\necho Linux\n",
        );
        writeExecutable(join(fixture.binDir, "id"), "#!/bin/sh\necho 0\n");
        writeExecutable(
          join(fixture.binDir, "ps"),
          "#!/bin/sh\necho systemd\n",
        );
        writeExecutable(
          join(fixture.binDir, "systemd-detect-virt"),
          "#!/bin/sh\nexit 0\n",
        );
        writeExecutable(
          join(fixture.binDir, "systemctl"),
          "#!/bin/sh\nexit 1\n",
        );
      }
      const result = runScript(["--bootstrap-env", "TEST_BUNDLE"], fixture, {
        BB_INSTALL_SKIP_SERVICE: container ? "0" : "1",
        TEST_BUNDLE: JSON.stringify({
          hostId: "host-test",
          serverUrl: "https://machine.getbb.app",
          credential: "private-bootstrap-test",
          expiresAt: Date.now() + 60_000,
        }),
      });
      expect(result.status, result.stderr).toBe(0);
      expect(
        JSON.parse(
          readFileSync(join(fixture.dataDir, "enrollment-argv"), "utf8"),
        ),
      ).toEqual(["machine", "enroll", "--bootstrap-env", "BB_ENROLLMENT"]);
      expect(result.stdout + result.stderr).not.toContain(
        "private-bootstrap-test",
      );
      expect(
        spawnSync("sh", ["-n", join(fixture.homeDir, ".local/bin/bb")]).status,
      ).toBe(0);
    },
  );

  it("uses bb-app from PATH and enrolls from the private bootstrap bundle", async () => {
    const fixture = createFixture();
    const port = await assignFixtureDaemonPort(fixture.dataDir);
    const invocationPath = join(fixture.dataDir, "invocation");
    writeCurlArtifactMock(fixture, 404);
    writeEnrollingBbApp(fixture, invocationPath);
    const result = runScript(BOOTSTRAP_ARGS, fixture, {
      BB_INSTALL_SKIP_SERVICE: "1",
    });

    expect(result.status, result.stderr).toBe(0);
    expect(
      readFileSync(join(fixture.dataDir, "served-status-port"), "utf8"),
    ).toBe(port);
    expect(
      JSON.parse(
        readFileSync(join(fixture.dataDir, "enrollment-argv"), "utf8"),
      ),
    ).toEqual(["machine", "enroll", "--bootstrap-env", "BB_ENROLLMENT"]);
    expect(result.stdout + result.stderr).not.toContain("join-secret");
    expect(readFileSync(invocationPath, "utf8").trim().split("\n")).toEqual([
      "host-daemon",
      "--auto-update",
      "--supervise",
      "--host-daemon-port",
      port,
      "--server-url",
      "https://machine.getbb.app",
    ]);
    expect(
      JSON.parse(readFileSync(join(fixture.dataDir, "auth.json"), "utf8")),
    ).toEqual({ hostId: "host-test", hostKey: "secret" });
  });

  it("starts the daemon for an existing enrollment when service setup is skipped", () => {
    const fixture = createFixture();
    const invocationPath = join(fixture.dataDir, "invocation");
    const daemonPidPath = join(fixture.dataDir, "install-daemon.pid");
    writeCurlArtifactMock(fixture, 404);
    writeEnrollingBbApp(fixture, invocationPath);
    writeJoinedState(fixture);

    const result = runScript(BOOTSTRAP_ARGS, fixture, {
      BB_INSTALL_SKIP_SERVICE: "1",
    });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("already joined");
    expect(existsSync(daemonPidPath)).toBe(true);
    expect(readFileSync(invocationPath, "utf8").trim().split("\n")).toEqual([
      "host-daemon",
      "--auto-update",
      "--supervise",
      "--host-daemon-port",
      readFileSync(join(fixture.dataDir, "host-daemon-port"), "utf8").trim(),
      "--server-url",
      "https://machine.getbb.app",
    ]);
  });

  it("restarts its own running daemon on reconnect when service setup is skipped", async () => {
    const fixture = createFixture();
    const invocationPath = join(fixture.dataDir, "invocation");
    const daemonPidPath = join(fixture.dataDir, "install-daemon.pid");
    const lifeline = await createProcessLifeline();
    writeCurlArtifactMock(fixture, 404);
    writeEnrollingBbApp(
      fixture,
      invocationPath,
      "host-test",
      undefined,
      lifeline.holdSource("daemon"),
    );
    const reconnectEnv = {
      BB_DATA_DIR: "",
      BB_INSTALL_SKIP_SERVICE: "1",
      BB_ENROLLMENT: JSON.stringify({
        ...JSON.parse(bootstrapBundle()),
        reconnect: true,
        dataDir: fixture.dataDir,
      }),
    };
    const readPid = () => Number(readFileSync(daemonPidPath, "utf8"));
    try {
      const installed = runScript(BOOTSTRAP_ARGS, fixture, {
        BB_INSTALL_SKIP_SERVICE: "1",
      });
      expect(installed.status, installed.stderr).toBe(0);
      const [first] = await lifeline.waitForHolders(1);
      expect(readPid()).toBe(first?.pid);

      const reconnected = runScript(BOOTSTRAP_ARGS, fixture, reconnectEnv);
      expect(reconnected.status, reconnected.stderr).toBe(0);
      expect(reconnected.stdout).toContain("Stopped the host daemon");
      await first?.exited;
      const [, restarted] = await lifeline.waitForHolders(2);
      expect(restarted?.alive()).toBe(true);
      expect(readPid()).toBe(restarted?.pid);

      rmSync(daemonPidPath);
      const unowned = runScript(BOOTSTRAP_ARGS, fixture, reconnectEnv);
      expect(unowned.status).toBe(1);
      expect(unowned.stdout + unowned.stderr).toContain(
        "this installer did not start",
      );
      const port = readFileSync(
        join(fixture.dataDir, "host-daemon-port"),
        "utf8",
      ).trim();
      const status = await fetch(`http://127.0.0.1:${port}/status`);
      expect(await status.json()).toMatchObject({ hostId: "host-test" });
      expect(restarted?.alive()).toBe(true);
      expect(lifeline.holders).toHaveLength(2);
    } finally {
      await lifeline.close();
    }
  });

  it("accepts the daemon's normalized loopback server URL", () => {
    const fixture = createFixture();
    const invocationPath = join(fixture.dataDir, "invocation");
    writeCurlArtifactMock(fixture, 404);
    writeEnrollingBbApp(
      fixture,
      invocationPath,
      "host-test",
      "http://127.0.0.1:20101",
    );
    const result = runScript(BOOTSTRAP_ARGS, fixture, {
      BB_ENROLLMENT: bootstrapBundle("http://localhost:20101"),
      BB_INSTALL_SKIP_SERVICE: "1",
    });

    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(invocationPath, "utf8").trim().split("\n")).toEqual([
      "host-daemon",
      "join",
      "--auto-update",
      "--host-daemon-port",
      readFileSync(join(fixture.dataDir, "host-daemon-port"), "utf8").trim(),
      "--host-id",
      "host-test",
      "--server-url",
      "http://localhost:20101",
    ]);
  });

  it("installs the server tarball even when a same-version bb-app is on PATH", () => {
    const fixture = createFixture();
    writeServerInstallTools(fixture, 200);
    writeExecutable(join(fixture.binDir, "bb-app"), "#!/bin/sh\nexit 99\n");
    const result = runScript(BOOTSTRAP_ARGS, fixture, {
      BB_INSTALL_SKIP_SERVICE: "1",
    });

    expect(result.status, result.stderr).toBe(0);
    const npmInvocation = readFileSync(
      join(fixture.dataDir, "npm.log"),
      "utf8",
    );
    expect(npmInvocation).toMatch(
      /^install -g --allow-scripts=better-sqlite3,node-pty,@parcel\/watcher --prefix \/.*\/data\/npm \/.*bb-app\..*\.tgz$/mu,
    );
  });

  it("prefers the server-matched tarball when bb-app is absent", () => {
    const fixture = createFixture();
    writeServerInstallTools(fixture, 200);
    const result = runScript(BOOTSTRAP_ARGS, fixture, {
      BB_INSTALL_SKIP_SERVICE: "1",
    });

    expect(result.status, result.stderr).toBe(0);
    const npmInvocation = readFileSync(
      join(fixture.dataDir, "npm.log"),
      "utf8",
    );
    expect(npmInvocation).toMatch(
      /^install -g --allow-scripts=better-sqlite3,node-pty,@parcel\/watcher --prefix \/.*\/data\/npm \/.*bb-app\..*\.tgz$/mu,
    );
    expect(npmInvocation).not.toContain("bb-app\n");
    expect(readFileSync(join(fixture.dataDir, "curl.log"), "utf8")).toContain(
      "--silent --show-error --location --connect-timeout 10 --max-time 300 --retry 3",
    );
    expect(result.stdout).toContain(
      "Setting up this machine as host-test for https://machine.getbb.app",
    );
    expect(result.stdout).toContain("\n  bb machine setup\n\n");
    expect(result.stdout).toContain(
      "  ○  Setting up this machine as host-test for https://machine.getbb.app",
    );
    expect(result.stdout).toContain(
      "Downloading the server's bb-app package (timeout: 5 minutes)",
    );
    expect(result.stdout).toContain(
      "  ✓  Downloaded the server's bb-app package",
    );
    expect(result.stdout).toContain(
      "  ○  Installing the server's bb-app build",
    );
    expect(result.stdout).toContain("  ✓  Installed the server's bb-app build");
    expect(result.stdout).toContain("Waiting for the host daemon to connect");
    expect(result.stdout).toContain("Host daemon output is logged to");
  });

  it.each([
    [
      JSON.stringify({
        message:
          "The server ran out of disk space while preparing the host package. Check the server logs for diagnostic ID test-123, then retry installation.",
      }),
      "Server: The server ran out of disk space while preparing the host package. Check the server logs for diagnostic ID test-123, then retry installation.",
    ],
    ["<html>upstream failure</html>", null],
    ["{invalid json", null],
  ])("handles failed package response %s", (body, expected) => {
    const fixture = createFixture();
    writeServerInstallTools(fixture, 500, FIXTURE_ARTIFACT_DIGEST, 0, body);
    const result = runScript(BOOTSTRAP_ARGS, fixture, {
      BB_INSTALL_SKIP_SERVICE: "1",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("HTTP 500");
    if (expected !== null) expect(result.stderr).toContain(expected);
    else expect(result.stderr).not.toContain("Server:");
    expect(existsSync(join(fixture.dataDir, "npm.log"))).toBe(false);
  });

  it("retries a transient server artifact download failure", () => {
    const fixture = createFixture();
    writeServerInstallTools(fixture, 200, FIXTURE_ARTIFACT_DIGEST, 1);

    const result = runScript(BOOTSTRAP_ARGS, fixture, {
      BB_INSTALL_SKIP_SERVICE: "1",
    });

    expect(result.status, result.stderr).toBe(0);
    expect(
      readFileSync(join(fixture.dataDir, "curl-attempts.log"), "utf8")
        .trim()
        .split("\n"),
    ).toEqual(["504", "200"]);
    expect(result.stdout).toContain("Downloaded the server's bb-app package");
  });

  it("skips downloading and installing an identical host artifact", () => {
    const fixture = createFixture();
    writeServerInstallTools(fixture, 200);
    const first = runScript(BOOTSTRAP_ARGS, fixture, {
      BB_INSTALL_SKIP_SERVICE: "1",
    });
    expect(first.status, first.stderr).toBe(0);

    const second = runScript(BOOTSTRAP_ARGS, fixture, {
      BB_INSTALL_SKIP_SERVICE: "1",
    });

    expect(second.status, second.stderr).toBe(0);
    expect(second.stdout).toContain(
      "The identical server host artifact is already installed",
    );
    expect(
      readFileSync(join(fixture.dataDir, "host-artifact.sha256"), "utf8"),
    ).toBe(`${FIXTURE_ARTIFACT_DIGEST}\n`);
    expect(
      readFileSync(join(fixture.dataDir, "npm.log"), "utf8").trim().split("\n"),
    ).toHaveLength(1);
    expect(readFileSync(join(fixture.dataDir, "curl.log"), "utf8")).toContain(
      `If-None-Match: "sha256-${FIXTURE_ARTIFACT_DIGEST}"`,
    );
  });

  it("rejects a server host artifact whose digest does not match", () => {
    const fixture = createFixture();
    writeServerInstallTools(fixture, 200, "a".repeat(64));

    const result = runScript(BOOTSTRAP_ARGS, fixture, {
      BB_INSTALL_SKIP_SERVICE: "1",
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("failed SHA-256 verification");
    expect(existsSync(join(fixture.dataDir, "npm.log"))).toBe(false);
    expect(existsSync(join(fixture.dataDir, "host-artifact.sha256"))).toBe(
      false,
    );
  });

  it("falls back to npm only when the server artifact returns 404", () => {
    const fixture = createFixture();
    writeServerInstallTools(fixture, 404);
    const result = runScript(BOOTSTRAP_ARGS, fixture, {
      BB_INSTALL_SKIP_SERVICE: "1",
    });

    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(fixture.dataDir, "npm.log"), "utf8")).toMatch(
      /^install -g --allow-scripts=better-sqlite3,node-pty,@parcel\/watcher --prefix \/.*\/data\/npm bb-app\n$/u,
    );
  });

  it("fails loudly when npm skipped the native add-on install scripts", () => {
    const fixture = createFixture();
    writeServerInstallTools(fixture, 200);
    const result = runScript(BOOTSTRAP_ARGS, fixture, {
      BB_INSTALL_SKIP_SERVICE: "1",
      FAKE_NPM_SKIP_NATIVE_MODULES: "1",
    });

    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(
      "npm installed bb-app, but its host native add-ons (node-pty, @parcel/watcher) did not load.",
    );
    expect(result.stderr).toContain(
      "npm_config_allow_scripts=better-sqlite3,node-pty,@parcel/watcher",
    );
    expect(existsSync(join(fixture.dataDir, "install-daemon.pid"))).toBe(false);
  });

  it("defaults the data dir to a per-server directory under ~/.bb-machines", () => {
    const fixture = createFixture();
    writeServerInstallTools(fixture, 200);
    const result = runScript(BOOTSTRAP_ARGS, fixture, {
      BB_DATA_DIR: "",
      BB_INSTALL_SKIP_SERVICE: "1",
    });

    expect(result.status, result.stderr).toBe(0);
    const defaultDataDir = join(
      fixture.homeDir,
      ".bb-machines/machine.getbb.app",
    );
    expect(
      JSON.parse(readFileSync(join(defaultDataDir, "auth.json"), "utf8")),
    ).toMatchObject({ hostId: "host-test" });
  });

  it("refuses a data dir enrolled for a different host instead of faking success", () => {
    const fixture = createFixture();
    writeCurlArtifactMock(fixture, 404);
    writeExecutable(join(fixture.binDir, "bb-app"), "#!/bin/sh\nexit 99\n");
    writeEnrollingBb(fixture);
    writeJoinedState(fixture, "https://machine.getbb.app", "host-other");
    const result = runScript(BOOTSTRAP_ARGS, fixture, {
      BB_INSTALL_SKIP_SERVICE: "1",
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "belongs to machine host-other, not host-test",
    );
    expect(result.stdout).not.toContain("Downloading");
    expect(existsSync(join(fixture.dataDir, "install-daemon.pid"))).toBe(false);
  });

  it("refuses a reconnect before downloading on a computer without that machine", () => {
    const fixture = createFixture();
    writeServerInstallTools(fixture, 200);
    const missingDir = join(fixture.homeDir, "elsewhere");
    const result = runScript(BOOTSTRAP_ARGS, fixture, {
      BB_DATA_DIR: "",
      BB_ENROLLMENT: JSON.stringify({
        ...JSON.parse(bootstrapBundle()),
        reconnect: true,
        dataDir: missingDir,
      }),
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `Machine host-test is not installed in ${missingDir} on this computer.`,
    );
    expect(result.stdout).not.toContain("Downloading");
    expect(existsSync(missingDir)).toBe(false);
  });

  it("adopts an enrolled data directory as a launch agent without enrolling it again", () => {
    const fixture = createFixture();
    writeFileSync(
      join(fixture.dataDir, "auth.json"),
      JSON.stringify({ hostId: "host-test", hostKey: "secret" }),
    );
    writeFileSync(
      join(fixture.dataDir, "config.json"),
      JSON.stringify({
        serverUrl: "https://machine.getbb.app/",
        serverHeaders: { "x-bb-connect-machine": "machine-credential" },
      }),
    );
    writeServerInstallTools(fixture, 200);
    writeExecutable(join(fixture.binDir, "uname"), "#!/bin/sh\necho Darwin\n");
    writeExecutable(
      join(fixture.binDir, "launchctl"),
      `#!/bin/sh
if [ "$1" = bootstrap ]; then
  port=$(sed -n '1p' "${join(fixture.dataDir, "host-daemon-port")}")
  BB_DATA_DIR="${fixture.dataDir}" "${join(fixture.dataDir, "npm/bin/bb-app")}" host-daemon --host-daemon-port "$port" --server-url https://machine.getbb.app >/dev/null 2>&1 &
  echo $! >"${join(fixture.dataDir, "service-daemon.pid")}"
fi
`,
    );

    const result = runScript(
      ["--adopt", "--data-dir", fixture.dataDir],
      fixture,
      { BB_DATA_DIR: undefined, BB_ENROLLMENT: undefined },
    );

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(
      "Setting up this machine as host-test for https://machine.getbb.app",
    );
    expect(result.stdout).toContain("already joined");
    expect(result.stdout).toContain("  ●  bb machine is ready");
    expect(existsSync(join(fixture.dataDir, "enrollment-argv"))).toBe(false);
    expect(
      readFileSync(join(fixture.dataDir, "curl-config.log"), "utf8"),
    ).toContain('header = "x-bb-connect-machine: machine-credential"');
    const plist = readFileSync(
      join(
        fixture.homeDir,
        "Library/LaunchAgents/app.getbb.host-daemon.machine-getbb-app-host-test.plist",
      ),
      "utf8",
    );
    expect(plist).toContain(
      `<key>BB_DATA_DIR</key><string>${fixture.dataDir}</string>`,
    );
    expect(plist).toContain("<string>--auto-update</string>");
    expect(plist).toContain("<string>https://machine.getbb.app</string>");
  });

  it("sends a legacy machine credential when adopting a data directory", () => {
    const fixture = createFixture();
    writeFileSync(
      join(fixture.dataDir, "auth.json"),
      JSON.stringify({ hostId: "host-test", hostKey: "secret" }),
    );
    writeFileSync(
      join(fixture.dataDir, "config.json"),
      JSON.stringify({
        serverUrl: "https://machine.getbb.app",
        machineCredential: "legacy-credential",
      }),
    );
    writeServerInstallTools(fixture, 200);

    const result = runScript(
      ["--adopt", "--data-dir", fixture.dataDir],
      fixture,
      { BB_ENROLLMENT: undefined, BB_INSTALL_SKIP_SERVICE: "1" },
    );

    expect(result.status, result.stderr).toBe(0);
    expect(
      readFileSync(join(fixture.dataDir, "curl-config.log"), "utf8"),
    ).toContain('header = "x-bb-connect-machine: legacy-credential"');
  });

  it.each([
    { name: "without a data directory", args: ["--adopt"] },
    {
      name: "with a bootstrap bundle",
      args: ["--adopt", "--data-dir", "/tmp/data", ...BOOTSTRAP_ARGS],
    },
    {
      name: "with a lifecycle action",
      args: ["--adopt", "--stop", "--host-id", "host-test"],
    },
  ])("rejects --adopt $name", ({ args }) => {
    const fixture = createFixture();
    const result = runScript(args, fixture);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain("install.sh --adopt --data-dir <path>");
  });

  it("refuses to adopt a data directory without machine credentials", () => {
    const fixture = createFixture();
    writeFileSync(
      join(fixture.dataDir, "config.json"),
      JSON.stringify({ serverUrl: "https://machine.getbb.app" }),
    );
    writeServerInstallTools(fixture, 200);

    const result = runScript(
      ["--adopt", "--data-dir", fixture.dataDir],
      fixture,
      { BB_ENROLLMENT: undefined },
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `${fixture.dataDir} has no machine credentials to adopt (auth.json is missing).`,
    );
    expect(existsSync(join(fixture.dataDir, "npm.log"))).toBe(false);
  });

  it("assigns a different port when the first enrolled-daemon port is occupied", async () => {
    const occupied = createNetServer();
    let occupiedByTest = false;
    await new Promise<void>((resolve, reject) => {
      occupied.once("error", (error) => {
        const code =
          typeof error === "object" && error !== null && "code" in error
            ? error.code
            : undefined;
        if (code === "EADDRINUSE") {
          resolve();
          return;
        }
        reject(error);
      });
      occupied.listen(38888, "127.0.0.1", () => {
        occupiedByTest = true;
        resolve();
      });
    });
    const fixture = createFixture();
    const invocationPath = join(fixture.dataDir, "invocation");
    writeCurlArtifactMock(fixture, 404);
    writeEnrollingBbApp(fixture, invocationPath);

    try {
      const result = runScript(BOOTSTRAP_ARGS, fixture, {
        BB_INSTALL_SKIP_SERVICE: "1",
      });

      expect(result.status, result.stderr).toBe(0);
      const selectedPort = readFileSync(
        join(fixture.dataDir, "host-daemon-port"),
        "utf8",
      ).trim();
      expect(selectedPort).not.toBe("38888");
      expect(readFileSync(invocationPath, "utf8")).toContain(
        `--host-daemon-port\n${selectedPort}\n`,
      );
    } finally {
      if (occupiedByTest) {
        await new Promise<void>((resolve, reject) => {
          occupied.close((error) => (error ? reject(error) : resolve()));
        });
      }
    }
  });

  it("reports periodic progress while a host daemon is still joining", () => {
    const fixture = createFixture();
    writeCurlArtifactMock(fixture, 404);
    writeExecutable(
      join(fixture.binDir, "bb-app"),
      `#!/usr/bin/env node
setInterval(() => {}, 1000);
`,
    );
    writeEnrollingBb(fixture);
    writeExecutable(join(fixture.binDir, "sleep"), "#!/bin/sh\nexit 0\n");

    const result = runScript(BOOTSTRAP_ARGS, fixture, {
      BB_INSTALL_SKIP_SERVICE: "1",
    });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      "Still waiting for the host daemon (5/60 checks)",
    );
    expect(result.stdout).toContain(
      "Still waiting for the host daemon (60/60 checks)",
    );
    expect(result.stderr).toContain("The bb host daemon did not connect");
  });

  it("starts a fresh macOS launch agent once and replaces it with one new process", () => {
    const fixture = createFixture();
    writeJoinedState(fixture);
    writeServerInstallTools(fixture, 200);
    writeExecutable(join(fixture.binDir, "uname"), "#!/bin/sh\necho Darwin\n");
    writeExecutable(
      join(fixture.binDir, "launchctl"),
      `#!/bin/sh
printf '%s\n' "$*" >>"${join(fixture.dataDir, "launchctl.log")}"
if [ "$1" = bootout ] && [ -f "${join(fixture.dataDir, "service-daemon.pid")}" ]; then
  service_pid=$(sed -n '1p' "${join(fixture.dataDir, "service-daemon.pid")}")
  service_started=$(ps -o lstart= -p "$service_pid" 2>/dev/null)
  kill "$service_pid" 2>/dev/null || true
  attempts=0
  while [ -n "$service_started" ] && [ "$(ps -o lstart= -p "$service_pid" 2>/dev/null)" = "$service_started" ] && [ "$attempts" -lt 100 ]; do
    attempts=$((attempts + 1))
    sleep 0.01
  done
  rm -f "${join(fixture.dataDir, "service-daemon.pid")}"
fi
if [ "$1" = bootstrap ]; then
  port=$(sed -n '1p' "${join(fixture.dataDir, "host-daemon-port")}")
  BB_DATA_DIR="${fixture.dataDir}" "${join(fixture.dataDir, "npm/bin/bb-app")}" host-daemon --host-daemon-port "$port" --server-url https://machine.getbb.app >/dev/null 2>&1 &
  echo $! >"${join(fixture.dataDir, "service-daemon.pid")}"
  printf 'start\n' >>"${join(fixture.dataDir, "launchctl-starts.log")}"
fi
if [ "$1" = kickstart ]; then
  printf '%s\n' 'unexpected kickstart' >&2
  exit 70
fi
`,
    );

    const firstResult = runScript([...BOOTSTRAP_ARGS], fixture);
    const secondResult = runScript(BOOTSTRAP_ARGS, fixture);

    expect(firstResult.status, firstResult.stderr).toBe(0);
    expect(firstResult.stdout).toContain("already joined");
    expect(firstResult.stdout).toContain(
      "Installing the persistent bb host daemon service",
    );
    expect(firstResult.stdout).toContain(
      "Waiting for the launch agent to connect",
    );
    expect(firstResult.stdout).toContain("  ●  bb machine is ready");
    expect(secondResult.status, secondResult.stderr).toBe(0);
    expect(secondResult.stdout).toContain("already joined");
    expect(secondResult.stdout).toContain("  ●  bb machine is ready");
    expect(secondResult.stdout).toContain("server  https://machine.getbb.app");
    expect(secondResult.stdout).toContain(
      "service " +
        join(
          fixture.homeDir,
          "Library/LaunchAgents/app.getbb.host-daemon.machine-getbb-app-host-test.plist",
        ),
    );
    const plist = readFileSync(
      join(
        fixture.homeDir,
        "Library/LaunchAgents/app.getbb.host-daemon.machine-getbb-app-host-test.plist",
      ),
      "utf8",
    );
    expect(plist).toContain(
      "<string>app.getbb.host-daemon.machine-getbb-app-host-test</string>",
    );
    expect(plist).toContain("<key>RunAtLoad</key><true/>");
    expect(plist).toContain("<key>KeepAlive</key><true/>");
    expect(plist).toContain("<string>host-daemon</string>");
    expect(plist).toContain("<string>--auto-update</string>");
    const selectedPort = readFileSync(
      join(fixture.dataDir, "host-daemon-port"),
      "utf8",
    ).trim();
    expect(plist).toContain(
      `<string>--host-daemon-port</string>\n    <string>${selectedPort}</string>`,
    );
    expect(plist).toContain("<string>https://machine.getbb.app</string>");
    expect(plist).toContain(
      `<key>BB_APP_NPM_PREFIX</key><string>${realpathSync(fixture.dataDir)}/npm</string>`,
    );
    const serviceFile = join(
      fixture.homeDir,
      "Library/LaunchAgents/app.getbb.host-daemon.machine-getbb-app-host-test.plist",
    );
    const domain = `gui/${process.getuid?.()}`;
    expect(readFileSync(join(fixture.dataDir, "launchctl.log"), "utf8")).toBe(
      `bootout ${domain} ${serviceFile}\nbootstrap ${domain} ${serviceFile}\nbootout ${domain} ${serviceFile}\nbootstrap ${domain} ${serviceFile}\n`,
    );
    expect(
      readFileSync(join(fixture.dataDir, "launchctl-starts.log"), "utf8"),
    ).toBe("start\nstart\n");
  });

  it("replaces a legacy macOS launch agent even when its port differs", async () => {
    const fixture = createFixture();
    writeJoinedState(fixture);
    writeServerInstallTools(fixture, 200);
    writeExecutable(join(fixture.binDir, "uname"), "#!/bin/sh\necho Darwin\n");
    const serviceDir = join(fixture.homeDir, "Library/LaunchAgents");
    mkdirSync(serviceDir, { recursive: true });
    const legacyServiceFile = join(
      serviceDir,
      "app.getbb.host-daemon.machine-getbb-app.plist",
    );
    const unrelatedServiceFile = join(
      serviceDir,
      "app.getbb.host-daemon.other-getbb-app.plist",
    );
    const port = await assignFixtureDaemonPort(fixture.dataDir);
    writeFileSync(
      unrelatedServiceFile,
      "<plist><dict><key>BB_DATA_DIR</key><string>/other/machine</string></dict></plist>\n",
    );
    writeFileSync(
      legacyServiceFile,
      `<plist><dict>
<key>Label</key><string>app.getbb.host-daemon.machine-getbb-app</string>
<key>ProgramArguments</key><array><string>host-daemon</string><string>--host-daemon-port</string><string>${Number(port) - 1}</string></array>
<key>EnvironmentVariables</key><dict><key>BB_DATA_DIR</key><string>${fixture.dataDir}</string></dict>
</dict></plist>
`,
    );
    writeExecutable(
      join(fixture.binDir, "launchctl"),
      `#!/bin/sh
printf '%s\n' "$*" >>"${join(fixture.dataDir, "launchctl.log")}"
if [ "$1" = print ]; then exit 1; fi
if [ "$1" = bootstrap ]; then
  BB_DATA_DIR="${fixture.dataDir}" "${join(fixture.dataDir, "npm/bin/bb-app")}" host-daemon --host-daemon-port "${port}" --server-url https://machine.getbb.app >/dev/null 2>&1 &
  echo $! >"${join(fixture.dataDir, "service-daemon.pid")}"
fi
`,
    );

    const result = runScript(BOOTSTRAP_ARGS, fixture);

    expect(result.status, result.stderr).toBe(0);
    expect(
      readFileSync(join(fixture.dataDir, "served-status-port"), "utf8"),
    ).toBe(port);
    expect(existsSync(legacyServiceFile)).toBe(false);
    expect(existsSync(unrelatedServiceFile)).toBe(true);
    expect(
      readdirSync(serviceDir).filter((file) => file.endsWith(".plist")),
    ).toEqual([
      "app.getbb.host-daemon.machine-getbb-app-host-test.plist",
      "app.getbb.host-daemon.other-getbb-app.plist",
    ]);
    const serviceFile = join(
      serviceDir,
      "app.getbb.host-daemon.machine-getbb-app-host-test.plist",
    );
    const domain = `gui/${process.getuid?.()}`;
    expect(readFileSync(join(fixture.dataDir, "launchctl.log"), "utf8")).toBe(
      `bootout ${domain} ${legacyServiceFile}\nprint ${domain}/app.getbb.host-daemon.machine-getbb-app\nbootout ${domain} ${serviceFile}\nbootstrap ${domain} ${serviceFile}\n`,
    );
  });

  it("keeps an existing launch agent if launchctl cannot stop it", () => {
    const fixture = createFixture();
    writeJoinedState(fixture);
    writeServerInstallTools(fixture, 200);
    writeExecutable(join(fixture.binDir, "uname"), "#!/bin/sh\necho Darwin\n");
    const serviceDir = join(fixture.homeDir, "Library/LaunchAgents");
    mkdirSync(serviceDir, { recursive: true });
    const existingServiceFile = join(
      serviceDir,
      "app.getbb.host-daemon.machine-getbb-app.plist",
    );
    writeFileSync(
      existingServiceFile,
      `<plist><dict>
<key>Label</key><string>app.getbb.host-daemon.machine-getbb-app</string>
<key>EnvironmentVariables</key><dict><key>BB_DATA_DIR</key><string>${fixture.dataDir}</string></dict>
</dict></plist>
`,
    );
    writeExecutable(
      join(fixture.binDir, "launchctl"),
      '#!/bin/sh\nif [ "$1" = bootout ]; then exit 1; fi\n',
    );

    const result = runScript(BOOTSTRAP_ARGS, fixture);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "Could not stop the existing bb launch agent app.getbb.host-daemon.machine-getbb-app.",
    );
    expect(existsSync(existingServiceFile)).toBe(true);
    expect(
      existsSync(
        join(
          serviceDir,
          "app.getbb.host-daemon.machine-getbb-app-host-test.plist",
        ),
      ),
    ).toBe(false);
  });

  it("reports launchctl bootstrap failures", () => {
    const fixture = createFixture();
    writeJoinedState(fixture);
    writeServerInstallTools(fixture, 200);
    writeExecutable(join(fixture.binDir, "uname"), "#!/bin/sh\necho Darwin\n");
    writeExecutable(
      join(fixture.binDir, "launchctl"),
      `#!/bin/sh
printf '%s\n' "$*" >>"${join(fixture.dataDir, "launchctl.log")}"
if [ "$1" = bootstrap ]; then
  printf '%s\n' 'fixture bootstrap failure' >&2
  exit 36
fi
`,
    );

    const result = runScript(BOOTSTRAP_ARGS, fixture);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "Could not register the bb host-daemon launch agent app.getbb.host-daemon.machine-getbb-app-host-test.",
    );
    expect(result.stderr).toContain("launchctl: fixture bootstrap failure");
  });

  it("treats launch-agent readiness as authoritative after bootstrap", () => {
    const fixture = createFixture();
    writeJoinedState(fixture);
    writeServerInstallTools(fixture, 200);
    writeExecutable(join(fixture.binDir, "uname"), "#!/bin/sh\necho Darwin\n");
    writeExecutable(
      join(fixture.binDir, "launchctl"),
      `#!/bin/sh
printf '%s\n' "$*" >>"${join(fixture.dataDir, "launchctl.log")}"
`,
    );
    writeExecutable(join(fixture.binDir, "sleep"), "#!/bin/sh\nexit 0\n");

    const result = runScript(BOOTSTRAP_ARGS, fixture);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "The bb host-daemon launch agent started but did not connect to https://machine.getbb.app.",
    );
    expect(result.stderr).toContain(
      `See ${fixture.dataDir}/logs/host-daemon-stdio.log for the startup error and ${fixture.dataDir}/logs/launchd.log for launch agent output.`,
    );
    expect(result.stdout).toContain(
      "Still waiting for the launch agent (60/60 checks)",
    );
  });

  it("restarts an active Linux systemd user unit after replacing it", () => {
    const fixture = createFixture();
    writeJoinedState(fixture);
    writeServerInstallTools(fixture, 200);
    writeRestartingSystemdUser(fixture);

    const result = runScript(BOOTSTRAP_ARGS, fixture);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("already joined");
    expect(result.stdout).toContain(
      "Waiting for the systemd service to connect",
    );
    const unit = readFileSync(
      join(
        fixture.homeDir,
        ".config/systemd/user/bb-host-daemon-machine-getbb-app-host-test.service",
      ),
      "utf8",
    );
    const selectedPort = readFileSync(
      join(fixture.dataDir, "host-daemon-port"),
      "utf8",
    ).trim();
    expect(unit).toContain(`ExecStart="${join(fixture.binDir, "node")}" `);
    expect(unit).toContain(
      `host-daemon --auto-update --host-daemon-port "${selectedPort}" --server-url "https://machine.getbb.app"`,
    );
    expect(unit).toContain(
      `Environment="BB_APP_NPM_PREFIX=${realpathSync(fixture.dataDir)}/npm"`,
    );
    expect(unit).toContain("After=network-online.target");
    expect(unit).toContain("Wants=network-online.target");
    expect(unit).toContain("Restart=always");
    expect(unit).toContain("RestartSec=2");
    expect(serviceSettingsAddedSinceFirstUnit(unit)).toEqual(
      HOST_DAEMON_SYSTEMD_SERVICE_DIRECTIVES,
    );
    expect(unit).toContain("WantedBy=default.target");
    expect(readFileSync(join(fixture.dataDir, "systemctl.log"), "utf8")).toBe(
      "--user show-environment\n--user daemon-reload\n--user enable bb-host-daemon-machine-getbb-app-host-test.service\n--user restart bb-host-daemon-machine-getbb-app-host-test.service\n",
    );
  });

  it("points the systemd unit at the target of fnm's per-shell Node link", () => {
    const fixture = createFixture();
    writeJoinedState(fixture);
    writeServerInstallTools(fixture, 200);
    writeRestartingSystemdUser(fixture);
    const fnmDir = join(fixture.homeDir, ".local/share/fnm");
    const installationDir = join(fnmDir, "node-versions/v24.0.0/installation");
    mkdirSync(join(installationDir, "bin"), { recursive: true });
    symlinkSync(process.execPath, join(installationDir, "bin/node"));
    mkdirSync(join(fnmDir, "aliases"));
    symlinkSync(installationDir, join(fnmDir, "aliases/default"));
    const multishellsDir = join(fixture.homeDir, "run/fnm_multishells");
    mkdirSync(multishellsDir, { recursive: true });
    const sessionDir = join(multishellsDir, "476_1793101823158");
    symlinkSync(join(fnmDir, "aliases/default"), sessionDir);

    const result = runScript(BOOTSTRAP_ARGS, fixture, {
      PATH: [join(sessionDir, "bin"), fixture.binDir, "/usr/bin", "/bin"].join(
        delimiter,
      ),
    });

    expect(result.status, result.stderr).toBe(0);
    const unit = readFileSync(
      join(
        fixture.homeDir,
        ".config/systemd/user/bb-host-daemon-machine-getbb-app-host-test.service",
      ),
      "utf8",
    );
    expect(unit).toContain(
      `ExecStart="${join(fnmDir, "aliases/default/bin/node")}" `,
    );
    expect(
      readFileSync(join(fixture.homeDir, ".local/bin/bb"), "utf8"),
    ).toContain(`PATH='${join(fnmDir, "aliases/default/bin")}':"$PATH"`);
  });

  it("recovers the current user's systemd runtime path when the installer has no session environment", () => {
    const fixture = createFixture();
    writeJoinedState(fixture);
    writeServerInstallTools(fixture, 200);
    writeExecutable(join(fixture.binDir, "uname"), "#!/bin/sh\necho Linux\n");
    const runtimeDir = join(fixture.homeDir, "runtime");
    mkdirSync(runtimeDir);
    writeExecutable(
      join(fixture.binDir, "loginctl"),
      `#!/bin/sh
printf '%s\\n' "$*" >>"${join(fixture.dataDir, "loginctl.log")}"
printf '%s\\n' '${runtimeDir}'
`,
    );
    writeExecutable(
      join(fixture.binDir, "systemctl"),
      `#!/bin/sh
printf '%s %s\\n' "$*" "\${XDG_RUNTIME_DIR:-missing}" >>"${join(fixture.dataDir, "systemctl.log")}"
if [ "$2" = show-environment ] && { [ "\${XDG_RUNTIME_DIR:-}" != '${runtimeDir}' ] || [ -n "\${DBUS_SESSION_BUS_ADDRESS:-}" ]; }; then exit 1; fi
if [ "$2" = restart ]; then
  port=$(sed -n '1p' "${join(fixture.dataDir, "host-daemon-port")}")
  BB_DATA_DIR="${fixture.dataDir}" "${join(fixture.dataDir, "npm/bin/bb-app")}" host-daemon --host-daemon-port "$port" --server-url https://machine.getbb.app >/dev/null 2>&1 &
  echo $! >"${join(fixture.dataDir, "service-daemon.pid")}"
fi
`,
    );

    const result = runScript(BOOTSTRAP_ARGS, fixture, {
      XDG_RUNTIME_DIR: undefined,
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/stale/bus",
    });

    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(fixture.dataDir, "loginctl.log"), "utf8")).toBe(
      `show-user ${process.getuid?.()} --property=RuntimePath --value\n`,
    );
    expect(
      readFileSync(join(fixture.dataDir, "systemctl.log"), "utf8"),
    ).toContain(
      `--user enable bb-host-daemon-machine-getbb-app-host-test.service ${runtimeDir}`,
    );
  });

  it("fails visibly when the systemd user bus cannot be reached on a systemd host", () => {
    const fixture = createFixture();
    writeJoinedState(fixture);
    writeServerInstallTools(fixture, 200);
    writeUnreachableUserBus(fixture, "systemd");

    const result = runScript(BOOTSTRAP_ARGS, fixture, {
      XDG_RUNTIME_DIR: undefined,
      DBUS_SESSION_BUS_ADDRESS: undefined,
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("systemd user bus is unavailable");
    expect(result.stderr).toContain("will not start after a reboot");
    expect(result.stdout).not.toContain(
      "Installed and started the systemd service",
    );
    expect(existsSync(join(fixture.homeDir, ".config/systemd/user"))).toBe(
      false,
    );
    expect(existsSync(join(fixture.dataDir, "install-daemon.pid"))).toBe(false);
  });

  it("fails before joining when the systemd user bus is unavailable on a systemd host", () => {
    const fixture = createFixture();
    const invocationPath = join(fixture.dataDir, "invocation");
    writeCurlArtifactMock(fixture, 404);
    writeEnrollingBbApp(fixture, invocationPath);
    writeUnreachableUserBus(fixture, "systemd");

    const result = runScript(BOOTSTRAP_ARGS, fixture, {
      XDG_RUNTIME_DIR: undefined,
      DBUS_SESSION_BUS_ADDRESS: undefined,
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("systemd user bus is unavailable");
    expect(result.stdout).not.toContain("Joining");
    expect(existsSync(join(fixture.dataDir, "enrollment-argv"))).toBe(false);
    expect(existsSync(join(fixture.dataDir, "auth.json"))).toBe(false);
    expect(existsSync(invocationPath)).toBe(false);
  });

  it("runs a detached daemon on Linux without systemd as init", () => {
    const fixture = createFixture();
    const invocationPath = join(fixture.dataDir, "invocation");
    writeCurlArtifactMock(fixture, 404);
    writeEnrollingBbApp(fixture, invocationPath);
    writeUnreachableUserBus(fixture, "tini");

    const result = runScript(BOOTSTRAP_ARGS, fixture, {
      XDG_RUNTIME_DIR: undefined,
      DBUS_SESSION_BUS_ADDRESS: undefined,
    });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout + result.stderr).toContain(
      "Service installation skipped",
    );
    expect(existsSync(join(fixture.homeDir, ".config/systemd/user"))).toBe(
      false,
    );
  });

  it.each([false, true])(
    "installs a persistent root system unit (container=%s)",
    (container) => {
      const fixture = createFixture();
      writeJoinedState(fixture);
      writeServerInstallTools(fixture, 200);
      writeExecutable(join(fixture.binDir, "uname"), "#!/bin/sh\necho Linux\n");
      writeExecutable(join(fixture.binDir, "id"), "#!/bin/sh\necho 0\n");
      writeExecutable(join(fixture.binDir, "ps"), "#!/bin/sh\necho systemd\n");
      writeExecutable(
        join(fixture.binDir, "systemd-detect-virt"),
        `#!/bin/sh\nexit ${container ? 0 : 1}\n`,
      );
      const scope = container ? "--user" : "--system";
      writeExecutable(
        join(fixture.binDir, "systemctl"),
        `#!/bin/sh
printf '%s\n' "$*" >>"${join(fixture.dataDir, "systemctl.log")}"
if [ "$*" = "${scope} restart bb-host-daemon-machine-getbb-app-host-test.service" ]; then
  port=$(sed -n '1p' "${join(fixture.dataDir, "host-daemon-port")}")
  BB_DATA_DIR="${fixture.dataDir}" "${join(fixture.dataDir, "npm/bin/bb-app")}" host-daemon --host-daemon-port "$port" --server-url https://machine.getbb.app >/dev/null 2>&1 &
  echo $! >"${join(fixture.dataDir, "service-daemon.pid")}"
fi
`,
      );

      const result = runScript(BOOTSTRAP_ARGS, fixture);

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("already joined");
      expect(result.stdout).toContain(
        "Waiting for the systemd service to connect",
      );
      const unit = readFileSync(
        container
          ? join(
              fixture.homeDir,
              ".config/systemd/user/bb-host-daemon-machine-getbb-app-host-test.service",
            )
          : join(
              fixture.dataDir,
              "systemd/bb-host-daemon-machine-getbb-app-host-test.service",
            ),
        "utf8",
      );
      const selectedPort = readFileSync(
        join(fixture.dataDir, "host-daemon-port"),
        "utf8",
      ).trim();
      expect(unit).toContain(
        `host-daemon --auto-update --host-daemon-port "${selectedPort}" --server-url "https://machine.getbb.app"`,
      );
      expect(unit).toContain(
        `Environment="BB_APP_NPM_PREFIX=${realpathSync(fixture.dataDir)}/npm"`,
      );
      expect(serviceSettingsAddedSinceFirstUnit(unit)).toEqual(
        HOST_DAEMON_SYSTEMD_SERVICE_DIRECTIVES,
      );
      expect(unit).toContain(
        container ? "WantedBy=default.target" : "WantedBy=multi-user.target",
      );
      const enableUnit = container
        ? "bb-host-daemon-machine-getbb-app-host-test.service"
        : join(
            realpathSync(fixture.dataDir),
            "systemd/bb-host-daemon-machine-getbb-app-host-test.service",
          );
      expect(readFileSync(join(fixture.dataDir, "systemctl.log"), "utf8")).toBe(
        `${container ? "--user show-environment\n" : ""}${scope} daemon-reload\n${scope} enable ${enableUnit}\n${scope} restart bb-host-daemon-machine-getbb-app-host-test.service\n`,
      );
    },
  );

  it("replaces a matching legacy systemd unit with exactly one host service", async () => {
    const fixture = createFixture();
    writeJoinedState(fixture);
    writeServerInstallTools(fixture, 200);
    writeExecutable(join(fixture.binDir, "uname"), "#!/bin/sh\necho Linux\n");
    const serviceDir = join(fixture.homeDir, ".config/systemd/user");
    mkdirSync(serviceDir, { recursive: true });
    const legacyServiceFile = join(
      serviceDir,
      "bb-host-daemon-machine-getbb-app.service",
    );
    const port = await assignFixtureDaemonPort(fixture.dataDir);
    writeFileSync(
      legacyServiceFile,
      `[Service]
ExecStart="node" "bb-app" host-daemon --auto-update --host-daemon-port "${port}" --server-url "https://machine.getbb.app"
Environment="BB_DATA_DIR=${fixture.dataDir}"
`,
    );
    writeExecutable(
      join(fixture.binDir, "systemctl"),
      `#!/bin/sh
printf '%s\n' "$*" >>"${join(fixture.dataDir, "systemctl.log")}"
if [ "$*" = "--user restart bb-host-daemon-machine-getbb-app-host-test.service" ]; then
  BB_DATA_DIR="${fixture.dataDir}" "${join(fixture.dataDir, "npm/bin/bb-app")}" host-daemon --host-daemon-port "${port}" --server-url https://machine.getbb.app >/dev/null 2>&1 &
  echo $! >"${join(fixture.dataDir, "service-daemon.pid")}"
fi
`,
    );

    const result = runScript(BOOTSTRAP_ARGS, fixture);

    expect(result.status, result.stderr).toBe(0);
    expect(
      readFileSync(join(fixture.dataDir, "served-status-port"), "utf8"),
    ).toBe(port);
    expect(existsSync(legacyServiceFile)).toBe(false);
    expect(
      readdirSync(serviceDir).filter((file) => file.endsWith(".service")),
    ).toEqual(["bb-host-daemon-machine-getbb-app-host-test.service"]);
    expect(readFileSync(join(fixture.dataDir, "systemctl.log"), "utf8")).toBe(
      "--user show-environment\n--user disable --now bb-host-daemon-machine-getbb-app.service\n--user daemon-reload\n--user enable bb-host-daemon-machine-getbb-app-host-test.service\n--user restart bb-host-daemon-machine-getbb-app-host-test.service\n",
    );
  });
});
