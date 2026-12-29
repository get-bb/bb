import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createFakePluginHost } from "@get-bb/plugin/bb-only/testing";
import { startHost } from "@get-bb/plugin/testing/host";
import type { CallToolResult } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";
import { ACCESS_MIGRATIONS, createAccessStore } from "../access.js";
import {
  ConnectionError,
  MIGRATIONS,
  createConnectionStore,
} from "../connections.js";
import type { ResolvedConnection } from "../connections.js";
import { createGateway } from "../engine/gateway.js";
import { exposedUri } from "../engine/names.js";
import { modernRequest } from "../testing/harness.js";
import { ProtocolErrorCode } from "@modelcontextprotocol/client";
import type { AskLaunch, Gateway } from "../engine/gateway.js";
import { createSecretBox } from "../secrets.js";
import { createConnectionService } from "../service.js";
import type { ConnectionService } from "../service.js";
import type { Principal } from "../tokens.js";
import { launchDigest } from "./contract.js";
import { createStdioHostEntry } from "./host-entry.js";
import { createHostRuntime } from "./host-runtime.js";
import type { HostRuntime } from "./host-runtime.js";
import { STDIO_MIGRATIONS, createLaunchService } from "./launch.js";
import type { MachineInfo } from "./launch.js";
import { HostProcessTransport } from "./transport.js";
import type { StdioHost } from "./transport.js";
import { StdioHost as StdioHostService } from "./contract.js";

const SERVER = fileURLToPath(
  new URL("../testing/fake-stdio-server.mjs", import.meta.url),
);
const HOST_ID = "host_bee";
const THREAD: Principal = {
  tokenId: "thread:thr_one",
  threadId: "thr_one",
  projectId: "proj_one",
  hostId: null,
};

interface Rig {
  service: ConnectionService;
  runtime: HostRuntime;
  machines: Map<string, MachineInfo>;
  asked: string[];
  call(name: string, args?: Record<string, unknown>): Promise<CallToolResult>;
  gateway: Gateway;
}

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function text(result: CallToolResult): string {
  return result.content
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("");
}

