import { existsSync } from "node:fs";
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stopVerifiedProcess } from "@bb/config/verified-process-stop";
import { environments, hosts } from "@bb/db";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import { seedHostSession } from "../helpers/seed.js";
import {
  api,
  completedTurns,
  createServerPlacedThread,
  getThread,
  storedRows,
  timelineText,
  waitFor,
  waitForStatus,
  type StoredRow,
} from "../helpers/server-placed.js";
import {
  endNaps,
  installBbHarnessPlugin,
  nap,
  setToolMode,
  sleeping,
  turnOnBbHarness,
} from "../helpers/bb-harness.js";
import {
  createTestAppHarness,
  startTestServer,
  type RunningTestServer,
  type TestAppHarness,
} from "../helpers/test-app.js";

const PLUGIN_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../plugins/bb-harness",
);
const PROVIDER_ID = "bb-harness";
const HOST_ENTRY_PATH = join(PLUGIN_ROOT, "host.ts");
const SLOW = 30_000;

type HostHandler = (
  input: unknown,
  context: unknown,
) => unknown | Promise<unknown>;

let hostHandlers: Record<string, HostHandler> = {};

async function loadHostHandlers(): Promise<void> {
  const entry = (await import(HOST_ENTRY_PATH)) as {
    default: { handlers: Record<string, HostHandler> };
  };
  hostHandlers = entry.default.handlers;
}

interface Machine {
  hostId: string;
  methods: string[];
  cancelled: string[];
  failing: Set<string>;
  hold: { method: string; when: "before" | "after" } | null;
  held: number;
  stop(): void;
}

function connectMachine(
  harness: TestAppHarness,
  name: string,
  options: { id?: string; dataDir?: string } = {},
): Machine {
  const { host, session } = seedHostSession(harness.deps, {
    name,
    id: options.id,
  });
  const running = new Map<string, AbortController>();
  const lifecycle = new AbortController();
  const handlers = hostHandlers;
  const dataDir = options.dataDir ?? join(tmpdir(), `bb-machine-${host.id}`);
  const stopped = new Promise<never>((_resolve, reject) => {
    lifecycle.signal.addEventListener("abort", () => {
      reject(new Error("host plugin worker exited (0)"));
    });
  });
  stopped.catch(() => undefined);
  const machine: Machine = {
    hostId: host.id,
    methods: [],
    cancelled: [],
    failing: new Set(),
    hold: null,
    held: 0,
    stop() {
      lifecycle.abort();
      for (const call of running.values()) {
        call.abort();
      }
      responder.unregister();
    },
  };
  const responder = registerHostRpcResponder(harness, {
    hostId: host.id,
    sessionId: session.id,
    handle: async (request) => {
      const command = request.command;
      if (command.type === "plugin.host.cancel") {
        machine.cancelled.push(command.callId);
        running.get(command.callId)?.abort();
        return { ok: true, result: { cancelled: true } };
      }
      if (command.type === "plugin.host.dispose") {
        for (const call of running.values()) {
          call.abort();
        }
        return { ok: true, result: { disposed: true } } as never;
      }
      if (command.type !== "plugin.host.call") {
        throw new Error(`Unexpected RPC ${command.type}`);
      }
      const handler = handlers[command.method];
      if (handler === undefined) {
        throw new Error(`The host entry has no method ${command.method}`);
      }
      machine.methods.push(command.method);
      if (machine.failing.has(command.method)) {
        return {
          ok: false,
          errorCode: "plugin_host_call_failed",
          errorMessage: "host plugin worker exited (0)",
        };
      }
      const abort = new AbortController();
      running.set(command.callId, abort);
      const hold =
        machine.hold?.method === command.method ? machine.hold : null;
      try {
        if (hold?.when === "before") {
          machine.held += 1;
          await stopped;
        }
        const output = await handler(command.input, {
          signal: abort.signal,
          lifecycle: { signal: lifecycle.signal },
          experimental_paths: { dataDir, tempDir: tmpdir() },
          experimental_emitSignal: async () => {
            throw new Error("not available in this test");
          },
          experimental_watch: async () => {
            throw new Error("not available in this test");
          },
          experimental_retainWorker: () => ({ dispose: async () => {} }),
        });
        if (hold?.when === "after") {
          machine.held += 1;
          await stopped;
        }
        return { ok: true, result: { output: output as never } };
      } catch (error) {
        return {
          ok: false,
          errorCode: "plugin_host_handler_failed",
          errorMessage: error instanceof Error ? error.message : String(error),
        };
      } finally {
        running.delete(command.callId);
      }
    },
  });
  return machine;
}

function distinct(methods: string[]): string[] {
  return methods.filter((method, index) => methods[index - 1] !== method);
}

function toolLine(name: string, input: Record<string, unknown>): string {
  return `/tool ${name} ${JSON.stringify(input)}`;
}

