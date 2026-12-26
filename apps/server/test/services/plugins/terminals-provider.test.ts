import { terminalSessions } from "@bb/db";
import {
  hostDaemonServerWsMessageSchema,
  type HostDaemonServerWsMessage,
} from "@bb/host-daemon-contract";
import type { TerminalSession } from "@bb/server-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalSessions } from "../../../src/services/terminals/terminal-sessions.js";
import {
  onTerminalSocketClose,
  onTerminalSocketMessage,
  onTerminalSocketOpen,
} from "../../../src/ws/terminal-protocol.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../../helpers/seed.js";
import {
  createTestTerminalStore,
  startTestTerminalPlugin,
} from "../../helpers/terminals.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../../helpers/test-app.js";

const PLUGIN = "bb--terminals";

function socket() {
  const sent: string[] = [];
  return {
    close: vi.fn<(code?: number, reason?: string) => void>(),
    send: (data: string) => void sent.push(data),
    messages: () => sent.map((data) => JSON.parse(data) as { type: string }),
    sent,
  };
}

describe("terminals from the bundled plugin", () => {
  let harness: TestAppHarness;
  let daemon: ReturnType<typeof socket>;
  let host: ReturnType<typeof seedHostSession>["host"];
  let session: ReturnType<typeof seedHostSession>["session"];
  let thread: ReturnType<typeof seedThread>;
  let deletedThread: ReturnType<typeof seedThread>;

  const daemonMessages = (type: HostDaemonServerWsMessage["type"]) =>
    daemon.sent
      .map((data) => hostDaemonServerWsMessageSchema.parse(JSON.parse(data)))
      .filter((message) => message.type === type);
  const request = (path: string, body?: object) =>
    harness.app.request("/api/v1/terminals" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const read = async (id: string) =>
    (await (await request("/" + id)).json()) as TerminalSession;
  const listed = async () =>
    (
      (await (await request("?threadId=" + thread.id)).json()) as {
        sessions: TerminalSession[];
      }
    ).sessions.map(({ id }) => id);
  const exit = (terminalId: string) =>
    harness.deps.terminalShells.handleDaemonTerminalMessage({
      hostId: host.id,
      sessionId: session.id,
      message: {
        type: "terminal.exited",
        terminalId,
        closeReason: "process-exit",
        exitCode: 3,
      },
    });
  function addOld(
    id: string,
    values: Partial<typeof terminalSessions.$inferInsert> = {},
  ) {
    harness.db
      .insert(terminalSessions)
      .values({
        id,
        threadId: thread.id,
        hostId: host.id,
        daemonSessionId: session.id,
        title: id,
        initialCwd: "/tmp",
        cols: 80,
        rows: 24,
        status: "running",
        createdAt: 1_000,
        updatedAt: 1_000,
        ...values,
      })
      .run();
  }
  async function install() {
    const entry = await harness.pluginService.install("builtin:terminals", {
      kind: "root",
    });
    expect(entry).toMatchObject({ id: PLUGIN, status: "running" });
  }

  beforeEach(async () => {
    harness = await createTestAppHarness();
    ({ host, session } = seedHostSession(harness.deps, { id: "machine" }));
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
      path: "/tmp/project",
    });
    const environment = seedEnvironment(harness.deps, {
      hostId: host.id,
      path: "/tmp/workspace",
      projectId: project.id,
      status: "ready",
    });
    const seed = () =>
      seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
        status: "idle",
      });
    thread = seed();
    deletedThread = seed();
    daemon = socket();
    harness.hub.registerDaemon(session.id, host.id, daemon);
  });
  afterEach(() => harness.cleanup());

  it("takes over the terminals an older bb listed, once", async () => {
    addOld("term_running1");
    addOld("term_exited01", {
      status: "exited",
      daemonSessionId: null,
      closeReason: "process-exit",
      exitCode: 2,
      updatedAt: 2_000,
    });
    addOld("term_orphan01", {
      threadId: null,
      environmentId: null,
      daemonSessionId: null,
      status: "disconnected",
    });
    await install();

    expect(await listed()).toEqual(["term_running1"]);
    expect(await read("term_exited01")).toMatchObject({
      status: "exited",
      exitCode: 2,
    });
    expect(await read("term_orphan01")).toMatchObject({
      status: "exited",
      closeReason: "daemon-disconnect",
    });

    exit("term_running1");
    expect(await read("term_running1")).toMatchObject({ exitCode: 3 });
    await harness.pluginService.reload(PLUGIN);
    expect(await read("term_running1")).toMatchObject({
      status: "exited",
      exitCode: 3,
    });
  }, 30_000);

  it("keeps shells while it is off and catches up when it is on again", async () => {
    addOld("term_stays001");
    addOld("term_exits001");
    addOld("term_deleted1", { threadId: deletedThread.id });
    await install();
    const browser = socket();
    const args = {
      outputAcks: false,
      sinceSeq: 0,
      socket: browser,
      terminalId: "term_stays001",
    };
    onTerminalSocketOpen(harness.deps, args);

    await harness.pluginService.setEnabled(PLUGIN, false);
    const off = await request("?threadId=" + thread.id);
    expect(off.status).toBe(501);
    expect(await off.json()).toMatchObject({
      message: "Terminals are off. Turn on the Terminals plugin to use them.",
    });
    expect(daemonMessages("terminal.close")).toEqual([]);

    onTerminalSocketMessage(harness.deps, {
      ...args,
      raw: JSON.stringify({ type: "input", dataBase64: "bHM=" }),
    });
    expect(daemonMessages("terminal.input")).toMatchObject([
      { terminalId: "term_stays001", dataBase64: "bHM=" },
    ]);
    exit("term_exits001");
    harness.deps.terminalSessions.closeDeletedThreadTerminals({
      threadId: deletedThread.id,
    });
    expect(daemonMessages("terminal.close")).toMatchObject([
      { terminalId: "term_deleted1", reason: "thread-deleted" },
    ]);

    await harness.pluginService.setEnabled(PLUGIN, true);
    expect(await listed()).toEqual(["term_stays001"]);
    expect((await read("term_stays001")).lastUserInputAt).not.toBeNull();
    expect(await read("term_exits001")).toMatchObject({
      status: "exited",
      exitCode: 3,
    });
    expect(await read("term_deleted1")).toMatchObject({
      status: "exited",
      closeReason: "thread-deleted",
    });
  }, 30_000);

  it("reattaches shells of a machine that came back while it was off", async () => {
    addOld("term_stays001");
    await install();
    await harness.pluginService.setEnabled(PLUGIN, false);

    harness.deps.terminalSessions.handleDaemonSessionClosed({
      sessionId: session.id,
    });
    harness.deps.terminalSessions.reconcileDisconnectedHostTerminals({
      daemonSessionId: session.id,
      hostId: host.id,
    });
    await harness.pluginService.setEnabled(PLUGIN, true);
    expect(await read("term_stays001")).toMatchObject({ status: "running" });
    expect(daemonMessages("terminal.close")).toEqual([]);
  }, 30_000);

  it("holds requests, windows and exits until the plugins have started", async () => {
    const sessions = new TerminalSessions({
      db: harness.db,
      hub: harness.hub,
      logger: harness.deps.logger,
      shells: harness.deps.terminalShells,
    });
    const deps = { ...harness.deps, terminalSessions: sessions };
    const store = createTestTerminalStore();
    const place = {
      connectionId: session.id,
      cwd: "/tmp",
      environmentId: null,
      hostId: host.id,
      threadId: thread.id,
    };
    for (const terminalId of ["term_open", "term_gone"]) {
      store.create({ ...place, terminalId }, terminalId, {
        cols: 80,
        rows: 24,
      });
      store.started(terminalId, session.id, {
        cols: 80,
        cwd: "/tmp",
        rows: 24,
        title: terminalId,
      });
    }
    const list = sessions.listTerminals({ query: { threadId: thread.id } });
    const [browser, closed] = [socket(), socket()];
    const open = (window: typeof browser) => {
      onTerminalSocketOpen(deps, {
        outputAcks: false,
        sinceSeq: 0,
        socket: window,
        terminalId: "term_open",
      });
      onTerminalSocketMessage(deps, {
        raw: JSON.stringify({ type: "input", dataBase64: "bHM=" }),
        socket: window,
        terminalId: "term_open",
      });
    };
    open(browser);
    open(closed);
    onTerminalSocketClose(deps, { socket: closed, terminalId: "term_open" });
    exit("term_gone");
    expect(daemonMessages("terminal.attach")).toEqual([]);

    const plugin = startTestTerminalPlugin(sessions, store);
    expect((await list).map(({ id }) => id)).toEqual(["term_open"]);
    expect(store.find("term_gone")).toMatchObject({ exitCode: 3 });
    expect(daemonMessages("terminal.attach")).toHaveLength(1);
    expect(daemonMessages("terminal.input")).toHaveLength(1);
    expect(browser.close).not.toHaveBeenCalled();
    plugin.stop();
  });

  it("answers at once when the plugins started without it", async () => {
    const sessions = new TerminalSessions({
      db: harness.db,
      hub: harness.hub,
      logger: harness.deps.logger,
      shells: harness.deps.terminalShells,
    });
    const list = sessions.listTerminals({ query: { threadId: thread.id } });
    sessions.pluginsStarted();
    await expect(list).rejects.toMatchObject({ status: 501 });
  });
});
