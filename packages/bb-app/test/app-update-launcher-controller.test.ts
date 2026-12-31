import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import * as processUtils from "@bb/process-utils";
import { createProcessLifeline, type ProcessLifeline } from "@bb/test-helpers";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  formatAppUpdateStatePath,
  formatAppUpdateVersionsDir,
  launcherToServerMessageSchema,
  mutateAppUpdateState,
  readAppUpdateState,
  type AppUpdatePending,
  type LauncherToServerMessage,
  type NpmAppRevision,
} from "@bb/config/app-update";
import {
  createLauncherAppUpdateController,
  type LauncherAppUpdateController,
  type LauncherServerPort,
} from "../src/app-update/launcher-controller.js";
import {
  formatNpmRevisionPackageRoot,
  NPM_REVISION_REQUIRED_FILES,
} from "../src/app-update/npm-revision.js";
import { runCommand, type RunCommand } from "../src/app-update/run-command.js";
import { runSourceAppUpdateShim } from "../src/launcher.js";
import * as sourceShim from "../src/app-update/source-shim.js";
import { resolveSourcePackageManager } from "../src/app-update/source-checkout.js";
import {
  createGitCheckout,
  git,
  publish,
  writeRepoFile,
} from "./app-update-git-fixture.js";

const scratchDirs: string[] = [];
const controllers: LauncherAppUpdateController[] = [];

afterEach(async () => {
  await Promise.all(
    controllers.splice(0).map((controller) => controller.dispose()),
  );
  for (const dir of scratchDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

function scratchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "bb-app-update-controller-"));
  scratchDirs.push(dir);
  return dir;
}

function stagePackage(args: {
  packageRoot: string;
  version: string;
}): NpmAppRevision {
  for (const file of NPM_REVISION_REQUIRED_FILES) {
    mkdirSync(dirname(join(args.packageRoot, file)), { recursive: true });
    writeFileSync(join(args.packageRoot, file), "");
  }
  writeFileSync(
    join(args.packageRoot, "package.json"),
    JSON.stringify({ name: "bb-app", version: args.version }),
  );
  return { kind: "npm", packageRoot: args.packageRoot, version: args.version };
}

class FakeServerPort extends EventEmitter implements LauncherServerPort {
  connected = true;
  readonly sent: LauncherToServerMessage[] = [];

  send(
    message: LauncherToServerMessage,
    callback: (error: Error | null) => void,
  ): boolean {
    this.sent.push(launcherToServerMessageSchema.parse(message));
    callback(null);
    return true;
  }

  request(requestId: string, request: unknown): void {
    this.emit("message", {
      channel: "bb-app-update/request",
      request,
      requestId,
    });
  }

  async response(requestId: string) {
    await vi.waitFor(() => {
      expect(
        this.sent.some(
          (message) =>
            message.channel === "bb-app-update/response" &&
            message.requestId === requestId,
        ),
      ).toBe(true);
    });
    return this.sent.find(
      (message) =>
        message.channel === "bb-app-update/response" &&
        message.requestId === requestId,
    );
  }

  statuses() {
    return this.sent.flatMap((message) =>
      message.channel === "bb-app-update/status" ? [message.status] : [],
    );
  }
}

const failingRunner: RunCommand = async () => ({
  code: 1,
  outputTail: ["npm error 404 Not Found - bb-app@1.1.0"],
  signal: null,
  stdout: "",
});

function createController(args: {
  current: NpmAppRevision;
  dataDir: string;
  runner?: RunCommand | undefined;
  shutdowns?: string[];
}) {
  const controller = createLauncherAppUpdateController({
    current: args.current,
    dataDir: args.dataDir,
    log: () => undefined,
    mode: "npm",
    repoRoot: null,
    requestShutdown: (message) => args.shutdowns?.push(message),
    restartNoticeMs: 0,
    runner: args.runner ?? failingRunner,
  });
  controllers.push(controller);
  return controller;
}