function completed(
  rows: StoredRow[],
  itemType: string,
): Record<string, unknown>[] {
  return rows
    .filter((row) => row.type === "item/completed")
    .map((row) => row.data.item as Record<string, unknown>)
    .filter((item) => item.type === itemType);
}

function started(
  rows: StoredRow[],
  itemType: string,
): Record<string, unknown>[] {
  return rows
    .filter((row) => row.type === "item/started")
    .map((row) => row.data.item as Record<string, unknown>)
    .filter((item) => item.type === itemType);
}

describe("bb harness's tools on machines", () => {
  let harness: RunningTestServer;
  let directory: string;
  let machine: Machine | null;

  beforeEach(async () => {
    await loadHostHandlers();
    machine = null;
    directory = await mkdtemp(join(tmpdir(), "bb-bb-harness-machine-"));
    harness = await startTestServer({ seedFirstPartyProviders: false });
    harness.pluginService.bindSdk({ baseUrl: harness.baseUrl });
    turnOnBbHarness(harness);
    const entry = await installBbHarnessPlugin(harness);
    expect(entry.statusDetail ?? entry.status).toBe("running");
    await setToolMode(harness, "direct");
  }, 60_000);

  afterEach(async () => {
    setSeam({});
    machine?.stop();
    await harness.close();
    endNaps();
    expect(harness.db.select().from(environments).all()).toEqual([]);
    await rm(directory, { recursive: true, force: true });
  });

  it("B3: with no machine the list is empty, a command fails with the reason, and the agent still answers", async () => {
    const thread = await createServerPlacedThread(
      harness,
      PROVIDER_ID,
      [
        toolLine("machines", {}),
        toolLine("bash", { machine: "bee", command: "echo hi" }),
      ].join("\n"),
    );
    await waitForStatus(harness, thread.id, "idle", SLOW);
    expect(harness.db.select().from(hosts).all()).toEqual([]);

    const rows = storedRows(harness, thread.id);
    expect(completed(rows, "toolCall")).toEqual([
      expect.objectContaining({
        tool: "machines",
        status: "completed",
        result: expect.stringContaining(
          "No machine is connected to this bb server.",
        ),
      }),
    ]);
    const [command] = completed(rows, "commandExecution");
    expect(command).toMatchObject({
      command: "echo hi",
      status: "failed",
    });
    expect(command?.aggregatedOutput).toBe(
      'There is no machine "bee". No machine is connected to this bb server. A machine has to be enrolled before commands can run or files can be read.',
    );
    expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
    expect(String(completed(rows, "agentMessage").at(-1)?.text)).toContain(
      'The tool returned:\n\n<harness>\n[error] There is no machine "bee". No machine is connected to this bb server.',
    );
  }, 60_000);

  it("B3: a call without a machine is refused before anything runs", async () => {
    machine = connectMachine(harness, "bee");
    const thread = await createServerPlacedThread(
      harness,
      PROVIDER_ID,
      toolLine("bash", { command: "echo hi" }),
    );
    await waitForStatus(harness, thread.id, "idle", SLOW);
    const [command] = completed(
      storedRows(harness, thread.id),
      "commandExecution",
    );
    expect(command).toMatchObject({ status: "failed" });
    expect(String(command?.aggregatedOutput)).toMatch(/machine/u);
    expect(machine.methods).toEqual([]);
  }, 60_000);

  it.skipIf(process.platform === "win32")(
    "B3: a command runs with bash and is told its thread and project, and a time limit over the most allowed is refused before anything runs",
    async () => {
      machine = connectMachine(harness, "bee");
      const thread = await createServerPlacedThread(
        harness,
        PROVIDER_ID,
        [
          toolLine("bash", {
            machine: "bee",
            command: 'echo "$BB_THREAD_ID $BB_PROJECT_ID" a{1,2}',
          }),
          toolLine("bash", {
            machine: "bee",
            command: "echo never",
            timeout_seconds: 900,
          }),
        ].join("\n"),
      );
      await waitForStatus(harness, thread.id, "idle", SLOW);

      expect(thread.projectId).not.toBe("");
      const [told, refused] = completed(
        storedRows(harness, thread.id),
        "commandExecution",
      );
      expect(told).toMatchObject({
        status: "completed",
        exitCode: 0,
        aggregatedOutput: `${thread.id} ${thread.projectId} a1 a2\n`,
      });
      expect(refused).toMatchObject({ status: "failed" });
      expect(String(refused?.aggregatedOutput)).toMatch(
        /^timeout_seconds is at most 600 here, so the command was not run\./u,
      );
      expect(
        machine.methods.filter((method) => method === "commandStart"),
      ).toHaveLength(1);
    },
    60_000,
  );

  it.skipIf(process.platform === "win32")(
    "B3: bash, read, write and edit run on the machine they name, each as a tool row with input, live output and result",
    async () => {
      machine = connectMachine(harness, "bee");
      const file = join(directory, "notes.txt");
      const thread = await createServerPlacedThread(
        harness,
        PROVIDER_ID,
        [
          toolLine("machines", {}),
          toolLine("write", {
            machine: "bee",
            path: file,
            content: "one\ntwo\nthree\n",
          }),
          toolLine("edit", {
            machine: "bee",
            path: file,
            old_text: "two",
            new_text: "2",
          }),
          toolLine("read", { machine: machine.hostId, path: file }),
          toolLine("bash", {
            machine: "BEE",
            command:
              "printf 'start\\n'; sleep 1; cat notes.txt; printf 'end\\n'",
            cwd: directory,
          }),
        ].join("\n"),
        { permissionMode: "full" },
      );
      expect(thread.environmentId).toBeNull();
      const firstOutput = await waitFor(
        "the command's first output while it is still running",
        () => {
          const rows = storedRows(harness, thread.id);
          const output = rows.find(
            (row) => row.type === "item/commandExecution/outputDelta",
          );
          return output !== undefined &&
            completed(rows, "commandExecution").length === 0
            ? output
            : null;
        },
        SLOW,
      );
      expect(firstOutput.data.delta).toBe("start\n");
      await waitForStatus(harness, thread.id, "idle", SLOW);

      const rows = storedRows(harness, thread.id);
      expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
      expect(distinct(machine.methods)).toEqual([
        "describe",
        "write",
        "edit",
        "read",
        "commandStart",
        "commandRead",
      ]);
      expect(await readFile(file, "utf8")).toBe("one\n2\nthree\n");

      expect(completed(rows, "toolCall")).toEqual([
        expect.objectContaining({
          tool: "machines",
          status: "completed",
          result: expect.stringMatching(
            new RegExp(`^bee \\(id ${machine.hostId}\\): online, `, "u"),
          ),
        }),
      ]);

      expect(started(rows, "fileChange")).toEqual([
        expect.objectContaining({
          changes: [expect.objectContaining({ path: `bee:${file}` })],
        }),
        expect.objectContaining({
          changes: [expect.objectContaining({ path: `bee:${file}` })],
        }),
      ]);
      const [written, edited] = completed(rows, "fileChange") as {
        status: string;
        changes: { path: string; kind: string; diff: string }[];
      }[];
      expect(written).toMatchObject({
        status: "completed",
        changes: [{ path: `bee:${file}`, kind: "add" }],
      });
      expect(written?.changes[0]?.diff).toContain("+one\n+two\n+three");
      expect(edited).toMatchObject({
        status: "completed",
        changes: [{ path: `bee:${file}`, kind: "update" }],
      });
      expect(edited?.changes[0]?.diff).toContain(" one\n-two\n+2\n three");

      expect(completed(rows, "fileRead")).toEqual([
        expect.objectContaining({
          path: `${machine.hostId}:${file}`,
          status: "completed",
        }),
      ]);

      expect(started(rows, "commandExecution")).toEqual([
        expect.objectContaining({
          command: "printf 'start\\n'; sleep 1; cat notes.txt; printf 'end\\n'",
          cwd: `BEE:${directory}`,
        }),
      ]);
      const [command] = completed(rows, "commandExecution");
      expect(command).toMatchObject({
        status: "completed",
        exitCode: 0,
        aggregatedOutput: "start\none\n2\nthree\nend\n",
      });
      const outputRows = rows.filter(
        (row) => row.type === "item/commandExecution/outputDelta",
      );
      expect(outputRows.length).toBeGreaterThanOrEqual(2);
      const live = outputRows.map((row) => String(row.data.delta)).join("");
      expect(live.startsWith("start\n")).toBe(true);
      expect("start\none\n2\nthree\nend\n".startsWith(live)).toBe(true);
      expect(String(completed(rows, "agentMessage").at(-1)?.text)).toBe(
        "The tool returned:\n\nstart\none\n2\nthree\nend\nExit code: 0.",
      );
    },
    60_000,
  );

  it("C3: a command that cannot start says why, and one the machine never takes ends as interrupted, saying the machine could not be reached", async () => {
    setSeam({ startWithinMs: 600 });
    machine = connectMachine(harness, "bee");
    const missing = join(directory, "missing");
    const first = await createServerPlacedThread(
      harness,
      PROVIDER_ID,
      toolLine("bash", { machine: "bee", command: "echo never", cwd: missing }),
    );
    await waitForStatus(harness, first.id, "idle", SLOW);
    expect(
      completed(storedRows(harness, first.id), "commandExecution"),
    ).toEqual([
      expect.objectContaining({
        status: "failed",
        aggregatedOutput: `The command could not be started on bee: The directory ${missing} does not exist`,
      }),
    ]);

    machine.failing.add("commandStart");
    machine.methods.length = 0;
    const second = await createServerPlacedThread(
      harness,
      PROVIDER_ID,
      toolLine("bash", { machine: "bee", command: "echo unreachable" }),
    );
    await waitForStatus(harness, second.id, "idle", SLOW);
    expect(
      completed(storedRows(harness, second.id), "commandExecution"),
    ).toEqual([
      expect.objectContaining({
        status: "interrupted",
        aggregatedOutput:
          "The result of this command on bee cannot be collected: the machine has not been reachable for 1 second. The command may still be running there, and nothing has collected its result.",
      }),
    ]);
    expect(
      machine.methods.filter((method) => method === "commandStart").length,
    ).toBeGreaterThan(1);
    expect(machine.methods).not.toContain("commandRead");
    expect(completedTurns(harness, second.id)).toEqual(["completed"]);
  }, 60_000);

  it.skipIf(process.platform === "win32")(
    "C3: stopping a thread, and deleting one, kills the command it was running on the machine",
    async () => {
      machine = connectMachine(harness, "bee", {
        dataDir: join(directory, "daemon"),
      });
      const marker = join(directory, "stopped.txt");
      const command = (tag: string): string =>
        `echo begun; sleep ${nap(`31.${tag}`)}; echo ended >> ${marker}`;
      const stoppedThread = await createServerPlacedThread(
        harness,
        PROVIDER_ID,
        toolLine("bash", { machine: "bee", command: command("0101") }),
      );
      const deletedThread = await createServerPlacedThread(
        harness,
        PROVIDER_ID,
        toolLine("bash", { machine: "bee", command: command("0202") }),
      );
      for (const thread of [stoppedThread, deletedThread]) {
        await waitFor(
          "the command's first output",
          () =>
            storedRows(harness, thread.id).some(
              (row) => row.type === "item/commandExecution/outputDelta",
            ),
          SLOW,
        );
      }
      expect(sleeping("31.0101")).toBe(true);
      expect(sleeping("31.0202")).toBe(true);

      await api(harness, "POST", `/threads/${stoppedThread.id}/stop`);
      await waitForStatus(harness, stoppedThread.id, "idle", SLOW);
      await waitFor(
        "the stopped command to be gone",
        () => !sleeping("31.0101"),
      );
      expect(
        completed(storedRows(harness, stoppedThread.id), "commandExecution"),
      ).toEqual([expect.objectContaining({ status: "interrupted" })]);
      expect(completedTurns(harness, stoppedThread.id)).toEqual([
        "interrupted",
      ]);

      const response = await fetch(
        `${harness.baseUrl}/api/v1/threads/${deletedThread.id}`,
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ childThreadsConfirmed: false }),
        },
      );
      expect(response.status).toBeLessThan(300);
      await waitFor("the deleted thread's command to be gone", () =>
        sleeping("31.0202") ? null : true,
      );
      expect(
        machine.methods.filter((method) => method === "commandKill"),
      ).toEqual(["commandKill", "commandKill"]);
      expect(existsSync(marker)).toBe(false);
    },
    60_000,
  );

  it("C2: the provider offers full access and nothing else, and a thread asked for another mode is refused", async () => {
    expect(
      harness.deps.providerRegistry.getSupportedPermissionModes(PROVIDER_ID),
    ).toEqual(["full"]);
    await expect(
      createServerPlacedThread(harness, PROVIDER_ID, "hello", {
        permissionMode: "accept-edits",
      }),
    ).rejects.toThrow(
      "Provider bb-harness only supports full permission mode.",
    );
    const thread = await createServerPlacedThread(harness, PROVIDER_ID, "hi");
    await waitForStatus(harness, thread.id, "idle", SLOW);
    expect(
      storedRows(harness, thread.id).find(
        (row) => row.type === "client/turn/requested",
      )?.data.execution,
    ).toMatchObject({ permissionMode: "full" });
  }, 60_000);

  for (const ceiling of ["accept-edits", "auto"] as const) {
    it(`C2: on a machine limited to ${ceiling}, bash, write and edit are refused with the reason and nothing is asked; read still works`, async () => {
      machine = connectMachine(harness, "bee");
      const kept = join(directory, "kept.txt");
      const created = join(directory, "created.txt");
      await writeFile(kept, "left alone\n", "utf8");
      await api(
        harness,
        "PATCH",
        `/hosts/${machine.hostId}/permission-ceiling`,
        { maxPermissionMode: ceiling },
      );
      const thread = await createServerPlacedThread(
        harness,
        PROVIDER_ID,
        [
          toolLine("machines", {}),
          toolLine("bash", {
            machine: "bee",
            command: `echo capped > ${created}`,
          }),
          toolLine("write", { machine: "bee", path: created, content: "no" }),
          toolLine("edit", {
            machine: "bee",
            path: kept,
            old_text: "left alone",
            new_text: "changed",
          }),
          toolLine("read", { machine: "bee", path: kept }),
        ].join("\n"),
      );
      await waitForStatus(harness, thread.id, "idle", SLOW);

      const refusal = `The machine "bee" limits permission mode to ${ceiling}, and this agent only works with full access, so it cannot run commands or change files there. It can still read files there.`;
      const rows = storedRows(harness, thread.id);
      expect(machine.methods.filter((method) => method !== "describe")).toEqual(
        ["read"],
      );
      expect(existsSync(created)).toBe(false);
      expect(await readFile(kept, "utf8")).toBe("left alone\n");
      expect(completed(rows, "toolCall")).toEqual([
        expect.objectContaining({
          tool: "machines",
          status: "completed",
          result: expect.stringContaining(
            `online, limited to ${ceiling} by its owner, so this agent can only read files there`,
          ),
        }),
      ]);
      expect(completed(rows, "commandExecution")).toEqual([
        expect.objectContaining({
          status: "failed",
          aggregatedOutput: refusal,
        }),
      ]);
      expect(completed(rows, "fileChange")).toEqual([
        expect.objectContaining({ status: "failed", error: refusal }),
        expect.objectContaining({ status: "failed", error: refusal }),
      ]);
      expect(completed(rows, "fileRead")).toEqual([
        expect.objectContaining({ status: "completed" }),
      ]);
      expect(String(completed(rows, "agentMessage").at(-1)?.text)).toBe(
        "The tool returned:\n\nleft alone\n",
      );
      expect(rows.map((row) => row.type)).not.toContain(
        "system/interaction/lifecycle",
      );
      expect(
        await api<unknown[]>(
          harness,
          "GET",
          `/threads/${thread.id}/interactions`,
        ),
      ).toEqual([]);
      expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
    }, 60_000);
  }
});

