import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
  createTestAppHarness,
  startTestServer,
  type RunningTestServer,
  type TestAppHarness,
} from "../helpers/test-app.js";

const PLUGIN_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../plugins/provider-pi-durable",
);
const PROVIDER_ID = "server-agent";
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
  stop(): void;
}

function connectMachine(
  harness: TestAppHarness,
  name: string,
  id?: string,
): Machine {
  const { host, session } = seedHostSession(harness.deps, { name, id });
  const methods: string[] = [];
  const cancelled: string[] = [];
  const running = new Map<string, AbortController>();
  const lifecycle = new AbortController();
  const handlers = hostHandlers;
  const responder = registerHostRpcResponder(harness, {
    hostId: host.id,
    sessionId: session.id,
    handle: async (request) => {
      const command = request.command;
      if (command.type === "plugin.host.cancel") {
        cancelled.push(command.callId);
        running.get(command.callId)?.abort();
        return { ok: true, result: { cancelled: true } };
      }
      if (command.type === "plugin.host.dispose") {
        return { ok: true, result: { disposed: true } } as never;
      }
      if (command.type !== "plugin.host.call") {
        throw new Error(`Unexpected RPC ${command.type}`);
      }
      const handler = handlers[command.method];
      if (handler === undefined) {
        throw new Error(`The host entry has no method ${command.method}`);
      }
      methods.push(command.method);
      if (
        command.method === "exec" &&
        JSON.stringify(command.input).includes("lose the worker")
      ) {
        return {
          ok: false,
          errorCode: "plugin_host_call_failed",
          errorMessage: "host plugin worker exited (0)",
        };
      }
      const abort = new AbortController();
      running.set(command.callId, abort);
      try {
        const output = await handler(command.input, {
          signal: abort.signal,
          lifecycle: { signal: lifecycle.signal },
          experimental_paths: { dataDir: tmpdir(), tempDir: tmpdir() },
          experimental_emitSignal: async (signal: string, payload: unknown) => {
            harness.pluginService.handleHostSignal({
              authenticatedHostId: host.id,
              pluginId: command.pluginId,
              generation: command.generation,
              signal,
              payload: payload as never,
            });
          },
          experimental_watch: async () => {
            throw new Error("not available in this test");
          },
          experimental_retainWorker: () => ({ dispose: async () => {} }),
        });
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
  return {
    hostId: host.id,
    methods,
    cancelled,
    stop() {
      lifecycle.abort();
      responder.unregister();
    },
  };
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

interface PendingApproval {
  id: string;
  status: string;
  payload: {
    kind: string;
    reason: string | null;
    subject: { kind: string; itemId: string; command: string; cwd: string };
  };
}

function pendingApproval(harness: TestAppHarness, threadId: string) {
  return waitFor(
    "a pending approval",
    async () => {
      const list = await api<PendingApproval[]>(
        harness,
        "GET",
        `/threads/${threadId}/interactions`,
      );
      return list.find((interaction) => interaction.status === "pending");
    },
    SLOW,
  );
}

describe("the server agent's tools on machines", () => {
  let harness: RunningTestServer;
  let directory: string;
  let machine: Machine | null;

  beforeEach(async () => {
    await loadHostHandlers();
    machine = null;
    directory = await mkdtemp(join(tmpdir(), "bb-server-agent-machine-"));
    harness = await startTestServer({ seedFirstPartyProviders: false });
    harness.pluginService.bindSdk({ baseUrl: harness.baseUrl });
    const entry = await harness.pluginService.installPath(PLUGIN_ROOT);
    expect(entry.statusDetail ?? entry.status).toBe("running");
  }, 60_000);

  afterEach(async () => {
    machine?.stop();
    await harness.close();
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

  it("B3: bash, read, write and edit run on the machine they name, each as a tool row with input, live output and result", async () => {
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
          command: "printf 'start\\n'; sleep 1; cat notes.txt; printf 'end\\n'",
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
    expect(machine.methods).toEqual([
      "describe",
      "write",
      "edit",
      "read",
      "exec",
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
    expect(outputRows.map((row) => String(row.data.delta)).join("")).toBe(
      "start\none\n2\nthree\nend\n",
    );
    expect(String(completed(rows, "agentMessage").at(-1)?.text)).toBe(
      "The tool returned:\n\nstart\none\n2\nthree\nend\nExit code: 0.",
    );
  }, 60_000);

  it("B3: a command that cannot start says why, and one whose machine drops the call ends as interrupted", async () => {
    machine = connectMachine(harness, "bee");
    const thread = await createServerPlacedThread(
      harness,
      PROVIDER_ID,
      [
        toolLine("bash", {
          machine: "bee",
          command: "echo never",
          cwd: join(directory, "missing"),
        }),
        toolLine("bash", { machine: "bee", command: "echo lose the worker" }),
      ].join("\n"),
      { permissionMode: "full" },
    );
    await waitForStatus(harness, thread.id, "idle", SLOW);
    const [unstarted, dropped] = completed(
      storedRows(harness, thread.id),
      "commandExecution",
    );
    expect(unstarted).toMatchObject({ status: "failed" });
    expect(String(unstarted?.aggregatedOutput)).toMatch(
      /^The command could not be started on bee: spawn .* ENOENT$/u,
    );
    expect(dropped).toMatchObject({
      status: "interrupted",
      aggregatedOutput:
        "The command on bee was cut off before it finished and may have partially run (host plugin worker exited (0)).",
    });
    expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
  }, 60_000);

  it("B3: under accept-edits a command waits for approval and runs once it is allowed", async () => {
    machine = connectMachine(harness, "bee");
    const file = join(directory, "allowed.txt");
    const thread = await createServerPlacedThread(
      harness,
      PROVIDER_ID,
      [
        toolLine("write", {
          machine: "bee",
          path: join(directory, "edit-needs-no-approval.txt"),
          content: "written\n",
        }),
        toolLine("bash", {
          machine: "bee",
          command: `echo allowed > ${file}`,
        }),
      ].join("\n"),
      { permissionMode: "accept-edits" },
    );
    const pending = await pendingApproval(harness, thread.id);
    const rows = storedRows(harness, thread.id);
    expect(completed(rows, "fileChange")).toHaveLength(1);
    const open = rows.find(
      (row) =>
        row.type === "item/started" &&
        (row.data.item as { type?: string }).type === "commandExecution",
    );
    expect(pending.payload).toMatchObject({
      kind: "approval",
      reason: "Run on bee",
      subject: {
        kind: "command",
        command: `echo allowed > ${file}`,
        itemId: (open?.data.item as { id: string }).id,
        cwd: "bee:~",
      },
    });
    expect(await getThread(harness, thread.id)).toMatchObject({
      status: "active",
    });
    expect(machine.methods).not.toContain("exec");
    expect(existsSync(file)).toBe(false);

    await api(
      harness,
      "POST",
      `/threads/${thread.id}/interactions/${pending.id}/resolve`,
      { decision: "allow_once", grantedPermissions: null },
    );
    await waitForStatus(harness, thread.id, "idle", SLOW);
    expect(await readFile(file, "utf8")).toBe("allowed\n");
    expect(
      completed(storedRows(harness, thread.id), "commandExecution"),
    ).toEqual([expect.objectContaining({ status: "completed", exitCode: 0 })]);
    expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
  }, 60_000);

  it("B3: a denied command does not run, its row says so, and the agent goes on", async () => {
    machine = connectMachine(harness, "bee");
    const file = join(directory, "denied.txt");
    const thread = await createServerPlacedThread(
      harness,
      PROVIDER_ID,
      toolLine("bash", { machine: "bee", command: `echo no > ${file}` }),
      { permissionMode: "accept-edits" },
    );
    const pending = await pendingApproval(harness, thread.id);
    await api(
      harness,
      "POST",
      `/threads/${thread.id}/interactions/${pending.id}/resolve`,
      { decision: "deny" },
    );
    await waitForStatus(harness, thread.id, "idle", SLOW);

    const rows = storedRows(harness, thread.id);
    expect(machine.methods).not.toContain("exec");
    expect(existsSync(file)).toBe(false);
    expect(completed(rows, "commandExecution")).toEqual([
      expect.objectContaining({
        command: `echo no > ${file}`,
        status: "interrupted",
        approvalStatus: "denied",
      }),
    ]);
    expect(
      rows
        .filter((row) => row.type === "system/interaction/lifecycle")
        .map((row) => (row.data.interaction as { status: string }).status),
    ).toEqual(["pending", "resolving", "resolved"]);
    expect(String(completed(rows, "agentMessage").at(-1)?.text)).toBe(
      "The tool returned:\n\n<harness>\n[error] Tool call blocked: The user declined to let this command run.\n</harness>",
    );
    expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
  }, 60_000);

  it("B3: a machine's permission ceiling makes a full-access thread ask, because the plugin applies it", async () => {
    machine = connectMachine(harness, "bee");
    await api(harness, "PATCH", `/hosts/${machine.hostId}/permission-ceiling`, {
      maxPermissionMode: "accept-edits",
    });
    const thread = await createServerPlacedThread(
      harness,
      PROVIDER_ID,
      toolLine("bash", { machine: "bee", command: "echo capped" }),
      { permissionMode: "full" },
    );
    const pending = await pendingApproval(harness, thread.id);
    expect(pending.payload.subject.command).toBe("echo capped");
    expect(machine.methods).not.toContain("exec");
    await api(
      harness,
      "POST",
      `/threads/${thread.id}/interactions/${pending.id}/resolve`,
      { decision: "allow_once", grantedPermissions: null },
    );
    await waitForStatus(harness, thread.id, "idle", SLOW);
    expect(
      completed(storedRows(harness, thread.id), "commandExecution"),
    ).toEqual([
      expect.objectContaining({
        status: "completed",
        aggregatedOutput: "capped\n",
      }),
    ]);
    expect(await timelineText(harness, thread.id)).toContain("capped");
  }, 60_000);
});

type RestartKind = "a clean stop" | "a crash";

function setCrashOnClose(crash: boolean): void {
  (globalThis as Record<string, unknown>).__bbPiDurableTestSeam = {
    crashOnClose: crash,
  };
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

describe("a command on a machine across a server restart", () => {
  let harness: TestAppHarness;
  let stopListening: () => Promise<void>;
  let directory: string;
  let machine: Machine;

  beforeEach(async () => {
    await loadHostHandlers();
    setCrashOnClose(false);
    directory = await mkdtemp(join(tmpdir(), "bb-server-agent-machine-"));
    harness = await createTestAppHarness({ seedFirstPartyProviders: false });
    stopListening = await listen(harness);
    const entry = await harness.pluginService.installPath(PLUGIN_ROOT);
    expect(entry.statusDetail ?? entry.status).toBe("running");
    machine = connectMachine(harness, "bee");
  }, 60_000);

  afterEach(async () => {
    setCrashOnClose(false);
    machine.stop();
    await stopListening();
    await harness.cleanup();
    await rm(directory, { recursive: true, force: true });
  });

  for (const kind of ["a clean stop", "a crash"] satisfies RestartKind[]) {
    it(`B3: a command in flight during ${kind} is not run twice, ends as interrupted, and the agent goes on`, async () => {
      const marker = join(directory, "marker.txt");
      const command = `echo begun | tee -a ${marker}; sleep 3; echo ended | tee -a ${marker}`;
      const thread = await createServerPlacedThread(
        harness,
        PROVIDER_ID,
        toolLine("bash", { machine: "bee", command }),
        { permissionMode: "full" },
      );
      await waitFor(
        "the command's first output",
        () =>
          storedRows(harness, thread.id).some(
            (row) => row.type === "item/commandExecution/outputDelta",
          ),
        SLOW,
      );
      const first = machine;
      setCrashOnClose(kind === "a crash");
      await stopListening();
      await harness.shutdown();
      setCrashOnClose(false);
      const cancelledAtStop = [...first.cancelled];
      const before = harness;
      harness = await createTestAppHarness({
        seedFirstPartyProviders: false,
        restartOn: { dataDir: before.config.dataDir, db: before.db },
      });
      stopListening = await listen(harness);
      machine = connectMachine(harness, "bee", first.hostId);
      await harness.pluginService.reload();
      expect(await getThread(harness, thread.id)).toMatchObject({
        status: "active",
      });
      await waitForStatus(harness, thread.id, "idle", SLOW);
      first.stop();

      const rows = storedRows(harness, thread.id);
      expect(cancelledAtStop).toHaveLength(1);
      expect(first.methods).toEqual(["exec"]);
      expect(machine.methods).toEqual([]);
      expect(await readFile(marker, "utf8")).toBe("begun\n");
      expect(started(rows, "commandExecution")).toHaveLength(1);
      const ended = completed(rows, "commandExecution");
      expect(ended).toEqual([
        expect.objectContaining({ command, status: "interrupted" }),
      ]);
      expect(String(ended[0]?.aggregatedOutput)).toContain(
        "Tool bash was interrupted and may have partially run",
      );
      expect(String(completed(rows, "agentMessage").at(-1)?.text)).toContain(
        "[error] Tool bash was interrupted and may have partially run",
      );
      expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
      expect(await timelineText(harness, thread.id)).not.toMatch(
        /daemon|disconnected/iu,
      );
    }, 90_000);
  }
});