function setUp(args: { runner?: RunCommand; stageTarget?: boolean } = {}) {
  const dataDir = scratchDir();
  const current = stagePackage({
    packageRoot: join(dataDir, "npx", "bb-app"),
    version: "1.0.0",
  });
  if (args.stageTarget !== false) {
    stagePackage({
      packageRoot: formatNpmRevisionPackageRoot(dataDir, "1.1.0"),
      version: "1.1.0",
    });
  }
  const shutdowns: string[] = [];
  const controller = createController({
    current,
    dataDir,
    runner: args.runner,
    shutdowns,
  });
  const port = new FakeServerPort();
  controller.attachServer(port);
  return { controller, current, dataDir, port, shutdowns };
}

function applyRequest() {
  return {
    target: { kind: "npm", version: "1.1.0" },
    targetVersion: "1.1.0",
    type: "apply",
  };
}

async function stageAndRestart(port: FakeServerPort): Promise<void> {
  port.request("apply", applyRequest());
  await vi.waitFor(() =>
    expect(port.statuses().at(-1)?.activity.phase).toBe("ready"),
  );
  port.request("restart", { type: "restart" });
  expect(await port.response("restart")).toMatchObject({ error: null });
}

describe("source pnpm handoff", () => {
  afterEach(() => vi.unstubAllEnvs());

  async function sourceUpdate(changed = true) {
    const fixture = await createGitCheckout();
    onTestFinished(fixture.cleanup);
    const { checkout, upstream, root } = fixture;
    const dataDir = scratchDir();
    writeRepoFile(
      upstream,
      "package.json",
      JSON.stringify({ packageManager: "pnpm@1.0.0" }),
    );
    const from = await publish(upstream, "1.1.0", "First pin");
    await git(checkout, "pull", "--ff-only", "origin", "main");
    writeRepoFile(
      upstream,
      "package.json",
      JSON.stringify({
        packageManager: changed ? "pnpm@2.0.0" : "pnpm@1.0.0",
      }),
    );
    const to = await publish(upstream, "1.2.0", "Change pin");

    const log = join(root, "probe");
    const probe = `
      const fs = require("node:fs");
      if (process.argv[2] !== "--version") process.exit(2);
      fs.writeFileSync(${JSON.stringify(log)}, process.cwd());
      if (process.env.NODE_ENV !== undefined ||
          fs.readFileSync("package.json", "utf8") !== '{"packageManager":"pnpm@2.0.0"}') process.exit(3);
    `;
    const script = "tools/pnpm.cjs";
    function useScript(body: string, relative = false) {
      writeRepoFile(checkout, script, probe + body);
      const path = join(checkout, script);
      vi.stubEnv("npm_execpath", relative ? script : path);
      expect(process.env.npm_execpath).toBe(relative ? script : path);
      expect(resolveSourcePackageManager(checkout).args).toEqual([path]);
    }

    async function apply(ready: boolean, cancel?: ProcessLifeline) {
      const requestShutdown = vi.fn();
      const controller = createLauncherAppUpdateController({
        current: { kind: "source", commit: from, version: "1.1.0" },
        dataDir,
        mode: "source",
        repoRoot: checkout,
        log: () => undefined,
        requestShutdown,
        restartNoticeMs: 0,
        runner: runCommand,
      });
      controllers.push(controller);
      const port = new FakeServerPort();
      controller.attachServer(port);
      port.request("apply", {
        type: "apply",
        target: { kind: "source", commit: to },
        targetVersion: "1.2.0",
      });

      if (cancel) {
        await cancel.waitForHolders(2);
        await controller.dispose();
        await vi.waitFor(() =>
          expect(
            cancel.holders.filter((h) => h.alive()).map((h) => h.label),
          ).toEqual(["detached"]),
        );
      } else {
        await vi.waitFor(
          () => {
            const status = port.statuses().at(-1);
            expect(
              status?.activity.phase === "ready" ||
                status?.lastResult?.outcome === "failed",
            ).toBe(true);
          },
          { timeout: 5000 },
        );
      }
      expect(
        port.statuses().some((status) => status.activity.phase === "ready"),
      ).toBe(ready);
      expect(existsSync(log)).toBe(changed);
      if (changed) expect(existsSync(readFileSync(log, "utf8"))).toBe(false);
      expect(await git(checkout, "rev-parse", "HEAD")).toBe(from);
      expect((await readAppUpdateState(dataDir)).pending).toBeNull();
      if (ready) {
        port.request("restart", { type: "restart" });
        await vi.waitFor(() => expect(requestShutdown).toHaveBeenCalledOnce());
        expect(await controller.finalizeExit()).toBe(75);
        expect((await readAppUpdateState(dataDir)).pending?.to).toMatchObject({
          commit: to,
        });
        return;
      }
      expect(await controller.finalizeExit()).toBeNull();
      expect(requestShutdown).not.toHaveBeenCalled();
      const state = await readAppUpdateState(dataDir);
      expect(state.pending).toBeNull();
      if (!cancel) {
        expect(state.lastResult).toMatchObject({
          outcome: "failed",
          phase: "prepare",
          message: expect.stringContaining("pnpm@2.0.0"),
        });
      }
      return state.lastResult?.message;
    }
    return { apply, checkout, probe, root, useScript };
  }

  it.each([
    {
      changed: true,
      body: 'console.error("offline"); process.exit(1);',
      ready: false,
    },
    { changed: true, body: 'console.log("1.0.0");', ready: false },
    { changed: true, body: 'console.log("2.0.0");', ready: true },
    { changed: false, body: "process.exit(1);", ready: true },
  ])(
    "uses a checkout-relative pnpm script (changed=$changed, $body)",
    async ({ changed, body, ready }) => {
      const update = await sourceUpdate(changed);
      update.useScript(body, true);
      await update.apply(ready);
    },
  );

  it.skipIf(process.platform === "win32").each([
    { first: "relative", relative: "2.0.0", absolute: "1.0.0" },
    { first: "relative", relative: "1.0.0", absolute: "2.0.0" },
    { first: "absolute", relative: "2.0.0", absolute: "1.0.0" },
    { first: "absolute", relative: "1.0.0", absolute: "2.0.0" },
    { first: "npm_execpath", relative: "2.0.0", absolute: "1.0.0" },
  ])(
    "probes the install executable ($first first, relative=$relative, absolute=$absolute)",
    async ({ first, relative, absolute }) => {
      const { apply, checkout, probe, root } = await sourceUpdate();
      const fallback = join(root, "fallback");
      for (const [dir, version] of [
        [join(checkout, "tools"), relative],
        [fallback, absolute],
      ] as const) {
        mkdirSync(dir);
        writeFileSync(
          join(dir, "pnpm"),
          `#!${process.execPath}
        if (process.argv[2] === "--version") { ${probe} }
        console.log("${version}");
      `,
          { mode: 0o755 },
        );
      }
      const dirs =
        first === "relative" ? ["tools", fallback] : [fallback, "tools"];
      vi.stubEnv(
        "npm_execpath",
        first === "npm_execpath" ? "tools/pnpm" : undefined,
      );
      vi.stubEnv("PATH", [...dirs, process.env.PATH].join(delimiter));
      const { args, command, env } = resolveSourcePackageManager(checkout);
      if (!command) throw new Error("Expected a fixture executable");
      const expected = first === "absolute" ? absolute : relative;
      expect(command).toBe(
        join(first === "absolute" ? fallback : join(checkout, "tools"), "pnpm"),
      );
      const install = await runCommand({
        command,
        env,
        args: [...args, "install", "--frozen-lockfile"],
        cwd: checkout,
      });
      expect(install.stdout.trim()).toBe(expected);
      await apply(expected === "2.0.0");
    },
  );

  it.each(["uppercase", "duplicate"])(
    "normalizes Windows npm_execpath before launching a script (%s keys)",
    (keys) => {
      const checkout = scratchDir();
      const script = "tools/pnpm.cjs";
      vi.stubEnv("npm_execpath", script);
      const platform = Object.getOwnPropertyDescriptor(process, "platform");
      const copy = vi
        .spyOn(processUtils.hostToolchain, "environment")
        .mockReturnValueOnce(
          keys === "uppercase"
            ? { NPM_EXECPATH: process.env.npm_execpath, Node_Env: "test" }
            : {
                NPM_EXECPATH: "pnpm-old",
                npm_execpath: process.env.npm_execpath,
              },
        );
      try {
        Object.defineProperty(process, "platform", { value: "win32" });
        const manager = resolveSourcePackageManager(checkout);
        const file = join(checkout, script);
        expect(manager.command).toBe(process.execPath);
        expect(manager.args).toEqual([file]);
        expect(manager.env).toEqual({ npm_execpath: file });
      } finally {
        if (platform) Object.defineProperty(process, "platform", platform);
        copy.mockRestore();
      }
    },
  );

  it.each(["appears", "disappears", "named shim"])(
    "resolves pnpm at install time: %s",
    async (scenario) => {
      const named = scenario === "named shim";
      const { apply, checkout, root, probe } = await sourceUpdate(!named);
      const preferred = join(root, "preferred");
      const fallback = join(root, "fallback");
      const installed = join(root, "installed");
      const executable = named ? "pnpm-shim" : "pnpm";
      function writeManager(dir: string, version: string) {
        mkdirSync(dir);
        const file = join(dir, executable);
        const windows = process.platform === "win32";
        if (windows) {
          writeFileSync(
            file + ".cmd",
            `@"${process.execPath}" "%~dp0manager.cjs" %*\r\n`,
          );
        }
        writeFileSync(
          windows ? join(dir, "manager.cjs") : file,
          `#!${process.execPath}
          if (process.argv[2] === "--version") {
            ${probe}
            console.log("${version}");
          } else if (process.argv.slice(2).join(" ") === "install --frozen-lockfile") {
            require("node:fs").writeFileSync(${JSON.stringify(installed)}, ${JSON.stringify(file)});
          } else process.exit(1);
        `,
          { mode: 0o755 },
        );
      }
      writeManager(fallback, scenario === "appears" ? "1.0.0" : "2.0.0");
      if (scenario === "disappears") writeManager(preferred, "1.0.0");
      vi.stubEnv("npm_execpath", executable);
      const expected = join(
        scenario === "appears" ? preferred : fallback,
        executable,
      );
      vi.stubEnv(
        "PATH",
        [preferred, fallback, process.env.PATH].join(delimiter),
      );
      const shim = vi
        .spyOn(sourceShim, "runSourceShim")
        .mockImplementation(async ({ installDependencies }) => {
          if (scenario === "appears") writeManager(preferred, "2.0.0");
          if (scenario === "disappears") rmSync(preferred, { recursive: true });
          expect(resolveSourcePackageManager(checkout).command).toBe(
            process.platform === "win32" ? expected + ".cmd" : expected,
          );
          await apply(true);
          await installDependencies();
          return 0;
        });
      onTestFinished(() => shim.mockRestore());
      await runSourceAppUpdateShim({
        repoRoot: checkout,
        cliArgs: ["--data-dir", join(root, "shim-data")],
        launcherArgs: [],
        prepareRuntime: async () => undefined,
      });
      expect(readFileSync(installed, "utf8")).toBe(expected);
    },
  );

  it("does not fall back to pnpm for a missing named shim", () => {
    vi.stubEnv("npm_execpath", "pnpm-missing-fixture");
    expect(() => resolveSourcePackageManager(scratchDir())).toThrow(
      /pnpm-missing-fixture/u,
    );
  });

  const hangingManager = `
    process.on("SIGTERM", () => process.exit(0));
    console.log("2.0.0");
    setTimeout(() => process.exit(1), 10000);
  `;

  it.skipIf(process.platform === "win32")(
    "rejects a matching version and exit 0 after timeout",
    async () => {
      const update = await sourceUpdate();
      update.useScript(hangingManager);
      const { execPortableFile } = processUtils;
      const spy = vi
        .spyOn(processUtils, "execPortableFile")
        .mockImplementation((command, args, options) =>
          execPortableFile(command, args, { ...options, timeout: 750 }),
        );
      onTestFinished(() => spy.mockRestore());
      expect(await update.apply(false)).toMatch(/timed out/iu);
      expect(spy).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Array),
        expect.objectContaining({ timeout: 60_000 }),
      );
    },
  );

  it.skipIf(process.platform === "win32")(
    "cancels the process group without waiting for detached pipe holders",
    async () => {
      const update = await sourceUpdate();
      const lifeline = await createProcessLifeline();
      onTestFinished(() => lifeline.close());
      let body = hangingManager;
      for (const label of ["child", "detached"]) {
        const helper =
          lifeline.holdSource(label) + "setTimeout(() => {}, 10000)";
        body += `
        require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(helper)}],
          { detached: ${label === "detached"}, stdio: ["ignore", 1, 2] }).unref();
      `;
      }
      update.useScript(body);
      await update.apply(false, lifeline);
    },
  );
});

