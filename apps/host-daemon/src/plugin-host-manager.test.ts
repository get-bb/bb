import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostDaemonOnlineRpcCommand } from "@bb/host-daemon-contract";
import type { WatchPathRootArgs } from "@bb/host-watcher";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PluginHostManager } from "./plugin-host-manager.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, rm: vi.fn(actual.rm) };
});

async function* artifactBody(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  yield bytes;
}

type PluginCall = Extract<
  HostDaemonOnlineRpcCommand,
  { type: "plugin.host.call" }
>;

const artifactSource = Buffer.from(`
import { randomUUID } from "node:crypto";
const bootId = randomUUID();
const anySchema = { "~standard": { validate(value) { return { value }; } } };
const stringSchema = { "~standard": { validate(value) { return typeof value === "string" ? { value } : { issues: [{ message: "expected string" }] }; } } };
let lastPaths;
let retainedLease;
let hangOnDispose = false;
const heldEnvironments = new Map();
export default {
  experimental_apiVersion: 1,
  contract: {
    environment: { input: anySchema, output: anySchema },
    releaseEnvironment: { input: anySchema, output: anySchema },
    secretProbe: { input: anySchema, output: anySchema },
    echo: { input: anySchema, output: anySchema },
    wait: { input: anySchema, output: anySchema },
    crash: { input: anySchema, output: anySchema },
    speak: { input: anySchema, output: anySchema },
    stringEcho: { input: stringSchema, output: stringSchema },
    invalidOutput: { input: anySchema, output: stringSchema },
    large: { input: anySchema, output: anySchema },
    pathsAndSignal: { input: anySchema, output: anySchema },
    watch: { input: anySchema, output: anySchema },
    retain: { input: anySchema, output: anySchema },
    hangDispose: { input: anySchema, output: anySchema },
  },
  experimental_signals: { changed: { payload: anySchema } },
  handlers: {
    async secretProbe(input, context) {
      const secret = process.env.TEST_SECRET ?? null;
      if (input.chunks) {
        for (const chunk of input.chunks) {
          await new Promise((resolve) => process.stderr.write(Buffer.from(chunk), resolve));
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      }
      if (input.fail) throw new Error(secret);
      const payload = { type: secret, true: true, ok: true, nested: [{ text: secret }] };
      await context.experimental_emitSignal("changed", payload);
      return payload;
    },
    async environment(input, context) {
      const before = process.env.GATE_VALUE;
      if (input.id) await context.experimental_emitSignal("changed", { id: input.id, pid: process.pid });
      await new Promise((resolve) => {
        if (input.hang) return;
        const finish = () => {
          clearTimeout(timer);
          heldEnvironments.delete(input.id);
          context.signal.removeEventListener("abort", finish);
          resolve();
        };
        const timer = input.hold ? undefined : setTimeout(finish, input.delay ?? 0);
        if (input.hold) heldEnvironments.set(input.id, finish);
        context.signal.addEventListener("abort", finish, { once: true });
        if (context.signal.aborted) finish();
      });
      return { before: before ?? null, after: process.env.GATE_VALUE ?? null, token: process.env.GH_TOKEN ?? null };
    },
    releaseEnvironment(input) {
      const finish = heldEnvironments.get(input.id);
      if (finish === undefined) throw new Error("No held environment for " + input.id);
      finish();
      return { released: true };
    },
    echo(input) { return { input, pid: process.pid, bootId }; },
    wait(_input, context) {
      return new Promise((resolve) => {
        context.signal.addEventListener("abort", () => resolve({ aborted: true }), { once: true });
      });
    },
    crash() { process.exit(17); },
    async speak() {
      await new Promise((resolve) => process.stdout.write("console line\\n", resolve));
      await new Promise((resolve) => process.stderr.write("warning line\\n", resolve));
      return null;
    },
    stringEcho(input) { return input; },
    invalidOutput() { return { nope: true }; },
    large() { return "x".repeat(8 * 1024 * 1024); },
    async pathsAndSignal(_input, context) {
      lastPaths = context.experimental_paths;
      await context.experimental_emitSignal("changed", { reason: "test" });
      return context.experimental_paths;
    },
    async watch(input, context) {
      await context.experimental_watch(
        {
          rootPath: input.rootPath,
          ignoredPaths: [],
          debounceMs: 10,
          maxWaitMs: 100,
        },
        async (event) => {
          await context.experimental_emitSignal("changed", event);
          if (input.listenerDelayMs) {
            await new Promise((resolve) => setTimeout(resolve, input.listenerDelayMs));
          }
        },
      );
      return { watching: true };
    },
    async retain(input, context) {
      if (input.enabled) {
        retainedLease ??= context.experimental_retainWorker();
      } else {
        await retainedLease?.dispose();
        retainedLease = undefined;
      }
      return { retained: retainedLease !== undefined, pid: process.pid, bootId };
    },
    hangDispose() {
      hangOnDispose = true;
      return { enabled: true };
    },
  },
  async dispose() {
    if (hangOnDispose) await new Promise(() => {});
    await retainedLease?.dispose();
    retainedLease = undefined;
    if (lastPaths) {
      const { writeFile } = await import("node:fs/promises");
      await writeFile(lastPaths.dataDir + "/disposed", "yes");
    }
  },
};
`);