async function until(check: () => boolean, ms = 8_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function createRig(
  options: {
    idleMs?: number;
    maxPerMachine?: () => number;
    failing?: Set<"start" | "stop">;
    askLaunch?: (rig: Rig) => AskLaunch;
  } = {},
): Rig {
  const plugin = createFakePluginHost({ pluginId: "bb--mcp-gateway" });
  cleanups.push(() => plugin.harness.lifecycle.dispose());
  const db = plugin.bb.storage.database();
  plugin.bb.storage.migrate(db, [
    ...MIGRATIONS,
    ...ACCESS_MIGRATIONS,
    ...STDIO_MIGRATIONS,
  ]);
  const box = createSecretBox(randomBytes(32));
  const store = createConnectionStore(db, box);
  const switches = createAccessStore(db);
  const home = mkdtempSync(join(tmpdir(), "mcp-stdio-home-"));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const runtime = createHostRuntime({
    baseEnv: () => ({ ...process.env, PARENT_SECRET: "daemon-only" }),
    resolve: (command) => (command === "node" ? process.execPath : null),
    home,
    graceMs: 500,
  });
  cleanups.push(() => runtime.dispose());
  const worker = startHost(
    createStdioHostEntry(() => runtime),
    { paths: { dataDir: home, tempDir: home } },
  );
  const machine = worker.service(StdioHostService);
  const host: StdioHost = {
    resolve: (_hostId, ...args) => machine.resolve(...args),
    start: async (_hostId, ...args) => {
      if (options.failing?.has("start")) throw new Error("the host is away");
      return machine.start(...args);
    },
    write: (_hostId, ...args) => machine.write(...args),
    read: (_hostId, ...args) => machine.read(...args),
    stop: async (_hostId, ...args) => {
      if (options.failing?.has("stop")) throw new Error("the host is away");
      return machine.stop(...args);
    },
  };
  const machines = new Map<string, MachineInfo>([
    [HOST_ID, { id: HOST_ID, name: "bee", online: true, permission: "full" }],
  ]);
  const launch = createLaunchService({
    db,
    host,
    machine: async (hostId) => machines.get(hostId) ?? null,
    log: () => undefined,
    maxPerMachine: options.maxPerMachine ?? (() => 16),
    readWaitMs: 200,
    ...(options.idleMs === undefined ? {} : { idleMs: options.idleMs }),
  });
  cleanups.push(() => launch.close());
  const targetOf = (connection: ResolvedConnection) => {
    if (connection.command === null) throw new Error("http in a stdio test");
    return launch.target({ ...connection, command: connection.command });
  };
  let rig: Rig | null = null;
  const gateway = createGateway({
    connections: (scope) =>
      (scope === null
        ? store.listEnabled()
        : store.resolveMany(switches.visible(scope))
      ).map(targetOf),
    box,
    version: "0.0.0-test",
    log: () => undefined,
    ...(options.askLaunch === undefined
      ? {}
      : {
          askLaunch: (input) => {
            if (rig === null) throw new Error("no rig");
            return options.askLaunch!(rig)(input);
          },
        }),
  });
  cleanups.push(() => gateway.close());
  const service = createConnectionService(store, gateway, {
    target: targetOf,
    oauth: {
      forget: () => undefined,
      summaries: () => new Map(),
      needsSignIn: () => new Map(),
      machines: () => new Map(),
      choices: () => new Map(),
      organizationUse: () => false,
    },
    switches,
    launch,
    changed: () => gateway.catalogChanged(),
  });
  rig = {
    service,
    gateway,
    runtime,
    machines,
    asked: [],
    call: (name, args = {}) =>
      gateway.callTool({
        name,
        arguments: args,
        principal: THREAD,
        signal: new AbortController().signal,
      }),
  };
  return rig;
}

function running(rig: Rig): number {
  return rig.runtime.sessions().length;
}

function spec(args: string[] = [SERVER], env: string[] = []) {
  return { hostId: HOST_ID, command: process.execPath, args, cwd: null, env };
}

describe("local-command connections", () => {
  it("starts nothing before a person approves the exact command", async () => {
    const rig = createRig({
      askLaunch:
        (current) =>
        async ({ connection }) => {
          current.asked.push(connection.slug);
          return false;
        },
    });
    const { connection, probe } = await rig.service.addCommand(
      { name: "Files", slug: "files", command: spec() },
      null,
    );
    expect(probe).toBeNull();
    expect(connection.launch).toMatchObject({ approved: false });
    await expect(rig.service.test("files")).resolves.toMatchObject({
      ok: false,
      reason: "needs_approval",
    });
    const listed = await rig.service.tools(undefined, {
      threadId: "thr_one",
      projectId: "proj_one",
    });
    expect(listed.failed[0]?.error).toMatch(/only after a person approves/u);
    const result = await rig.call("files__echo", { text: "hi" });
    expect(result.isError).toBe(true);
    expect(rig.runtime.sessions()).toEqual([]);
  });

  it("probes an approved command without calling a tool, then stops it", async () => {
    const rig = createRig();
    const { connection } = await rig.service.addCommand(
      { name: "Files", slug: "files", command: spec([SERVER, "--probe"]) },
      null,
    );
    const digest = launchDigest(spec([SERVER, "--probe"]));
    const { probe } = await rig.service.approveLaunch(
      connection.id,
      digest,
      "user:settings",
    );
    expect(probe).toMatchObject({
      ok: true,
      serverName: "fake-stdio",
      toolCount: 6,
    });
    await until(() => rig.runtime.sessions().length === 0);
    const logs = rig.service.logs("files").join("\n");
    expect(logs).toContain("fake-stdio started with --probe");
    expect(logs).not.toMatch(/complained|crashing/u);
    expect(rig.service.get("files").launch).toMatchObject({
      approved: true,
      approvedBy: "user:settings",
    });
  });

  it("needs a new approval after any change and refuses a stale one", async () => {
    const rig = createRig();
    const first = spec([SERVER, "--one"]);
    const { connection } = await rig.service.addCommand(
      { name: "Files", slug: "files", command: first },
      { digest: launchDigest(first), approvedBy: "user:settings" },
    );
    expect(connection.launch?.approved).toBe(true);
    const second = spec([SERVER, "--two"]);
    await rig.service.update("files", { command: second });
    expect(rig.service.get("files").launch?.approved).toBe(false);
    await expect(rig.service.test("files")).resolves.toMatchObject({
      reason: "needs_approval",
    });
    await expect(
      rig.service.approveLaunch("files", launchDigest(first), "user:settings"),
    ).rejects.toBeInstanceOf(ConnectionError);
    const moved = { ...second, hostId: "host_other" };
    await rig.service.update("files", { command: moved });
    await expect(
      rig.service.approveLaunch("files", launchDigest(second), "user:settings"),
    ).rejects.toBeInstanceOf(ConnectionError);
    expect(rig.runtime.sessions()).toEqual([]);
  });

  it("asks in the thread on first use and runs only after a yes", async () => {
    const rig = createRig({
      askLaunch:
        (current) =>
        async ({ connection }) => {
          current.asked.push(connection.slug);
          const digest =
            current.service.get(connection.id).launch?.digest ?? "";
          await current.service.approveLaunch(
            connection.id,
            digest,
            "user:thread:thr_one",
          );
          return true;
        },
    });
    await rig.service.addCommand(
      { name: "Files", slug: "files", command: spec() },
      null,
    );
    const result = await rig.call("files__echo", { text: "hi" });
    expect(text(result)).toBe("echo: hi");
    expect(rig.asked).toEqual(["files"]);
  });

  it("asks before a resource read or a prompt starts the command too", async () => {
    let answer = false;
    const rig = createRig({
      askLaunch:
        (current) =>
        async ({ connection, tool }) => {
          current.asked.push(tool);
          if (!answer) return false;
          const digest =
            current.service.get(connection.id).launch?.digest ?? "";
          await current.service.approveLaunch(
            connection.id,
            digest,
            "user:thread:thr_one",
          );
          return true;
        },
    });
    await rig.service.addCommand(
      { name: "Files", slug: "files", command: spec() },
      null,
    );
    const uri = exposedUri("files", "fixture://greeting");
    const signal = new AbortController().signal;
    await expect(
      rig.gateway.readResource({ uri, principal: THREAD, signal }),
    ).rejects.toThrow(/not approved/u);
    expect(rig.runtime.sessions()).toEqual([]);
    answer = true;
    const read = await rig.gateway.readResource({
      uri,
      principal: THREAD,
      signal,
    });
    expect(JSON.stringify(read.contents)).toContain("hello from stdio");
    await rig.service.revokeLaunch("files");
    answer = false;
    await expect(
      rig.gateway.getPrompt({
        name: "files__greet",
        arguments: {},
        principal: THREAD,
        signal,
      }),
    ).rejects.toThrow(/not approved/u);
    answer = true;
    const prompt = await rig.gateway.getPrompt({
      name: "files__greet",
      arguments: {},
      principal: THREAD,
      signal,
    });
    expect(JSON.stringify(prompt.messages)).toContain("greetings from stdio");
    expect(rig.asked).toEqual([uri, uri, "files__greet", "files__greet"]);
  });

  it("refuses a resource read with a clear request error when the command is not approved, or while the person is asked", async () => {
    let answer: boolean | "asking" = false;
    const rig = createRig({ askLaunch: () => async () => answer });
    await rig.service.addCommand(
      { name: "Files", slug: "files", command: spec() },
      null,
    );
    const uri = exposedUri("files", "fixture://greeting");
    const reply = await modernRequest(rig.gateway, {
      view: { kind: "aggregate" },
      principal: THREAD,
      method: "resources/read",
      params: { uri },
    });
    expect(reply.error).toMatchObject({
      code: ProtocolErrorCode.InvalidRequest,
      message: expect.stringMatching(/its command was not approved/u),
    });
    answer = "asking";
    await expect(
      rig.gateway.readResource({
        uri,
        principal: THREAD,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(/the person is being asked/u);
    expect(text(await rig.call("files__echo", { text: "x" }))).toMatch(
      /the person is being asked/u,
    );
    expect(rig.runtime.sessions()).toEqual([]);
  });

  it("lists an approved command's tools for an agent's instructions only while it runs", async () => {
    const rig = createRig();
    const command = spec();
    const { connection } = await rig.service.addCommand(
      { name: "Files", slug: "files", command },
      null,
    );
    await rig.service.approveLaunch(
      connection.id,
      launchDigest(command),
      "user:settings",
    );
    await until(() => running(rig) === 0);
    const idle = await rig.gateway.listTools(null, { startNothing: true });
    expect(idle.tools).toEqual([]);
    expect(running(rig)).toBe(0);
    await rig.call("files__echo", { text: "one" });
    const warm = await rig.gateway.listTools(null, { startNothing: true });
    expect(warm.tools.map((entry) => entry.name)).toContain("files__echo");
    expect(running(rig)).toBe(1);
  });

  it("runs one process for callers that cannot be asked anything, after the probe's has stopped", async () => {
    const rig = createRig();
    const command = spec();
    const { connection } = await rig.service.addCommand(
      { name: "Files", slug: "files", command },
      null,
    );
    await rig.service.approveLaunch(
      connection.id,
      launchDigest(command),
      "user:settings",
    );
    await until(() => running(rig) === 0);
    await rig.call("files__echo", { text: "one" });
    await rig.gateway.callTool({
      name: "files__echo",
      arguments: { text: "two" },
      principal: { ...THREAD, tokenId: "thread:thr_two", threadId: "thr_two" },
      signal: new AbortController().signal,
    });
    await rig.service.tools("files");
    expect(running(rig)).toBe(1);
  });

  it("hands over the approved values only, and hides them from the log", async () => {
    const rig = createRig();
    const command = spec([SERVER], ["API_KEY"]);
    await rig.service.addCommand(
      {
        name: "Files",
        slug: "files",
        command,
        env: { API_KEY: "sk-very-secret" },
      },
      { digest: launchDigest(command), approvedBy: "user:settings" },
    );
    expect(JSON.stringify(rig.service.get("files"))).not.toContain(
      "sk-very-secret",
    );
    expect(text(await rig.call("files__env", { name: "API_KEY" }))).toBe(
      "sk-very-secret",
    );
    expect(text(await rig.call("files__env", { name: "PARENT_SECRET" }))).toBe(
      "<unset>",
    );
    await rig.call("files__complain", { line: "key is sk-very-secret" });
    await until(() =>
      rig.service.logs("files").some((line) => line.includes("key is")),
    );
    const logs = rig.service.logs("files").join("\n");
    expect(logs).toContain("key is [hidden]");
    expect(logs).not.toContain("sk-very-secret");
  });

  it("refuses to start without its values, offline, or on a restricted machine", async () => {
    const rig = createRig();
    const command = spec([SERVER], ["API_KEY"]);
    await rig.service.addCommand(
      { name: "Files", slug: "files", command },
      { digest: launchDigest(command), approvedBy: "user:settings" },
    );
    expect(rig.service.get("files").launch?.missingValues).toEqual(["API_KEY"]);
    await expect(rig.service.test("files")).resolves.toMatchObject({
      ok: false,
      error: expect.stringMatching(/needs a value for API_KEY/u),
    });
    await rig.service.setEnvValues("files", { API_KEY: "value" });
    rig.machines.set(HOST_ID, {
      id: HOST_ID,
      name: "bee",
      online: false,
      permission: "full",
    });
    await expect(rig.service.test("files")).resolves.toMatchObject({
      error: expect.stringMatching(/bee is offline/u),
    });
    rig.machines.set(HOST_ID, {
      id: HOST_ID,
      name: "bee",
      online: true,
      permission: "accept-edits",
    });
    await expect(rig.service.test("files")).resolves.toMatchObject({
      error: expect.stringMatching(/limits permission mode to accept-edits/u),
    });
    expect(rig.runtime.sessions()).toEqual([]);
  });

  it(
    "starts again on demand after a crash and backs off from a crash loop",
    { timeout: 30_000 },
    async () => {
      const rig = createRig();
      const command = spec();
      await rig.service.addCommand(
        { name: "Files", slug: "files", command },
        { digest: launchDigest(command), approvedBy: "user:settings" },
      );
      expect(text(await rig.call("files__echo", { text: "one" }))).toBe(
        "echo: one",
      );
      expect((await rig.call("files__crash")).isError).toBe(true);
      await until(() => rig.service.get("files").launch?.lastExit?.code === 3);
      expect(text(await rig.call("files__echo", { text: "two" }))).toBe(
        "echo: two",
      );

      const failing = spec([SERVER, "--exit-at-once"]);
      await rig.service.update("files", { command: failing });
      await rig.service.approveLaunch(
        "files",
        launchDigest(failing),
        "user:settings",
      );
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await rig.service.test("files");
      }
      await until(() => rig.service.get("files").launch?.retryAt !== null);
      await expect(rig.service.test("files")).resolves.toMatchObject({
        error: expect.stringMatching(
          /keeps exiting soon after it starts \(exited with code 7\)/u,
        ),
      });
    },
  );

  describe("at the limit of processes per machine", { timeout: 30_000 }, () => {
    async function commands(rig: Rig, slugs: string[]): Promise<void> {
      for (const slug of slugs) {
        const command = spec([SERVER, slug]);
        await rig.service.addCommand(
          { name: slug, slug, command },
          { digest: launchDigest(command), approvedBy: "user:settings" },
        );
      }
      await until(() => running(rig) === 0);
    }
    async function echo(rig: Rig, slug: string): Promise<string> {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return text(await rig.call(`${slug}__echo`, { text: slug }));
    }
    const runs = (rig: Rig, slugs: string[]): string[] =>
      slugs.filter((slug) => rig.service.get(slug).launch?.running === 1);

    it("stops the one idle longest to start another", async () => {
      const rig = createRig({ maxPerMachine: () => 2 });
      const slugs = ["one", "two", "three"];
      await commands(rig, slugs);
      expect(await echo(rig, "one")).toBe("echo: one");
      expect(await echo(rig, "two")).toBe("echo: two");
      expect(await echo(rig, "one")).toBe("echo: one");

      expect(await echo(rig, "three")).toBe("echo: three");
      expect(runs(rig, slugs)).toEqual(["one", "three"]);
      expect(running(rig)).toBe(2);
      expect(rig.service.logs("two").join("\n")).toContain(
        "the machine is at its process limit",
      );

      expect(await echo(rig, "two")).toBe("echo: two");
      expect(runs(rig, slugs)).toEqual(["two", "three"]);
    });

    it("refuses only while every process is busy, and names the setting", async () => {
      const rig = createRig({ maxPerMachine: () => 1 });
      await commands(rig, ["one", "two"]);
      await echo(rig, "one");
      const waiting = rig.call("one__wait", { ms: 1_000 });
      expect(await echo(rig, "two")).toMatch(
        /^bee already runs 1 local MCP processes \(limit 1\).*make room for two\..*"Local processes per machine" \(maxProcesses\)/u,
      );
      expect(text(await waiting)).toBe("waited");
      expect(await echo(rig, "two")).toBe("echo: two");
      expect(running(rig)).toBe(1);
    });

    it("never stops a process that a call is about to use", async () => {
      const rig = createRig({ maxPerMachine: () => 1 });
      await commands(rig, ["one", "two"]);
      for (let round = 0; round < 6; round += 1) {
        const answers = await Promise.all(
          ["one", "two"].map(async (slug) =>
            text(await rig.call(`${slug}__echo`, { text: slug })),
          ),
        );
        for (const answer of answers)
          expect(answer).toMatch(/^echo: |limit 1/u);
        expect(answers.join()).toContain("echo: ");
      }
    });

    it("gives a place back when a start fails, or when stopping the idle one does", async () => {
      const failing = new Set<"start" | "stop">();
      const rig = createRig({ maxPerMachine: () => 1, failing });
      await commands(rig, ["one", "two"]);

      failing.add("start").add("stop");
      for (const slug of ["one", "two", "one"])
        expect(await echo(rig, slug)).toContain("the host is away");
      failing.clear();
      expect(await echo(rig, "one")).toBe("echo: one");

      failing.add("stop");
      expect(await echo(rig, "two")).toBe("echo: two");
      failing.clear();
      expect(await echo(rig, "one")).toBe("echo: one");
      expect(runs(rig, ["one", "two"])).toEqual(["one"]);
    });

    it("gives a place back and stops the process even when its client fails to close", async () => {
      const calls: string[] = [];
      const host: StdioHost = {
        resolve: () => Promise.reject(new Error("unused")),
        start: () => Promise.resolve({ pid: 1 }),
        write: () => Promise.resolve({ written: 1 }),
        read: () => new Promise(() => undefined),
        stop: async () => {
          calls.push("stop");
          return { stopped: true };
        },
      };
      const { hostId, ...launch } = spec();
      const transport = new HostProcessTransport(host, {
        hostId,
        session: "session_1",
        launch,
        digest: launchDigest(spec()),
        env: {},
        events: {
          started: () => undefined,
          stderr: () => undefined,
          activity: () => undefined,
          exited: () => calls.push("exited"),
        },
      });
      transport.onclose = () => {
        throw new Error("the client failed to close");
      };
      await transport.start();
      await expect(transport.close()).rejects.toThrow("failed to close");
      expect(calls).toEqual(["stop", "exited"]);
    });

    it("stays within it when several start at once", async () => {
      const rig = createRig({ maxPerMachine: () => 2 });
      const slugs = ["one", "two", "three", "four"];
      await commands(rig, slugs);
      await Promise.all(slugs.map((slug) => echo(rig, slug)));
      expect(running(rig)).toBeLessThanOrEqual(2);
    });

    it("applies a lower limit when the next process starts", async () => {
      let limit = 3;
      const rig = createRig({ maxPerMachine: () => limit });
      const slugs = ["one", "two", "three", "four"];
      await commands(rig, slugs);
      for (const slug of ["one", "two", "three"]) await echo(rig, slug);
      limit = 1;
      expect(await echo(rig, "one")).toBe("echo: one");
      expect(running(rig)).toBe(3);

      const waiting = rig.call("three__wait", { ms: 1_000 });
      expect(await echo(rig, "four")).toContain("limit 1");
      expect(running(rig)).toBe(3);
      await waiting;
      expect(await echo(rig, "four")).toBe("echo: four");
      expect(runs(rig, slugs)).toEqual(["four"]);
      expect(running(rig)).toBe(1);
    });
  });

  it("leaves a stopped modern server stopped, though bb listened to its changes", async () => {
    const rig = createRig({ idleMs: 300 });
    const command = spec([SERVER, "--modern"]);
    await rig.service.addCommand(
      { name: "Files", slug: "files", command },
      { digest: launchDigest(command), approvedBy: "user:settings" },
    );
    expect(text(await rig.call("files__echo", { text: "x" }))).toBe("echo: x");
    await until(() => running(rig) === 0);
    const starts = (): number =>
      rig.service.logs("files").filter((line) => line.includes("[bb] started"))
        .length;
    const before = starts();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(starts()).toBe(before);
    expect(running(rig)).toBe(0);
  });

  it(
    "stops the process when idle, disabled or removed",
    { timeout: 30_000 },
    async () => {
      const rig = createRig({ idleMs: 300 });
      const command = spec();
      await rig.service.addCommand(
        { name: "Files", slug: "files", command },
        { digest: launchDigest(command), approvedBy: "user:settings" },
      );
      await rig.call("files__echo", { text: "x" });
      expect(rig.runtime.sessions().length).toBeGreaterThan(0);
      await until(() => rig.runtime.sessions().length === 0);
      expect(rig.service.logs("files").join("\n")).toContain("stopping: idle");

      await rig.call("files__echo", { text: "y" });
      expect(rig.runtime.sessions().length).toBeGreaterThan(0);
      await rig.service.update("files", { enabled: false });
      await until(() => rig.runtime.sessions().length === 0);

      await rig.service.update("files", { enabled: true });
      await rig.call("files__echo", { text: "z" });
      await rig.service.revokeLaunch("files");
      await until(() => rig.runtime.sessions().length === 0);
      expect(rig.service.get("files").launch?.approved).toBe(false);

      await rig.service.approveLaunch(
        "files",
        launchDigest(command),
        "user:settings",
      );
      await rig.call("files__echo", { text: "w" });
      await rig.service.remove("files");
      await until(() => rig.runtime.sessions().length === 0);
    },
  );
});