describe("launcher app update controller", () => {
  it("stages, waits for the restart decision, and switches versions only after stopping", async () => {
    const { controller, current, dataDir, port, shutdowns } = setUp();
    const target = {
      kind: "npm",
      packageRoot: formatNpmRevisionPackageRoot(dataDir, "1.1.0"),
      version: "1.1.0",
    };

    await stageAndRestart(port);
    await vi.waitFor(() => expect(shutdowns).toHaveLength(1));

    expect(port.statuses().map((status) => status.activity.phase)).toEqual(
      expect.arrayContaining(["preparing", "ready", "restarting"]),
    );
    expect(await readAppUpdateState(dataDir)).toMatchObject({
      current: null,
      pending: null,
    });
    expect(await controller.finalizeExit()).toBe(75);
    expect(await readAppUpdateState(dataDir)).toMatchObject({
      current: { ...target, nodeAbi: process.versions.modules },
      pending: { from: current, to: target },
    });
  });

  it("keeps the current version when the switch cannot be recorded", async () => {
    const { controller, dataDir, port, shutdowns } = setUp();

    await stageAndRestart(port);
    await vi.waitFor(() => expect(shutdowns).toHaveLength(1));
    writeFileSync(formatAppUpdateStatePath(dataDir), "{");

    expect(await controller.finalizeExit()).toBe(75);
    expect(readFileSync(formatAppUpdateStatePath(dataDir), "utf8")).toBe("{");
  });

  it("records nothing pending when bb stops before the restart decision", async () => {
    const { controller, dataDir, port, shutdowns } = setUp();

    port.request("apply", applyRequest());
    await vi.waitFor(() =>
      expect(port.statuses().at(-1)?.activity.phase).toBe("ready"),
    );
    expect(await controller.finalizeExit()).toBeNull();
    await controller.dispose();

    port.request("late", { type: "restart" });
    expect(await port.response("late")).toMatchObject({
      error: "No update is waiting to restart.",
    });
    expect(shutdowns).toEqual([]);
    expect((await readAppUpdateState(dataDir)).pending).toBeNull();
  });

  it("cancels the restart when the server reports new threads", async () => {
    const { controller, dataDir, port, shutdowns } = setUp();

    port.request("apply", applyRequest());
    await vi.waitFor(() =>
      expect(port.statuses().at(-1)?.activity.phase).toBe("ready"),
    );
    port.request("cancel", {
      message: "2 threads started while bb was downloading the update.",
      type: "cancel",
    });
    await port.response("cancel");

    await vi.waitFor(async () =>
      expect((await readAppUpdateState(dataDir)).lastResult).toMatchObject({
        message: "2 threads started while bb was downloading the update.",
        outcome: "failed",
      }),
    );
    expect(shutdowns).toEqual([]);
    expect(await controller.finalizeExit()).toBeNull();
  });

  it("returns to idle without a failure when the server defers the restart", async () => {
    const { controller, dataDir, port, shutdowns } = setUp();

    port.request("apply", applyRequest());
    await vi.waitFor(() =>
      expect(port.statuses().at(-1)?.activity.phase).toBe("ready"),
    );
    port.request("defer", { type: "defer" });
    expect(await port.response("defer")).toMatchObject({ error: null });

    await vi.waitFor(() =>
      expect(port.statuses().at(-1)?.activity.phase).toBe("idle"),
    );
    expect((await readAppUpdateState(dataDir)).lastResult).toBeNull();
    expect(shutdowns).toEqual([]);

    await stageAndRestart(port);
    await vi.waitFor(() => expect(shutdowns).toHaveLength(1));
    expect(await controller.finalizeExit()).toBe(75);
  });

  it("stops an in-flight download on shutdown without recording a failure", async () => {
    const startedSignals: AbortSignal[] = [];
    const runner: RunCommand = (call) =>
      new Promise((resolvePromise) => {
        if (call.signal === undefined) throw new Error("Missing abort signal");
        startedSignals.push(call.signal);
        call.signal.addEventListener("abort", () =>
          resolvePromise({
            code: null,
            outputTail: ["Cancelled"],
            signal: "SIGTERM",
            stdout: "",
          }),
        );
      });
    const { controller, dataDir, port } = setUp({ runner, stageTarget: false });

    port.request("apply", applyRequest());
    await vi.waitFor(() => expect(startedSignals).toHaveLength(1));
    expect(port.statuses().at(-1)?.activity.phase).toBe("preparing");
    const exiting = controller.finalizeExit();
    expect(startedSignals[0]?.aborted).toBe(true);
    expect(await exiting).toBeNull();
    expect(readdirSync(formatAppUpdateVersionsDir(dataDir))).toEqual([]);

    const state = await readAppUpdateState(dataDir);
    expect(state.lastResult).toBeNull();
    expect(state.pending).toBeNull();
  });

  it("waits for an in-flight source check to stop before finalizing shutdown", async () => {
    const dataDir = scratchDir();
    const commands: { aborted: boolean; exit: () => void }[] = [];
    const runner: RunCommand = async (call) => {
      if (call.args[0] !== "fetch") {
        return {
          code: 0,
          outputTail: [],
          signal: null,
          stdout:
            call.args[0] === "rev-parse"
              ? "commit-1"
              : call.args[0] === "show"
                ? JSON.stringify({ version: "1.0.0" })
                : call.args[0] === "symbolic-ref"
                  ? "main"
                  : "",
        };
      }
      return new Promise((resolvePromise) => {
        const command = {
          aborted: false,
          exit: () =>
            resolvePromise({
              code: null,
              outputTail: ["Cancelled"],
              signal: "SIGTERM",
              stdout: "",
            }),
        };
        call.signal?.addEventListener("abort", () => {
          command.aborted = true;
        });
        commands.push(command);
      });
    };
    const controller = createLauncherAppUpdateController({
      current: { commit: "commit-1", kind: "source", version: "1.0.0" },
      dataDir,
      log: () => undefined,
      mode: "source",
      repoRoot: dataDir,
      requestShutdown: () => undefined,
      runner,
    });
    controllers.push(controller);
    const port = new FakeServerPort();
    controller.attachServer(port);
    port.request("check", { type: "check-source" });
    await vi.waitFor(() => expect(commands).toHaveLength(1));

    let exited = false;
    const exiting = controller.finalizeExit().then((code) => {
      exited = true;
      return code;
    });
    try {
      expect(commands[0]?.aborted).toBe(true);
      await new Promise<void>((resolvePromise) => setImmediate(resolvePromise));
      expect(exited).toBe(false);
    } finally {
      commands[0]?.exit();
    }
    expect(await exiting).toBeNull();
    expect(await port.response("check")).toMatchObject({
      error: null,
      result: { blocked: { reason: "fetch-failed" } },
    });
  });

  it("keeps running and records the failure when the download fails", async () => {
    const { controller, dataDir, port, shutdowns } = setUp({
      stageTarget: false,
    });

    port.request("r1", applyRequest());
    await vi.waitFor(async () =>
      expect((await readAppUpdateState(dataDir)).lastResult?.outcome).toBe(
        "failed",
      ),
    );

    const state = await readAppUpdateState(dataDir);
    expect(state.pending).toBeNull();
    expect(state.lastResult).toMatchObject({ phase: "install" });
    expect(state.lastResult?.message).toContain("npm install failed");
    expect(shutdowns).toEqual([]);
    await vi.waitFor(() =>
      expect(port.statuses().at(-1)?.activity.phase).toBe("idle"),
    );
    expect(await controller.finalizeExit()).toBeNull();
  });

  it("refuses a second update while one is in flight", async () => {
    const { port } = setUp();

    port.request("r1", applyRequest());
    port.request("r2", applyRequest());

    expect(await port.response("r2")).toMatchObject({
      error: "An update is already in progress.",
    });
  });

  it("records the update and prunes older installs once the new version is healthy", async () => {
    const dataDir = scratchDir();
    const from = stagePackage({
      packageRoot: join(dataDir, "npx", "bb-app"),
      version: "1.0.0",
    });
    const stale = formatNpmRevisionPackageRoot(dataDir, "1.0.5");
    stagePackage({ packageRoot: stale, version: "1.0.5" });
    const current = stagePackage({
      packageRoot: formatNpmRevisionPackageRoot(dataDir, "1.1.0"),
      version: "1.1.0",
    });
    const pending: AppUpdatePending = {
      from,
      id: "update-1",
      requestedAt: "2026-09-23T00:00:00.000Z",
      to: current,
    };
    await mutateAppUpdateState(dataDir, (state) => ({ ...state, pending }));
    const port = new FakeServerPort();
    const controller = createController({ current, dataDir });
    controller.attachServer(port);

    await controller.onFullStackReady();

    const state = await readAppUpdateState(dataDir);
    expect(state.pending).toBeNull();
    expect(state.lastResult).toMatchObject({
      id: "update-1",
      message: null,
      outcome: "updated",
    });
    expect(port.statuses().at(-1)?.lastResult?.outcome).toBe("updated");
    expect(readdirSync(formatAppUpdateVersionsDir(dataDir))).toEqual(["1.1.0"]);
  });

  it("keeps unknown fields a newer bb added to the state file", async () => {
    const dataDir = scratchDir();
    const current = stagePackage({
      packageRoot: formatNpmRevisionPackageRoot(dataDir, "1.1.0"),
      version: "1.1.0",
    });
    writeFileSync(
      formatAppUpdateStatePath(dataDir),
      JSON.stringify({
        current: null,
        futureField: { keep: true },
        lastResult: null,
        pending: {
          from: current,
          id: "update-1",
          requestedAt: "2026-09-23T00:00:00.000Z",
          to: current,
        },
        schemaVersion: 1,
      }),
    );

    await createController({ current, dataDir }).onFullStackReady();

    expect(
      JSON.parse(readFileSync(formatAppUpdateStatePath(dataDir), "utf8")),
    ).toMatchObject({ futureField: { keep: true }, pending: null });
  });

  it("records a failure when bb starts a different version than the pending update", async () => {
    const dataDir = scratchDir();
    const current = stagePackage({
      packageRoot: join(dataDir, "npx", "bb-app"),
      version: "1.0.0",
    });
    const target = stagePackage({
      packageRoot: formatNpmRevisionPackageRoot(dataDir, "1.1.0"),
      version: "1.1.0",
    });
    await mutateAppUpdateState(dataDir, (state) => ({
      ...state,
      pending: {
        from: current,
        id: "update-1",
        requestedAt: "2026-09-23T00:00:00.000Z",
        to: target,
      },
    }));
    const controller = createController({ current, dataDir });

    await controller.onFullStackReady();

    const state = await readAppUpdateState(dataDir);
    expect(state.pending).toBeNull();
    expect(state.lastResult).toMatchObject({
      message: "bb started 1.0.0 instead of 1.1.0.",
      outcome: "failed",
      phase: "startup",
    });
    expect(readdirSync(formatAppUpdateVersionsDir(dataDir))).toEqual(["1.1.0"]);
  });

  it("acknowledges the last result on request", async () => {
    const { dataDir, port, current } = setUp();
    await mutateAppUpdateState(dataDir, (state) => ({
      ...state,
      lastResult: {
        acknowledged: false,
        finishedAt: "2026-09-23T00:00:00.000Z",
        from: current,
        id: "result-1",
        logTail: [],
        message: "boom",
        outcome: "failed",
        phase: "install",
        to: current,
      },
    }));

    port.request("r1", { id: "result-1", type: "acknowledge-result" });
    await port.response("r1");

    expect((await readAppUpdateState(dataDir)).lastResult?.acknowledged).toBe(
      true,
    );
    expect(port.statuses().at(-1)?.lastResult?.acknowledged).toBe(true);
  });
});