function callCommand(overrides: Partial<PluginCall> = {}): PluginCall {
  return {
    type: "plugin.host.call",
    contributedEnv: [],
    pluginId: "fixture",
    generation: "generation-1",
    artifact: {
      digest: createHash("sha256").update(artifactSource).digest("hex"),
      byteLength: artifactSource.byteLength,
    },
    callId: randomUUID(),
    method: "echo",
    input: { value: "hello" },
    timeoutMs: 10_000,
    ...overrides,
  };
}

describe("PluginHostManager", () => {
  const tempDirs: string[] = [];
  const managers: PluginHostManager[] = [];

  afterEach(async () => {
    await Promise.all(managers.splice(0).map((manager) => manager.shutdown()));
    await Promise.all(
      tempDirs.splice(0).map((dir) =>
        rm(dir, {
          recursive: true,
          force: true,
          maxRetries: 20,
          retryDelay: 100,
        }),
      ),
    );
  });

  async function createManager(
    overrides: Partial<ConstructorParameters<typeof PluginHostManager>[0]> = {},
  ): Promise<PluginHostManager> {
    return (await createManagerFixture(overrides)).manager;
  }

  async function createManagerFixture(
    overrides: Partial<ConstructorParameters<typeof PluginHostManager>[0]> = {},
  ): Promise<{ dataDir: string; manager: PluginHostManager }> {
    const dataDir = await mkdtemp(join(tmpdir(), "bb-plugin-host-test-"));
    tempDirs.push(dataDir);
    const manager = new PluginHostManager({
      dataDir,
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
      fetchArtifact: vi.fn(async () => artifactBody(artifactSource)),
      ...overrides,
    });
    managers.push(manager);
    return { dataDir, manager };
  }

  it("isolates a service cancellation and an interrupted write across real workers", async () => {
    const fixture = fileURLToPath(
      new URL(
        "../../../packages/plugin/test/fixtures/meter-worker.ts",
        import.meta.url,
      ),
    );
    const root = await mkdtemp(join(tmpdir(), "bb-meter-"));
    tempDirs.push(root);
    const outfile = join(root, "meter.mjs");
    await build({
      entryPoints: [fixture],
      bundle: true,
      outfile,
      platform: "node",
      target: "node22",
      format: "esm",
    });
    const bytes = await readFile(outfile);
    const artifact = {
      byteLength: bytes.byteLength,
      digest: createHash("sha256").update(bytes).digest("hex"),
    };
    const { request } = (await import(pathToFileURL(outfile).href)) as {
      request(
        name: string,
        args: string[],
      ): Promise<{
        method: string;
        input: {
          signature: string;
          ownerId: string;
          pluginId: string;
          args: string[];
        };
      }>;
    };
    const boot = async (id: string) => {
      const journal = join(root, id);
      const manager = await createManager({
        shellEnv: () => ({ METER_JOURNAL: journal }),
        fetchArtifact: async () => artifactBody(bytes),
      });
      const inspect = await request("inspect", []);
      const command = (method: typeof inspect) =>
        callCommand({ ...method, artifact });
      return {
        manager,
        journal,
        command,
        async inspect() {
          return (await manager.call(command(inspect))).output;
        },
        async history() {
          return (await readFile(journal, "utf8")).trim().split("\n");
        },
      };
    };
    const [a, b] = await Promise.all([boot("a"), boot("b")]);
    const bad = a.command(await request("write", ["bad", "invalid"]));
    await expect(a.manager.call(bad)).rejects.toThrow("service input");
    const stale = await request("inspect", []);
    stale.input.signature = "wrong";
    await expect(a.manager.call(a.command(stale))).rejects.toThrow(
      "declarations differ",
    );
    await expect(stat(a.journal)).rejects.toMatchObject({ code: "ENOENT" });
    const before = await a.inspect();
    if (!before || typeof before !== "object" || Array.isArray(before))
      throw Error("Expected a meter snapshot");
    const other = await b.inspect();
    expect(before).toMatchObject({
      owner: "fixture",
      caller: "reader",
      writes: 0,
    });
    expect(before).not.toEqual(other);
    await expect(
      a.manager.call(a.command(await request("invalid", []))),
    ).rejects.toThrow(/string/iu);
    const waiting = a.command(await request("write", ["one", "wait"]));
    const pending = expect(a.manager.call(waiting)).rejects.toThrow(/cancel/iu);
    await vi.waitFor(
      async () => expect(await a.inspect()).toMatchObject({ writes: 1 }),
      { timeout: 5000 },
    );
    expect(
      a.manager.cancel({
        type: "plugin.host.cancel",
        pluginId: waiting.pluginId,
        generation: waiting.generation,
        callId: waiting.callId,
      }),
    ).toEqual({ cancelled: true });
    await pending;
    await vi.waitFor(async () =>
      expect(await a.inspect()).toMatchObject({
        ...before,
        writes: 1,
        aborts: 1,
      }),
    );
    expect(await b.inspect()).toEqual(other);
    await expect(
      a.manager.call(a.command(await request("write", ["two", "exit"]))),
    ).rejects.toThrow(/exit|disconnect/iu);
    expect(await a.inspect()).toMatchObject({ writes: 0, aborts: 0 });
    expect(await b.inspect()).toEqual(other);
    await Promise.all([a.manager.shutdown(), b.manager.shutdown()]);
    expect(await a.history()).toEqual([
      "start",
      "write one",
      "write two",
      "start",
      "disposed",
    ]);
    expect(await b.history()).toEqual(["start", "disposed"]);
  });

  it("verifies, caches, and reuses one worker for an artifact generation", async () => {
    const fetchArtifact = vi.fn(async () => artifactBody(artifactSource));
    const manager = await createManager({ fetchArtifact });

    const [first, second] = await Promise.all([
      manager.call(callCommand()),
      manager.call(callCommand()),
    ]);

    expect(first.output).toMatchObject({ input: { value: "hello" } });
    expect(Reflect.get(Object(first.output), "pid")).toBe(
      Reflect.get(Object(second.output), "pid"),
    );
    expect(fetchArtifact).toHaveBeenCalledOnce();
  });

  it("scopes setup env, rotates while idle, and returns worker output as-is", async () => {
    const manager = await createManager({
      shellEnv: () => ({ npm_config_user_agent: "test" }),
    });
    const contribution = (value: string) => [
      {
        name: "GATE_VALUE",
        value,
        reason: "Gate",
        source: { core: "machine-environment" as const },
        recordValue: false,
      },
      {
        name: "GH_TOKEN",
        value: 'worker-secret\nwith"quotes',
        reason: "Git",
        source: { core: "machine-git" as const },
        recordValue: false,
      },
    ];
    const [first, rotated] = [
      await manager.call(
        callCommand({
          method: "environment",
          input: { delay: 100 },
          contributedEnv: contribution("first"),
        }),
      ),
      await manager.call(
        callCommand({
          method: "environment",
          input: {},
          contributedEnv: contribution("rotated"),
        }),
      ),
    ];
    expect(first.output).toEqual({
      before: "first",
      after: "first",
      token: 'worker-secret\nwith"quotes',
    });
    expect(rotated.output).toEqual({
      before: "rotated",
      after: "rotated",
      token: 'worker-secret\nwith"quotes',
    });
    expect(
      (await manager.call(callCommand({ method: "environment", input: {} })))
        .output,
    ).toEqual({ before: null, after: null, token: null });
  });

  it("accepts a base64-encoded 20MB recording without daemon changes", async () => {
    const manager = await createManager({ shellEnv: () => ({}) });
    const result = await manager.call(
      callCommand({
        method: "environment",
        input: {
          audioBase64: Buffer.alloc(20 * 1024 * 1024).toString("base64"),
        },
      }),
    );
    expect(result.output).toEqual({ before: null, after: null, token: null });
  });

  describe("environment reuse across active calls", () => {
    async function fixture(startupDelayMs = 0) {
      const source =
        startupDelayMs === 0
          ? artifactSource
          : Buffer.concat([
              Buffer.from(
                `await new Promise((resolve) => setTimeout(resolve, ${startupDelayMs}));\n`,
              ),
              artifactSource,
            ]);
      const onSignal = vi.fn();
      const onWorkerExit = vi.fn();
      const manager = await createManager({
        shellEnv: () => ({ GATE_VALUE: "base" }),
        onSignal,
        onWorkerExit,
        fetchArtifact: vi.fn(async () => artifactBody(source)),
      });
      const command = (id: string, value: string, delay = 0) =>
        callCommand({
          callId: id,
          artifact: {
            digest: createHash("sha256").update(source).digest("hex"),
            byteLength: source.byteLength,
          },
          method: "environment",
          input: { id, delay },
          timeoutMs: 15_000,
          contributedEnv: [
            {
              name: "GATE_VALUE",
              value,
              reason: "test",
              source: { core: "machine-environment" },
              recordValue: false,
            },
          ],
        });
      const cancel = (callId: string) =>
        manager.cancel({
          type: "plugin.host.cancel",
          pluginId: "fixture",
          generation: "generation-1",
          callId,
        });
      const started = (id: string) =>
        expect.objectContaining({
          payload: expect.objectContaining({ id }),
        });
      const waitForStart = (id: string) =>
        expect
          .poll(() => onSignal, { timeout: 10_000 })
          .toHaveBeenCalledWith(started(id));
      return {
        manager,
        command,
        cancel,
        started,
        waitForStart,
        onSignal,
        onWorkerExit,
      };
    }

    it.each(["cancel", "deadline", "same-value"])(
      "preserves a long running call and its PID after %s",
      async (mode) => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
          const {
            manager,
            command,
            cancel,
            started,
            waitForStart,
            onSignal,
            onWorkerExit,
          } = await fixture();
          const initial = await manager.call(callCommand());
          const running = Promise.allSettled([
            manager.call({
              ...command("a", "first"),
              input: { id: "a", hold: true },
            }),
          ]);
          await waitForStart("a");
          const b = command(
            "b",
            mode === "same-value" ? "first" : "second",
            10_000,
          );
          const cancelled = manager
            .call({
              ...b,
              timeoutMs: mode === "deadline" ? 200 : b.timeoutMs,
            })
            .catch((error: unknown) => error);
          await waitForStart("b");
          if (mode === "deadline") await vi.advanceTimersByTimeAsync(200);
          if (mode !== "deadline") {
            expect(cancel("b")).toEqual({ cancelled: true });
            cancel("b");
          }
          const error = await cancelled;
          if (mode === "deadline")
            expect(error).toMatchObject({
              message: expect.stringMatching(/deadline/u),
            });
          else expect(error).toMatchObject({ name: "AbortError" });
          await vi.advanceTimersByTimeAsync(5_000);
          expect(onWorkerExit).not.toHaveBeenCalled();
          await manager.call(
            callCommand({ method: "releaseEnvironment", input: { id: "a" } }),
          );
          expect(await running).toMatchObject([
            {
              status: "fulfilled",
              value: { output: { before: "first", after: "first" } },
            },
          ]);
          expect(onSignal).toHaveBeenCalledWith(started("b"));
          expect(
            (await manager.call(command("c", "third"))).output,
          ).toMatchObject({ before: "third", after: "third" });
          expect(
            (
              await manager.call(
                callCommand({ method: "environment", input: {} }),
              )
            ).output,
          ).toMatchObject({ before: "base", after: "base" });
          expect((await manager.call(callCommand())).output).toEqual(
            initial.output,
          );
          expect(onWorkerExit).not.toHaveBeenCalled();
        } finally {
          vi.useRealTimers();
        }
      },
    );

    it.each([0, 1_500])(
      "keeps the first values until every overlapping call finishes with %ims startup",
      async (startupDelayMs) => {
        const { manager, command, cancel, waitForStart } =
          await fixture(startupDelayMs);
        const a = manager
          .call(command("a", "first", 10_000))
          .catch((error: unknown) => error);
        await waitForStart("a");
        const b = manager
          .call(command("b", "second", 10_000))
          .catch((error: unknown) => error);
        await waitForStart("b");
        cancel("a");
        await expect(a).resolves.toMatchObject({ name: "AbortError" });
        await expect(
          manager.call(command("c", "third")),
        ).resolves.toMatchObject({
          output: { before: "first", after: "first" },
        });
        cancel("b");
        await expect(b).resolves.toMatchObject({ name: "AbortError" });
        await expect(
          manager.call(command("d", "fourth")),
        ).resolves.toMatchObject({
          output: { before: "fourth", after: "fourth" },
        });
      },
    );

    it("disposes with overlapping calls and starts a fresh generation", async () => {
      const { manager, command, waitForStart } = await fixture();
      const a = manager
        .call(command("a", "first", 10_000))
        .catch((error: unknown) => error);
      await waitForStart("a");
      const b = manager
        .call(command("b", "second", 10_000))
        .catch((error: unknown) => error);
      await waitForStart("b");
      await manager.dispose({
        type: "plugin.host.dispose",
        pluginId: "fixture",
        generation: "generation-1",
      });
      expect(await a).toBeInstanceOf(Error);
      expect(await b).toBeInstanceOf(Error);
      await expect(
        manager.call({ ...command("c", "third"), generation: "generation-2" }),
      ).resolves.toMatchObject({ output: { before: "third", after: "third" } });
    });

    it("still force-kills a started handler that ignores cancellation", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const { manager, command, cancel, waitForStart, onWorkerExit } =
          await fixture();
        const initial = await manager.call(callCommand());
        const hung = manager
          .call({
            ...command("hung", "first"),
            input: { id: "hung", hang: true },
          })
          .catch((error: unknown) => error);
        await waitForStart("hung");
        cancel("hung");
        await vi.advanceTimersByTimeAsync(5_000);
        await expect(hung).resolves.toMatchObject({ name: "AbortError" });
        expect(onWorkerExit).toHaveBeenCalledOnce();
        expect((await manager.call(callCommand())).output).not.toEqual(
          initial.output,
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it("abandons a handler that ignores cancellation without killing other calls or pinning its environment", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const { manager, command, cancel, waitForStart, onWorkerExit } =
          await fixture();
        const initial = await manager.call(callCommand());
        const running = manager.call({
          ...command("a", "first"),
          input: { id: "a", hold: true },
        });
        await waitForStart("a");
        const hung = manager
          .call({
            ...command("hung", "first"),
            input: { id: "hung", hang: true },
          })
          .catch((error: unknown) => error);
        await waitForStart("hung");
        cancel("hung");
        await vi.advanceTimersByTimeAsync(5_000);
        await expect(hung).resolves.toMatchObject({ name: "AbortError" });
        await manager.call(
          callCommand({ method: "releaseEnvironment", input: { id: "a" } }),
        );
        await expect(running).resolves.toMatchObject({
          output: { before: "first", after: "first" },
        });
        await expect(
          manager.call(command("rotated", "rotated")),
        ).resolves.toMatchObject({
          output: { before: "rotated", after: "rotated" },
        });
        expect(onWorkerExit).not.toHaveBeenCalled();
        expect((await manager.call(callCommand())).output).toEqual(
          initial.output,
        );
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it.each(["type", "true", "changed"])(
    "preserves worker RPC structure and identifiers when the secret is %s",
    async (secret) => {
      const onSignal = vi.fn();
      const manager = await createManager({ onSignal });
      const command = callCommand({
        callId: secret,
        method: "secretProbe",
        input: {},
        contributedEnv: [
          {
            name: "TEST_SECRET",
            value: secret,
            reason: "Probe",
            source: { core: "machine-environment" },
            recordValue: false,
          },
        ],
      });
      const payload = {
        type: secret,
        true: true,
        ok: true,
        nested: [{ text: secret }],
      };
      expect(await manager.call(command)).toEqual({ output: payload });
      expect(onSignal).toHaveBeenCalledWith({
        pluginId: "fixture",
        generation: "generation-1",
        signal: "changed",
        payload,
      });
      await expect(
        manager.call({ ...command, input: { fail: true } }),
      ).rejects.toThrow(secret);
    },
  );

  it.each([
    "first-line\nsecond-line",
    "first-line\r\nsecond-line",
    "π-first\nsecond-line",
  ])("frames worker stderr as-is across byte chunks: %j", async (secret) => {
    const warn = vi.fn();
    const manager = await createManager({
      logger: { debug: vi.fn(), info: vi.fn(), warn },
    });
    const command = callCommand({
      method: "secretProbe",
      input: {},
      contributedEnv: [
        {
          name: "TEST_SECRET",
          value: secret,
          reason: "Probe",
          source: { core: "machine-environment" },
          recordValue: false,
        },
      ],
    });
    await manager.call(command);
    const bytes = Buffer.from(
      secret.replaceAll("\r\n", "\n").replaceAll("\n", "\r\n") + "\n",
    );
    await manager.call({
      ...command,
      contributedEnv: [],
      input: { chunks: [...bytes].map((byte) => [byte]) },
    });
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        {
          pluginId: "fixture",
          origin: "host",
          stderr: secret.replaceAll("\r\n", "\n").split("\n")[0],
        },
        "Host plugin stderr",
      ),
    );
    const pendingPrefix = Buffer.from(secret.slice(0, 5));
    await manager.call({
      ...command,
      contributedEnv: [],
      input: { chunks: [[...pendingPrefix]] },
    });
    await manager.shutdown();
    const records = warn.mock.calls.filter(
      ([, message]) => message === "Host plugin stderr",
    );
    expect(records.map(([record]) => record.stderr)).toEqual([
      ...secret.replaceAll("\r\n", "\n").split("\n"),
      secret.slice(0, 5),
    ]);
  });

  it("forwards worker stdout and stderr lines with their generation", async () => {
    const onWorkerOutput = vi.fn();
    const manager = await createManager({ onWorkerOutput });
    await manager.call(callCommand({ method: "speak", input: null }));
    await vi.waitFor(() => expect(onWorkerOutput).toHaveBeenCalledTimes(2));
    expect(onWorkerOutput.mock.calls.map(([event]) => event)).toEqual(
      expect.arrayContaining([
        {
          pluginId: "fixture",
          generation: "generation-1",
          stream: "stdout",
          line: "console line",
        },
        {
          pluginId: "fixture",
          generation: "generation-1",
          stream: "stderr",
          line: "warning line",
        },
      ]),
    );
  });

  it("bounds call count and input bytes while worker startup is pending", async () => {
    let resolveCountFetch!: (body: AsyncIterable<Uint8Array>) => void;
    const countFetch = vi.fn(
      () =>
        new Promise<AsyncIterable<Uint8Array>>((resolve) => {
          resolveCountFetch = resolve;
        }),
    );
    const countManager = await createManager({
      fetchArtifact: countFetch,
      maxActiveCallsPerPlugin: 1,
    });
    const firstCountCall = countManager.call(callCommand({ timeoutMs: 20 }));
    const firstDeadline = expect(firstCountCall).rejects.toThrow(
      /deadline before dispatch/u,
    );
    await vi.waitFor(() => expect(countFetch).toHaveBeenCalledOnce());
    await firstDeadline;
    await expect(countManager.call(callCommand())).rejects.toThrow(
      /too many active calls/u,
    );
    resolveCountFetch(artifactBody(artifactSource));

    const input = { value: "1234567890" };
    const inputByteLength = Buffer.byteLength(JSON.stringify(input));
    let resolveByteFetch!: (body: AsyncIterable<Uint8Array>) => void;
    const byteFetch = vi.fn(
      () =>
        new Promise<AsyncIterable<Uint8Array>>((resolve) => {
          resolveByteFetch = resolve;
        }),
    );
    const byteManager = await createManager({
      fetchArtifact: byteFetch,
      maxActiveCallsPerPlugin: 2,
      maxActiveCallInputBytesPerPlugin: inputByteLength * 2 - 1,
    });
    const firstByteCall = byteManager.call(callCommand({ input }));
    await vi.waitFor(() => expect(byteFetch).toHaveBeenCalledOnce());
    await expect(byteManager.call(callCommand({ input }))).rejects.toThrow(
      /active call inputs exceed/u,
    );
    resolveByteFetch(artifactBody(artifactSource));
    await firstByteCall;
  });

  it("keeps only the active artifact digest in each plugin cache", async () => {
    const versionedArtifact = (index: number): Buffer =>
      Buffer.concat([artifactSource, Buffer.from(`\n// version ${index}\n`)]);
    const sources = [
      versionedArtifact(1),
      versionedArtifact(2),
      versionedArtifact(3),
    ] satisfies [Buffer, Buffer, Buffer];
    const sourceByDigest = new Map(
      sources.map((source) => [
        createHash("sha256").update(source).digest("hex"),
        source,
      ]),
    );
    const { dataDir, manager } = await createManagerFixture({
      fetchArtifact: vi.fn(async ({ digest }) => {
        const source = sourceByDigest.get(digest);
        if (source === undefined) throw new Error("unexpected artifact digest");
        return artifactBody(source);
      }),
    });

    for (const [index, source] of sources.entries()) {
      await manager.call(
        callCommand({
          generation: `generation-${index + 1}`,
          artifact: {
            digest: createHash("sha256").update(source).digest("hex"),
            byteLength: source.byteLength,
          },
        }),
      );
    }

    const latestDigest = createHash("sha256").update(sources[2]).digest("hex");
    await expect(
      readdir(join(dataDir, "plugin-host-artifacts", "fixture")),
    ).resolves.toEqual([latestDigest]);
  });

  it("evicts an idle worker and starts it again without reporting a crash", async () => {
    const onWorkerExit = vi.fn();
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
    };
    const manager = await createManager({
      logger,
      onWorkerExit,
      workerIdleTimeoutMs: 20,
    });
    const first = await manager.call(callCommand());
    const firstBootId = Reflect.get(Object(first.output), "bootId");

    await vi.waitFor(
      () =>
        expect(logger.info).toHaveBeenCalledWith(
          expect.objectContaining({
            pluginId: "fixture",
            reason: "host plugin worker became idle",
            forceKilled: false,
          }),
          "Host plugin worker stopped",
        ),
      { timeout: 5_000 },
    );
    const restarted = await manager.call(callCommand());

    expect(Reflect.get(Object(restarted.output), "bootId")).not.toBe(
      firstBootId,
    );
    expect(onWorkerExit).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith(
      expect.objectContaining({ digest: expect.any(String) }),
      "Using cached host artifact",
    );
  });

  it("retains a worker with a lease until the lease is released", async () => {
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
    };
    const manager = await createManager({ logger, workerIdleTimeoutMs: 20 });
    const retained = await manager.call(
      callCommand({ method: "retain", input: { enabled: true } }),
    );
    const retainedBootId = Reflect.get(Object(retained.output), "bootId");

    await new Promise((resolve) => setTimeout(resolve, 100));
    const whileRetained = await manager.call(callCommand());
    expect(Reflect.get(Object(whileRetained.output), "bootId")).toBe(
      retainedBootId,
    );

    await manager.call(
      callCommand({ method: "retain", input: { enabled: false } }),
    );
    await vi.waitFor(
      () =>
        expect(logger.info).toHaveBeenCalledWith(
          expect.objectContaining({
            pluginId: "fixture",
            reason: "host plugin worker became idle",
            forceKilled: false,
          }),
          "Host plugin worker stopped",
        ),
      { timeout: 5_000 },
    );
    const restarted = await manager.call(callCommand());
    expect(Reflect.get(Object(restarted.output), "bootId")).not.toBe(
      retainedBootId,
    );
  });

  it("rejects unverified or invalid artifacts", async () => {
    const tampered = await createManager({
      fetchArtifact: async () => artifactBody(Buffer.from("tampered")),
    });
    await expect(tampered.call(callCommand())).rejects.toThrow(
      /failed verification after retry/u,
    );

    const invalidArtifact = Buffer.from("export default {};\n");
    const invalid = await createManager({
      fetchArtifact: async () => artifactBody(invalidArtifact),
    });
    await expect(
      invalid.call(
        callCommand({
          artifact: {
            digest: createHash("sha256").update(invalidArtifact).digest("hex"),
            byteLength: invalidArtifact.byteLength,
          },
        }),
      ),
    ).rejects.toThrow(/valid host entry/u);
  });

  it("enforces worker-side input, output, and result limits", async () => {
    const manager = await createManager();

    await expect(
      manager.call(callCommand({ method: "stringEcho", input: 42 })),
    ).rejects.toThrow(/expected string/u);
    await expect(
      manager.call(callCommand({ method: "invalidOutput" })),
    ).rejects.toThrow(/expected string/u);
    await expect(
      manager.call(callCommand({ method: "large" })),
    ).rejects.toThrow(/exceeds 8388608 bytes/u);
  });

  it.each([-4_000_000_000_000, 4_000_000_000_000])(
    "enforces relative timeouts with a wall-clock offset of %s",
    async (wallClockMs) => {
      const manager = await createManager();
      await manager.call(callCommand());
      const dateNow = vi.spyOn(Date, "now").mockReturnValue(wallClockMs);
      try {
        await expect(
          manager.call(callCommand({ method: "wait", timeoutMs: 20 })),
        ).rejects.toThrow(/exceeded its deadline/u);
      } finally {
        dateNow.mockRestore();
      }
    },
  );

  it("disposes deliberately without reporting a crash", async () => {
    const onWorkerExit = vi.fn();
    const manager = await createManager({ onWorkerExit });
    const command = callCommand();
    await manager.call(command);

    await expect(
      manager.dispose({
        type: "plugin.host.dispose",
        pluginId: command.pluginId,
        generation: command.generation,
      }),
    ).resolves.toEqual({ disposed: true });
    expect(onWorkerExit).not.toHaveBeenCalled();
  });

  it("waits for temporary directory cleanup without racing another removal", async () => {
    const manager = await createManager();
    const command = callCommand({ method: "pathsAndSignal" });
    const result = await manager.call(command);
    const tempDir = Reflect.get(Object(result.output), "tempDir");
    const { rm: remove } =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    let removalStarted = false;
    let releaseRemoval!: () => void;
    const removalGate = new Promise<void>((resolve) => {
      releaseRemoval = resolve;
    });
    let notifyRemoval!: () => void;
    const started = new Promise<void>((resolve) => {
      notifyRemoval = resolve;
    });
    const rmSpy = vi
      .spyOn(fs, "rm")
      .mockImplementation(async (path, options) => {
        if (path === tempDir) {
          if (removalStarted) {
            throw Object.assign(
              new Error("EPERM: concurrent directory removal"),
              {
                code: "EPERM",
                syscall: "scandir",
              },
            );
          }
          removalStarted = true;
          notifyRemoval();
          await removalGate;
        }
        await remove(path, options);
      });
    const disposed = Promise.allSettled([
      manager.dispose({
        type: "plugin.host.dispose",
        pluginId: command.pluginId,
        generation: command.generation,
      }),
    ]);
    try {
      await started;
      await new Promise<void>((resolve) => setImmediate(resolve));
      releaseRemoval();
      expect(await disposed).toEqual([
        { status: "fulfilled", value: { disposed: true } },
      ]);
      await expect(stat(tempDir)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      releaseRemoval();
      await disposed;
      rmSpy.mockRestore();
    }
  });

  it("forwards typed signals and owns persistent and generation-temp paths", async () => {
    const onSignal = vi.fn();
    const manager = await createManager({ onSignal });
    const command = callCommand({ method: "pathsAndSignal" });
    const result = await manager.call(command);
    const paths = result.output as { dataDir: string; tempDir: string };

    await vi.waitFor(() => expect(onSignal).toHaveBeenCalledOnce());
    expect(onSignal).toHaveBeenCalledWith({
      pluginId: "fixture",
      generation: "generation-1",
      signal: "changed",
      payload: { reason: "test" },
    });
    await manager.dispose({
      type: "plugin.host.dispose",
      pluginId: command.pluginId,
      generation: command.generation,
    });
    await expect(
      readFile(join(paths.dataDir, "disposed"), "utf8"),
    ).resolves.toBe("yes");
    await expect(stat(paths.tempDir)).rejects.toThrow();
  });

  it("backpressures native watch delivery and disposes watches with the worker", async () => {
    const onSignal = vi.fn();
    const stop = vi.fn(async () => undefined);
    let watcher: WatchPathRootArgs | undefined;
    const manager = await createManager({
      onSignal,
      workerIdleTimeoutMs: 20,
      hostWatcher: {
        watchPathRoot(args) {
          watcher = args;
          return stop;
        },
      },
    });
    const command = callCommand({
      method: "watch",
      input: { rootPath: "/tmp/workspace", listenerDelayMs: 100 },
    });
    const call = manager.call(command);
    await vi.waitFor(() => expect(watcher).toBeDefined(), { timeout: 5_000 });
    watcher?.onReady();
    await expect(call).resolves.toEqual({ output: { watching: true } });
    await new Promise((resolve) => setTimeout(resolve, 100));

    watcher?.onChange([{ path: "/tmp/workspace/a", type: "update" }]);
    await vi.waitFor(() => expect(onSignal).toHaveBeenCalledTimes(1));
    watcher?.onChange([
      { path: "/tmp/workspace/b", type: "create" },
      { path: "/tmp/workspace/c", type: "delete" },
    ]);
    await vi.waitFor(() => expect(onSignal).toHaveBeenCalledTimes(2));
    expect(onSignal.mock.calls[1]?.[0]).toMatchObject({
      payload: {
        kind: "changed",
        changes: [
          { path: "/tmp/workspace/b", type: "create" },
          { path: "/tmp/workspace/c", type: "delete" },
        ],
      },
    });

    await manager.dispose({
      type: "plugin.host.dispose",
      pluginId: command.pluginId,
      generation: command.generation,
    });
    expect(stop).toHaveBeenCalledOnce();
  });

  it("recovers after a crash and retires stale generations", async () => {
    const onWorkerExit = vi.fn();
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
    };
    const manager = await createManager({ logger, onWorkerExit });
    const first = await manager.call(callCommand());
    const firstBootId = Reflect.get(Object(first.output), "bootId");

    await expect(
      manager.call(callCommand({ method: "crash" })),
    ).rejects.toThrow(/worker exited/u);
    expect(onWorkerExit).toHaveBeenCalledWith({
      pluginId: "fixture",
      generation: "generation-1",
      reason: "host plugin worker exited (17)",
    });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        pluginId: "fixture",
        generation: "generation-1",
        ready: true,
        exitCode: 17,
        reason: expect.stringContaining("worker exited"),
      }),
      "Host plugin worker exited unexpectedly",
    );
    const restarted = await manager.call(callCommand());
    expect(Reflect.get(Object(restarted.output), "bootId")).not.toBe(
      firstBootId,
    );

    await manager.reconcileGenerations([]);
    await expect(manager.call(callCommand())).rejects.toThrow(/is retired/u);
    await expect(
      manager.call(callCommand({ generation: "generation-2" })),
    ).resolves.toMatchObject({ output: { input: { value: "hello" } } });
  });

  it("rejects a changed digest within one generation", async () => {
    const manager = await createManager();
    await manager.call(callCommand());

    await expect(
      manager.call(
        callCommand({
          artifact: { digest: "a".repeat(64), byteLength: 123 },
        }),
      ),
    ).rejects.toThrow(/changed artifact digest/u);
  });
});