type RestartKind = "a clean stop" | "a crash";

interface Seam {
  crashOnClose?: boolean;
  unreachableAfterMs?: number;
  startWithinMs?: number;
}

function setSeam(seam: Seam): void {
  (globalThis as Record<string, unknown>).__bbHarnessTestSeam = seam;
}

async function listen(harness: TestAppHarness): Promise<() => Promise<void>> {
  const port = await new Promise<number>((listening) => {
    const server = serve(
      { hostname: "127.0.0.1", port: 0, fetch: harness.app.fetch },
      (info) => listening(info.port),
    );
    stops.set(harness, server);
  });
  harness.config.serverPort = port;
  harness.pluginService.bindSdk({ baseUrl: `http://127.0.0.1:${port}` });
  return () =>
    new Promise<void>((closed) => {
      stops.get(harness)?.close(() => closed());
    });
}

const stops = new WeakMap<TestAppHarness, ReturnType<typeof serve>>();

describe.skipIf(process.platform === "win32")(
  "a command on a machine across a server restart",
  () => {
    let harness: TestAppHarness;
    let stopListening: () => Promise<void>;
    let directory: string;
    let daemonData: string;
    let machine: Machine;
    let marker: string;

    beforeEach(async () => {
      await loadHostHandlers();
      setSeam({});
      directory = await mkdtemp(join(tmpdir(), "bb-bb-harness-machine-"));
      daemonData = join(directory, "daemon");
      marker = join(directory, "marker.txt");
      harness = await createTestAppHarness({ seedFirstPartyProviders: false });
      stopListening = await listen(harness);
      turnOnBbHarness(harness);
      const entry = await installBbHarnessPlugin(harness);
      expect(entry.statusDetail ?? entry.status).toBe("running");
      await setToolMode(harness, "direct");
      machine = connectMachine(harness, "bee", { dataDir: daemonData });
    }, 60_000);

    afterEach(async () => {
      setSeam({});
      machine.stop();
      await stopListening();
      await harness.cleanup();
      endNaps();
      await rm(directory, { recursive: true, force: true });
    });

    async function stopServer(kind: RestartKind): Promise<Machine> {
      const first = machine;
      setSeam({ crashOnClose: kind === "a crash" });
      await stopListening();
      await harness.shutdown();
      first.stop();
      return first;
    }

    async function startServerAgain(
      options: { seam?: Seam; connect?: boolean } = {},
    ): Promise<void> {
      setSeam(options.seam ?? {});
      const before = harness;
      const hostId = machine.hostId;
      harness = await createTestAppHarness({
        seedFirstPartyProviders: false,
        restartOn: { dataDir: before.config.dataDir, db: before.db },
      });
      stopListening = await listen(harness);
      if (options.connect !== false) {
        machine = connectMachine(harness, "bee", {
          id: hostId,
          dataDir: daemonData,
        });
      }
      await harness.pluginService.reload();
    }

    async function runningCommand(command: string): Promise<string> {
      const thread = await createServerPlacedThread(
        harness,
        PROVIDER_ID,
        toolLine("bash", { machine: "bee", command }),
      );
      await waitFor(
        "the command's first output",
        () =>
          storedRows(harness, thread.id).some(
            (row) => row.type === "item/commandExecution/outputDelta",
          ),
        SLOW,
      );
      return thread.id;
    }

    async function recordDirectory(): Promise<string> {
      const [only, ...others] = await readdir(join(daemonData, "commands"));
      expect(others).toEqual([]);
      return join(daemonData, "commands", String(only));
    }

    function commandRow(threadId: string): Record<string, unknown> {
      const rows = storedRows(harness, threadId);
      const opened = started(rows, "commandExecution");
      const closed = completed(rows, "commandExecution");
      expect(opened).toHaveLength(1);
      expect(closed).toHaveLength(1);
      expect(closed[0]?.id).toBe(opened[0]?.id);
      return closed[0] ?? {};
    }

    function outputOf(threadId: string): string {
      return storedRows(harness, threadId)
        .filter((row) => row.type === "item/commandExecution/outputDelta")
        .map((row) => String(row.data.delta))
        .join("");
    }

    for (const kind of ["a clean stop", "a crash"] satisfies RestartKind[]) {
      for (const moment of [
        "is still running",
        "has finished meanwhile",
      ] as const) {
        it(`C3: a command in flight during ${kind} keeps running on the machine, and when the server is back and it ${moment} the same row carries on to its real result`, async () => {
          const command = `echo begun | tee -a ${marker}; sleep 3; echo ended | tee -a ${marker}`;
          const threadId = await runningCommand(command);
          const rowBefore = started(
            storedRows(harness, threadId),
            "commandExecution",
          )[0];
          expect(outputOf(threadId)).toBe("begun\n");

          const first = await stopServer(kind);
          expect(first.methods).not.toContain("commandKill");
          if (moment === "has finished meanwhile") {
            await waitFor(
              "the command to finish with no server",
              async () => (await readFile(marker, "utf8")) === "begun\nended\n",
              SLOW,
            );
          } else {
            expect(await readFile(marker, "utf8")).toBe("begun\n");
          }
          await startServerAgain();
          expect(await getThread(harness, threadId)).toMatchObject({
            status: "active",
          });
          await waitForStatus(harness, threadId, "idle", SLOW);

          const row = commandRow(threadId);
          expect(row.id).toBe(rowBefore?.id);
          expect(row).toMatchObject({
            command,
            status: "completed",
            exitCode: 0,
            aggregatedOutput: "begun\nended\n",
          });
          expect(outputOf(threadId)).toBe("begun\nended\n");
          expect(await readFile(marker, "utf8")).toBe("begun\nended\n");
          expect(distinct(first.methods)).toEqual([
            "commandStart",
            "commandRead",
          ]);
          expect(distinct(machine.methods)).toEqual(["commandRead"]);
          expect(
            String(
              completed(storedRows(harness, threadId), "agentMessage").at(-1)
                ?.text,
            ),
          ).toBe("The tool returned:\n\nbegun\nended\nExit code: 0.");
          expect(completedTurns(harness, threadId)).toEqual(["completed"]);
          expect(await timelineText(harness, threadId)).not.toMatch(
            /daemon|disconnected|interrupted/iu,
          );
        }, 90_000);
      }
    }

    it("C3: a result that cannot be collected because the process that ran the command is gone ends the row as interrupted and says so, keeping the output it wrote", async () => {
      const threadId = await runningCommand(
        `echo begun | tee -a ${marker}; sleep ${nap("32.7")}; echo ended | tee -a ${marker}`,
      );
      await stopServer("a crash");
      const record = await recordDirectory();
      const pidFile = join(record, "pid");
      expect(
        await stopVerifiedProcess({
          pid: Number(await readFile(pidFile, "utf8")),
          startedAt: (await stat(pidFile)).mtime.toISOString(),
          verifyTokens: [record],
          signal: "SIGKILL",
          timeoutMs: 5_000,
          killTimeoutMs: 5_000,
        }),
      ).toMatchObject({ kind: "stopped" });
      await startServerAgain();
      await waitForStatus(harness, threadId, "idle", SLOW);

      expect(commandRow(threadId)).toMatchObject({
        status: "interrupted",
        aggregatedOutput:
          "begun\nThe result of this command on bee cannot be collected: the process that ran it there ended without recording how the command finished (the machine or its bb daemon was restarted, or that process was killed). Any output above is what it wrote before that. The command may have partially run.",
      });
      expect(machine.methods).not.toContain("commandStart");
      expect(await readFile(marker, "utf8")).toBe("begun\n");
      expect(completedTurns(harness, threadId)).toEqual(["completed"]);
      expect(
        String(
          completed(storedRows(harness, threadId), "agentMessage").at(-1)?.text,
        ),
      ).toContain("ended without recording how the command finished");
    }, 90_000);

    it("C3: a result the machine dropped at its bounds ends the row as interrupted and says so, with the exit code it kept", async () => {
      const threadId = await runningCommand(
        `echo begun | tee -a ${marker}; sleep 1; echo ended | tee -a ${marker}; exit 7`,
      );
      await stopServer("a crash");
      const record = await recordDirectory();
      await waitFor("the command to finish", () =>
        existsSync(join(record, "result.json")),
      );
      await writeFile(join(record, "dropped"), "", "utf8");
      await rm(join(record, "output"));
      await startServerAgain();
      await waitForStatus(harness, threadId, "idle", SLOW);

      expect(commandRow(threadId)).toMatchObject({
        status: "interrupted",
        aggregatedOutput:
          "The result of this command on bee cannot be collected: the machine keeps a finished command for 24 hours and keeps the 200 most recent, and this one passed those limits, so its output was dropped. Exit code: 7.",
      });
      expect(machine.methods).not.toContain("commandStart");
      expect(await readFile(marker, "utf8")).toBe("begun\nended\n");
      expect(completedTurns(harness, threadId)).toEqual(["completed"]);
    }, 90_000);

    it("C3: a command the machine has no record of ends the row as interrupted and says so, and is not started again", async () => {
      const threadId = await runningCommand(
        `echo begun | tee -a ${marker}; sleep 1; echo ended | tee -a ${marker}`,
      );
      await stopServer("a clean stop");
      const record = await recordDirectory();
      await waitFor("the machine to record the result", () =>
        existsSync(join(record, "result.json")),
      );
      await rm(join(daemonData, "commands"), { recursive: true });
      await startServerAgain();
      await waitForStatus(harness, threadId, "idle", SLOW);

      expect(commandRow(threadId)).toMatchObject({
        status: "interrupted",
        aggregatedOutput:
          "The result of this command on bee cannot be collected: the machine has no record of it. Either the request to start it never arrived or the machine's bb data was removed. It may not have run.",
      });
      expect(machine.methods).not.toContain("commandStart");
      expect(await readFile(marker, "utf8")).toBe("begun\nended\n");
      expect(completedTurns(harness, threadId)).toEqual(["completed"]);
    }, 90_000);

    it("C3: a command whose start had not reached the machine when the server went is not started later, and its row says the machine has no record of it", async () => {
      machine.hold = { method: "commandStart", when: "before" };
      const thread = await createServerPlacedThread(
        harness,
        PROVIDER_ID,
        toolLine("bash", { machine: "bee", command: `echo ran >> ${marker}` }),
      );
      await waitFor("the start to be on its way", () => machine.held === 1);
      await stopServer("a crash");
      await startServerAgain();
      await waitForStatus(harness, thread.id, "idle", SLOW);

      expect(commandRow(thread.id)).toMatchObject({
        status: "interrupted",
        aggregatedOutput:
          "The result of this command on bee cannot be collected: the machine has no record of it. Either the request to start it never arrived or the machine's bb data was removed. It may not have run.",
      });
      expect(distinct(machine.methods)).toEqual(["commandRead"]);
      expect(existsSync(marker)).toBe(false);
      expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
    }, 90_000);

    it("C3: with the machine not connected after the restart the row waits, then ends as interrupted saying the machine could not be reached", async () => {
      const threadId = await runningCommand(
        `echo begun | tee -a ${marker}; sleep 1; echo ended | tee -a ${marker}`,
      );
      await stopServer("a crash");
      const restartedAt = Date.now();
      await startServerAgain({
        seam: { unreachableAfterMs: 2_000 },
        connect: false,
      });
      await waitForStatus(harness, threadId, "idle", SLOW);

      expect(Date.now() - restartedAt).toBeGreaterThanOrEqual(2_000);
      const row = commandRow(threadId);
      expect(row.status).toBe("interrupted");
      expect(String(row.aggregatedOutput)).toMatch(
        /^The result of this command on bee cannot be collected: the machine has not been reachable for \d+ seconds\. The command may still be running there, and nothing has collected its result\.$/u,
      );
      expect(await readFile(marker, "utf8")).toBe("begun\nended\n");
      expect(completedTurns(harness, threadId)).toEqual(["completed"]);
    }, 90_000);

    it("C3: a machine that connects a little after the restart still gives its result", async () => {
      const command = `echo begun | tee -a ${marker}; sleep 1; echo ended | tee -a ${marker}`;
      const threadId = await runningCommand(command);
      await stopServer("a crash");
      const hostId = machine.hostId;
      await startServerAgain({
        seam: { unreachableAfterMs: 20_000 },
        connect: false,
      });
      await new Promise((done) => {
        setTimeout(done, 1_500);
      });
      expect(await getThread(harness, threadId)).toMatchObject({
        status: "active",
      });
      expect(
        completed(storedRows(harness, threadId), "commandExecution"),
      ).toEqual([]);
      machine = connectMachine(harness, "bee", {
        id: hostId,
        dataDir: daemonData,
      });
      await waitForStatus(harness, threadId, "idle", SLOW);

      expect(commandRow(threadId)).toMatchObject({
        status: "completed",
        exitCode: 0,
        aggregatedOutput: "begun\nended\n",
      });
      expect(distinct(machine.methods)).toEqual(["commandRead"]);
      expect(await readFile(marker, "utf8")).toBe("begun\nended\n");
    }, 90_000);

    it("C3: a thread stopped after the restart while the machine is not connected still has its command killed once the machine connects", async () => {
      const threadId = await runningCommand(
        `echo begun; sleep ${nap("32.7")}; echo ended | tee -a ${marker}`,
      );
      await stopServer("a crash");
      const hostId = machine.hostId;
      await startServerAgain({ connect: false });
      await waitFor(
        "the thread to be followed again",
        async () => (await getThread(harness, threadId)).status === "active",
        SLOW,
      );
      await api(harness, "POST", `/threads/${threadId}/stop`);
      await waitForStatus(harness, threadId, "idle", SLOW);
      expect(sleeping("32.7")).toBe(true);

      machine = connectMachine(harness, "bee", {
        id: hostId,
        dataDir: daemonData,
      });
      await expect
        .poll(
          () => ({
            killReceived: machine.methods.includes("commandKill"),
            commandRunning: sleeping("32.7"),
          }),
          { timeout: SLOW },
        )
        .toEqual({ killReceived: true, commandRunning: false });
      expect(machine.methods).not.toContain("commandStart");
      expect(existsSync(marker)).toBe(false);
      expect(completedTurns(harness, threadId)).toEqual(["interrupted"]);
    }, 90_000);

    it("C3: a read cut off by a restart is done again, and waits for the machine when it connects a little later", async () => {
      const file = join(directory, "notes.txt");
      await writeFile(file, "alpha beta gamma\n", "utf8");
      machine.hold = { method: "read", when: "before" };
      const thread = await createServerPlacedThread(
        harness,
        PROVIDER_ID,
        toolLine("read", { machine: "bee", path: file }),
      );
      await waitFor("the read to reach the machine", () => machine.held === 1);
      await stopServer("a crash");
      const hostId = machine.hostId;
      await startServerAgain({ connect: false });
      await new Promise((done) => {
        setTimeout(done, 1_000);
      });
      expect(completed(storedRows(harness, thread.id), "fileRead")).toEqual([]);
      machine = connectMachine(harness, "bee", {
        id: hostId,
        dataDir: daemonData,
      });
      await waitForStatus(harness, thread.id, "idle", SLOW);

      const rows = storedRows(harness, thread.id);
      expect(started(rows, "fileRead")).toHaveLength(1);
      expect(completed(rows, "fileRead")).toEqual([
        expect.objectContaining({ status: "completed", path: `bee:${file}` }),
      ]);
      expect(String(completed(rows, "agentMessage").at(-1)?.text)).toBe(
        "The tool returned:\n\nalpha beta gamma\n",
      );
      expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
    }, 90_000);

    for (const when of ["before", "after"] as const) {
      it(`C3: an edit cut off by a restart ${when} the machine made it is made exactly once, and its row ends with the change`, async () => {
        const file = join(directory, "notes.txt");
        await writeFile(file, "alpha beta gamma\n", "utf8");
        machine.hold = { method: "edit", when };
        const thread = await createServerPlacedThread(
          harness,
          PROVIDER_ID,
          toolLine("edit", {
            machine: "bee",
            path: file,
            old_text: "beta",
            new_text: "beta beta",
          }),
        );
        await waitFor(
          "the edit to reach the machine",
          () => machine.held === 1,
        );
        expect(await readFile(file, "utf8")).toBe(
          when === "before" ? "alpha beta gamma\n" : "alpha beta beta gamma\n",
        );
        const first = await stopServer("a crash");
        await startServerAgain();
        await waitForStatus(harness, thread.id, "idle", SLOW);

        expect(await readFile(file, "utf8")).toBe("alpha beta beta gamma\n");
        const rows = storedRows(harness, thread.id);
        expect(started(rows, "fileChange")).toHaveLength(1);
        const changes = completed(rows, "fileChange") as {
          status: string;
          changes: { diff: string }[];
        }[];
        expect(changes).toHaveLength(1);
        expect(changes[0]?.status).toBe("completed");
        expect(changes[0]?.changes[0]?.diff).toContain(
          "-alpha beta gamma\n+alpha beta beta gamma",
        );
        expect(first.methods).toEqual(["edit"]);
        expect(machine.methods).toEqual(["edit"]);
        expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
      }, 90_000);
    }
  },
);
