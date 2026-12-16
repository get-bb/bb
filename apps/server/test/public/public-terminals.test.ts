import { installServiceReader } from "../helpers/service-reader.js";
import { Terminals, type TerminalSession } from "@get-bb/plugin/terminals";
import { replaceMachineEnvironment } from "../../src/services/machines/environment-settings.js";
import * as gitCredentials from "../../src/services/machines/git-credentials.js";
import {
  createTerminalSession,
  environments,
  getAppSettings,
  getTerminalSession,
  linkThreadEnvironment,
  listTerminalSessions,
  setAppSettings,
  updateTerminalSession,
  updateTerminalSessions,
} from "@bb/db";
import { threadEnvironmentHolder } from "@bb/domain";
import type { EnvironmentStatus, TerminalSessionCloseReason } from "@bb/domain";
import { eq } from "drizzle-orm";
import {
  hostDaemonOnlineRpcResponseMessageSchema,
  hostDaemonServerWsMessageSchema,
  type HostDaemonServerWsMessage,
} from "@bb/host-daemon-contract";
import {
  apiErrorSchema,
  terminalListResponseSchema,
  terminalServerMessageSchema,
  terminalOutputResponseSchema,
  type TerminalServerMessage,
  terminalSessionSchema,
} from "@bb/server-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readJson } from "../helpers/json.js";
import {
  expireArchiveUndoGrace,
  seedEnvironment,
  seedHost,
  seedHostSession,
  seedPrimaryHost,
  seedProjectWithSource,
  seedSession,
  seedThread,
} from "../helpers/seed.js";
import { runThreadLifecycleSweep } from "../../src/services/system/periodic-sweeps.js";
import {
  createTestAppHarness,
  startTestServer,
  type TestAppHarness,
} from "../helpers/test-app.js";
import {
  handleDaemonSocketClosed,
  handleHostSessionOpened,
} from "../../src/internal/session-owner-side-effects.js";
import { onDaemonSocketOpen } from "../../src/ws/daemon-protocol.js";
import { runThreadPurges } from "../helpers/thread-purges.js";

interface FakeDaemonSocket {
  close(code?: number, reason?: string): void;
  send(data: string): void;
  sentMessages: string[];
}

interface FakeBrowserSocket {
  close(code?: number, reason?: string): void;
  send(data: string): void;
  sentMessages: string[];
}

interface TerminalRouteFixture {
  environment: ReturnType<typeof seedEnvironment>;
  harness: TestAppHarness;
  host: ReturnType<typeof seedHost>;
  session: ReturnType<typeof seedHostSession>["session"];
  socket: FakeDaemonSocket;
  thread: ReturnType<typeof seedThread>;
}

type TestDb = TestAppHarness["db"];

function getTerminalSessionForThread(
  db: TestDb,
  args: { terminalId: string; threadId: string },
) {
  return getTerminalSession(db, {
    kind: "terminal",
    terminalId: args.terminalId,
  });
}

function getThreadlessTerminalSessionForEnvironment(
  db: TestDb,
  args: { environmentId: string; terminalId: string },
) {
  return getTerminalSession(db, {
    kind: "terminal",
    terminalId: args.terminalId,
  });
}

function listTerminalSessionsByThread(db: TestDb, threadId: string) {
  return listTerminalSessions(db, {
    scope: { kind: "thread", threadId },
    visible: false,
  });
}

function markTerminalSessionExited(
  db: TestDb,
  args: {
    closeReason: TerminalSessionCloseReason;
    exitCode: number | null;
    terminalId: string;
  },
) {
  return updateTerminalSession(db, {
    scope: { kind: "terminal", terminalId: args.terminalId },
    update: {
      closeReason: args.closeReason,
      exitCode: args.exitCode,
      kind: "exit",
    },
  });
}

function seedExitedTerminalSession(
  fixture: TerminalRouteFixture,
  args: { daemonSessionId: string },
) {
  const session = createTerminalSession(fixture.harness.db, {
    cols: 120,
    daemonSessionId: args.daemonSessionId,
    environmentId: fixture.environment.id,
    hostId: fixture.host.id,
    initialCwd: fixture.environment.path ?? "/tmp/terminal-workspace",
    rows: 32,
    status: "running",
    threadId: fixture.thread.id,
    title: "Terminal 1",
  });
  markTerminalSessionExited(fixture.harness.db, {
    closeReason: "process-exit",
    exitCode: 1,
    terminalId: session.id,
  });
  return session;
}

function markTerminalSessionUserInput(
  db: TestDb,
  args: { now: number; terminalId: string; threadId: string },
) {
  return updateTerminalSession(db, {
    now: args.now,
    scope: { kind: "terminal", terminalId: args.terminalId },
    update: { kind: "user-input" },
  });
}

function markTerminalSessionsExited(
  db: TestDb,
  scope: Parameters<typeof updateTerminalSessions>[1]["scope"],
  closeReason: TerminalSessionCloseReason,
) {
  return updateTerminalSessions(db, {
    scope: { ...scope, statuses: ["starting", "running", "disconnected"] },
    update: { closeReason, kind: "exit" },
  });
}

function markThreadTerminalSessionsExited(
  db: TestDb,
  args: { closeReason: TerminalSessionCloseReason; threadId: string },
) {
  return markTerminalSessionsExited(
    db,
    { kind: "thread", threadId: args.threadId },
    args.closeReason,
  );
}

function markDaemonTerminalSessionsDisconnected(
  db: TestDb,
  args: { daemonSessionId: string },
) {
  return updateTerminalSessions(db, {
    scope: {
      daemonSessionId: args.daemonSessionId,
      kind: "daemon",
      statuses: ["starting", "running"],
    },
    update: { kind: "disconnect", retainDaemonSession: false },
  });
}

type TerminalOpenMessage = Extract<
  HostDaemonServerWsMessage,
  { type: "terminal.open" }
>;

interface PendingTerminalOpen {
  openMessage: TerminalOpenMessage;
  responsePromise: Promise<Response>;
}

interface CreateTerminalRouteFixtureArgs {
  environmentStatus?: EnvironmentStatus;
  terminalCloseTimeoutMs?: number;
  terminalOpenTimeoutMs?: number;
}

function createFakeDaemonSocket(): FakeDaemonSocket {
  const sentMessages: string[] = [];
  const closeSocket: FakeDaemonSocket["close"] = () => {};
  const sendSocketMessage: FakeDaemonSocket["send"] = (data) => {
    sentMessages.push(data);
  };
  return {
    close: vi.fn(closeSocket),
    send: vi.fn(sendSocketMessage),
    sentMessages,
  };
}

function createFakeBrowserSocket(): FakeBrowserSocket {
  const sentMessages: string[] = [];
  const closeSocket: FakeBrowserSocket["close"] = () => {};
  const sendSocketMessage: FakeBrowserSocket["send"] = (data) => {
    sentMessages.push(data);
  };
  return {
    close: vi.fn(closeSocket),
    send: vi.fn(sendSocketMessage),
    sentMessages,
  };
}

function readBrowserMessages(
  socket: FakeBrowserSocket,
): TerminalServerMessage[] {
  return socket.sentMessages.map((message) =>
    terminalServerMessageSchema.parse(JSON.parse(message)),
  );
}

function readDaemonOperationMessages(
  socket: FakeDaemonSocket,
): HostDaemonServerWsMessage[] {
  return socket.sentMessages
    .map((message) =>
      hostDaemonServerWsMessageSchema.parse(JSON.parse(message)),
    )
    .filter(
      (message) =>
        message.type !== "machine-environment.replace" &&
        message.type !== "provider-session-policy.replace",
    );
}

async function waitForDaemonMessage(
  socket: FakeDaemonSocket,
  messageIndex = 0,
): Promise<HostDaemonServerWsMessage> {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    const message = readDaemonOperationMessages(socket)[messageIndex];
    if (message !== undefined) {
      return message;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("Timed out waiting for daemon message");
}

async function createTerminalRouteFixture(
  args: CreateTerminalRouteFixtureArgs = {},
  running?: TestAppHarness,
): Promise<TerminalRouteFixture> {
  const harness =
    running ??
    (await createTestAppHarness({
      ...(args.terminalCloseTimeoutMs === undefined
        ? {}
        : { terminalCloseTimeoutMs: args.terminalCloseTimeoutMs }),
      ...(args.terminalOpenTimeoutMs === undefined
        ? {}
        : { terminalOpenTimeoutMs: args.terminalOpenTimeoutMs }),
    }));
  const seeded = seedHostSession(harness.deps, { id: "terminal-host" });
  const { project } = seedProjectWithSource(harness.deps, {
    hostId: seeded.host.id,
    path: "/tmp/terminal-project",
  });
  const environment = seedEnvironment(harness.deps, {
    hostId: seeded.host.id,
    path: "/tmp/terminal-workspace",
    projectId: project.id,
    status: args.environmentStatus ?? "ready",
  });
  const thread = seedThread(harness.deps, {
    environmentId: environment.id,
    projectId: project.id,
    status: "idle",
  });
  const socket = createFakeDaemonSocket();
  harness.hub.registerDaemon(seeded.session.id, seeded.host.id, socket);
  return {
    environment,
    harness,
    host: seeded.host,
    session: seeded.session,
    socket,
    thread,
  };
}

async function startPendingTerminalOpen(
  fixture: TerminalRouteFixture,
): Promise<PendingTerminalOpen> {
  const responsePromise = Promise.resolve(
    fixture.harness.app.request("/api/v1/terminals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        cols: 100,
        rows: 30,
        target: { kind: "thread", threadId: fixture.thread.id },
      }),
    }),
  );
  const openMessage = await waitForDaemonMessage(fixture.socket);
  if (openMessage.type !== "terminal.open") {
    throw new Error(`Expected terminal.open, received ${openMessage.type}`);
  }
  return {
    openMessage,
    responsePromise,
  };
}

async function startPendingEnvironmentTerminalOpen(
  fixture: TerminalRouteFixture,
): Promise<PendingTerminalOpen> {
  const responsePromise = Promise.resolve(
    fixture.harness.app.request("/api/v1/terminals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        cols: 100,
        rows: 30,
        target: {
          kind: "environment",
          environmentId: fixture.environment.id,
        },
      }),
    }),
  );
  const openMessage = await waitForDaemonMessage(fixture.socket);
  if (openMessage.type !== "terminal.open") {
    throw new Error(`Expected terminal.open, received ${openMessage.type}`);
  }
  return {
    openMessage,
    responsePromise,
  };
}

async function startPendingStandaloneTerminalOpen(
  fixture: TerminalRouteFixture,
): Promise<PendingTerminalOpen> {
  const responsePromise = Promise.resolve(
    fixture.harness.app.request("/api/v1/terminals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        cols: 100,
        rows: 30,
        target: {
          kind: "host_path",
          hostId: fixture.host.id,
          cwd: "/tmp/standalone-terminal",
        },
      }),
    }),
  );
  const openMessage = await waitForDaemonMessage(fixture.socket);
  if (openMessage.type !== "terminal.open") {
    throw new Error(`Expected terminal.open, received ${openMessage.type}`);
  }
  return {
    openMessage,
    responsePromise,
  };
}

function acknowledgeTerminalOpen(
  fixture: TerminalRouteFixture,
  openMessage: TerminalOpenMessage,
  initialCwd = "/tmp/terminal-workspace",
): void {
  fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
    hostId: fixture.host.id,
    sessionId: fixture.session.id,
    message: {
      type: "terminal.opened",
      requestId: openMessage.requestId,
      terminalId: openMessage.terminalId,
      shell: "/bin/zsh",
      title: "zsh",
      initialCwd,
      cols: 100,
      rows: 30,
    },
  });
}

describe("public terminal routes", () => {
  let harnesses: TestAppHarness[] = [];

  beforeEach(() => {
    harnesses = [];
  });

  afterEach(async () => {
    for (const harness of harnesses) {
      await harness.cleanup();
    }
  });

  it("uses global variables everywhere while forwarding automatic credentials only to secondary hosts", async () => {
    const resolve = vi
      .spyOn(gitCredentials, "resolveGitCredentials")
      .mockResolvedValue([
        {
          name: "GH_TOKEN",
          value: "terminal-secret",
          source: { core: "machine-git" },
          reason: "Server gh login",
          recordValue: false,
        },
      ]);
    try {
      for (const primary of [true, false]) {
        const fixture = await createTerminalRouteFixture();
        harnesses.push(fixture.harness);
        setAppSettings(fixture.harness.db, {
          ...getAppSettings(fixture.harness.db),
          machineGitCredentialsEnabled: true,
        });
        if (primary) seedPrimaryHost(fixture.harness.deps, fixture.host.id);
        else {
          const primaryHost = seedHost(fixture.harness.deps, {
            id: `primary-${fixture.host.id}`,
          });
          seedPrimaryHost(fixture.harness.deps, primaryHost.id);
        }
        await replaceMachineEnvironment(
          fixture.harness.db,
          fixture.harness.config.dataDir,
          {
            variables: [
              { name: "CUSTOM_TERMINAL", value: "terminal-value", note: null },
            ],
          },
        );
        const pending = await startPendingTerminalOpen(fixture);
        expect(pending.openMessage.contributedEnv).toEqual([
          ...(!primary ? await resolve() : []),
          expect.objectContaining({
            name: "CUSTOM_TERMINAL",
            value: "terminal-value",
          }),
        ]);
        acknowledgeTerminalOpen(fixture, pending.openMessage);
        expect((await pending.responsePromise).status).toBe(201);
        expect(
          JSON.stringify(
            listTerminalSessions(fixture.harness.db, {
              scope: { threadId: fixture.thread.id, kind: "thread" },
              visible: true,
            }),
          ),
        ).not.toContain("terminal-secret");
      }
    } finally {
      resolve.mockRestore();
    }
  });

  it("binds direct terminal operations to a live server reader and the selected daemon", async () => {
    const server = await startTestServer();
    const pluginId = "terminal-reader";
    try {
      const fixture = await createTerminalRouteFixture({}, server);
      const { socket, thread, host, environment } = fixture;
      const service = server.pluginService;
      service.bindSdk({ baseUrl: server.baseUrl });
      const { client, refused } = await installServiceReader(
        server,
        pluginId,
        Terminals,
        (t) => t.get("draft"),
      );
      expect(refused).toContain("active plugin");
      const old = service.getApi(pluginId)?.sdk.terminals;
      if (!old) throw Error("Missing installed terminal caller");
      const size = { cols: 100, rows: 30 };
      const messages = () => readDaemonOperationMessages(socket);
      const opens = () => messages().filter((m) => m.type === "terminal.open");
      const closeCount = () =>
        messages().filter((m) => m.type === "terminal.close").length;
      const acknowledge = async (
        pending: Promise<TerminalSession>,
        cwd?: string,
      ) => {
        const before = opens().length;
        const message = await vi.waitFor(
          () => {
            const open = opens()[before];
            if (!open) throw Error("No open request");
            return open;
          },
          { timeout: 5000 },
        );
        acknowledgeTerminalOpen(fixture, message, cwd);
        const current = await pending;
        expect(current.id).toBe(message.terminalId);
        return current;
      };
      for (const run of [
        () => client.createForEnvironment(environment.id, { ...size, cols: 0 }),
        () =>
          Reflect.apply(client.createForThread, null, [
            thread.id,
            { ...size, hostId: host.id },
          ]),
        () => Reflect.apply(client.createOnHost, null, [host.id, size]),
        () =>
          Reflect.apply(client.listOnHost, null, [
            host.id,
            { threadId: thread.id },
          ]),
        () => client.listForThread(thread.id, AbortSignal.abort()),
        () => client.get("missing", AbortSignal.abort()),
      ])
        await expect(run()).rejects.toThrow();
      expect(opens()).toEqual([]);
      const created = await acknowledge(
        client.createForThread(thread.id, {
          ...size,
          environmentId: environment.id,
        }),
      );
      const id = created.id;
      expect(created).toMatchObject({
        threadId: thread.id,
        environmentId: environment.id,
        hostId: host.id,
      });
      expect(await client.listForThread(thread.id)).toEqual(
        await old.list({ scope: { kind: "thread", threadId: thread.id } }),
      );
      expect(await client.get(id)).toEqual(await old.get({ terminalId: id }));
      await expect(client.rename(id, " ")).rejects.toThrow();
      expect((await client.rename(id, "Build logs")).title).toBe("Build logs");
      await expect(
        client.resize(id, { cols: 10000, rows: 1 }),
      ).rejects.toThrow();
      expect(await client.resize(id, { cols: 102, rows: 40 })).toMatchObject({
        cols: 102,
        rows: 40,
      });
      const dataBase64 = Buffer.from("sample").toString("base64");
      await expect(
        client.input(id, { dataBase64: "invalid!" }),
      ).rejects.toThrow();
      await expect(
        Reflect.apply(client.input, null, [
          id,
          { terminalId: "other", dataBase64 },
        ]),
      ).rejects.toThrow();
      await client.input(id, { dataBase64 });
      expect(messages().filter((m) => m.type === "terminal.input")).toEqual([
        expect.objectContaining({ terminalId: id, dataBase64 }),
      ]);
      expect(
        messages().filter((m) => m.type === "terminal.resize"),
      ).toHaveLength(1);
      await expect(
        Reflect.apply(client.output, null, [id, { tailBytes: "100" }]),
      ).rejects.toThrow();
      await expect(client.output(id, { limitChunks: 0 })).rejects.toThrow();
      await expect(
        Reflect.apply(client.get, null, [id, undefined, {}]),
      ).rejects.toThrow();
      await expect(
        Reflect.apply(client.close, null, [
          id,
          { mode: "force", reason: "user" },
        ]),
      ).rejects.toThrow();
      expect(messages().filter((m) => m.type === "terminal.attach")).toEqual(
        [],
      );
      const pending = client.output(id, {
        sinceSeq: 2,
        limitChunks: 1,
        tailBytes: 128,
      });
      const attach = await vi.waitFor(
        () => {
          const message = messages().find((m) => m.type === "terminal.attach");
          if (!message) throw Error("Expected attach");
          return message;
        },
        { timeout: 5000 },
      );
      const daemon = { hostId: host.id, sessionId: fixture.session.id };
      server.deps.terminalSessions.handleDaemonTerminalMessage({
        ...daemon,
        message: {
          type: "terminal.replay",
          requestId: attach.requestId,
          terminalId: id,
          chunks: [{ seq: 2, dataBase64 }],
          replayStartSeq: 2,
          nextSeq: 3,
        },
      });
      expect(await pending).toMatchObject({
        chunks: [{ seq: 2, dataBase64 }],
        nextSeq: 3,
      });
      const exit = async (terminalId: string) => {
        await vi.waitFor(
          () =>
            expect(messages()).toContainEqual(
              expect.objectContaining({ type: "terminal.close", terminalId }),
            ),
          { timeout: 5000 },
        );
        server.deps.terminalSessions.handleDaemonTerminalMessage({
          ...daemon,
          message: {
            type: "terminal.exited",
            terminalId,
            exitCode: 0,
            closeReason: "user",
          },
        });
      };
      expect(await client.close(id, { mode: "if-clean" })).toMatchObject({
        id,
        status: "running",
        lastUserInputAt: expect.any(Number),
      });
      expect(closeCount()).toBe(0);
      const restarting = client.restart(id);
      const replacement = await vi.waitFor(
        () => {
          const message = opens()[1];
          if (!message) throw Error("Missing replacement");
          return message;
        },
        { timeout: 5000 },
      );
      expect(closeCount()).toBe(0);
      acknowledgeTerminalOpen(fixture, replacement);
      await exit(id);
      expect((await restarting).id).toBe(replacement.terminalId);
      const closing = client.close(replacement.terminalId, { mode: "force" });
      await exit(replacement.terminalId);
      expect(await closing).toMatchObject({
        status: "exited",
        closeReason: "user",
      });
      const scoped = await acknowledge(
        client.createForEnvironment(environment.id, size),
      );
      expect(scoped).toMatchObject({
        threadId: null,
        environmentId: environment.id,
      });
      expect(await client.listForEnvironment(environment.id)).toEqual(
        await old.list({
          scope: { kind: "environment", environmentId: environment.id },
        }),
      );
      const cwd = "/tmp/workspace";
      const direct = await acknowledge(
        client.createOnHost(host.id, { ...size, cwd }),
        cwd,
      );
      expect(direct).toMatchObject({
        hostId: host.id,
        threadId: null,
        environmentId: null,
        initialCwd: cwd,
      });
      expect(await client.listOnHost(host.id, { cwd })).toEqual(
        await old.list({ scope: { kind: "host_path", hostId: host.id, cwd } }),
      );
      expect(await client.listOnHost(host.id)).toMatchObject({
        sessions: expect.arrayContaining([
          expect.objectContaining({ id: direct.id }),
        ]),
      });
      await service.setEnabled(pluginId, false);
      expect(() => client.restart(direct.id)).toThrow();
      expect(opens()).toHaveLength(4);
      expect(closeCount()).toBe(2);
    } finally {
      vi.unstubAllGlobals();
      await server.close();
    }
  });

  it("lists terminal sessions for a thread", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const stored = createTerminalSession(fixture.harness.db, {
      cols: 120,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: fixture.environment.path ?? "/tmp/terminal-workspace",
      rows: 32,
      status: "running",
      threadId: fixture.thread.id,
      title: "Terminal 1",
    });
    const exited = createTerminalSession(fixture.harness.db, {
      cols: 120,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: fixture.environment.path ?? "/tmp/terminal-workspace",
      rows: 32,
      status: "running",
      threadId: fixture.thread.id,
      title: "Terminal 2",
    });
    markTerminalSessionExited(fixture.harness.db, {
      terminalId: exited.id,
      exitCode: 0,
      closeReason: "user",
    });

    const response = await fixture.harness.app.request(
      `/api/v1/terminals?threadId=${encodeURIComponent(fixture.thread.id)}`,
    );

    expect(response.status).toBe(200);
    const body = terminalListResponseSchema.parse(await readJson(response));
    expect(body.sessions).toEqual([
      expect.objectContaining({
        id: stored.id,
        status: "running",
        title: "Terminal 1",
      }),
    ]);
  });

  it("gets and renames a terminal by ID without a redundant scope", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const stored = createTerminalSession(fixture.harness.db, {
      cols: 100,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: fixture.environment.path ?? "/tmp/terminal-workspace",
      rows: 30,
      status: "running",
      threadId: fixture.thread.id,
      title: "Terminal 1",
    });

    const getResponse = await fixture.harness.app.request(
      `/api/v1/terminals/${stored.id}`,
    );
    expect(getResponse.status).toBe(200);
    expect(
      terminalSessionSchema.parse(await readJson(getResponse)),
    ).toMatchObject({
      id: stored.id,
      threadId: fixture.thread.id,
      title: "Terminal 1",
    });

    const renameResponse = await fixture.harness.app.request(
      `/api/v1/terminals/${stored.id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Dev server" }),
      },
    );
    expect(renameResponse.status).toBe(200);
    expect(
      terminalSessionSchema.parse(await readJson(renameResponse)),
    ).toMatchObject({
      id: stored.id,
      title: "Dev server",
    });
  });

  it.each([
    ["no scope", "/api/v1/terminals"],
    ["dual scope", "/api/v1/terminals?threadId=thr_one&environmentId=env_two"],
    ["cwd outside host scope", "/api/v1/terminals?threadId=thr_one&cwd=%2Ftmp"],
  ])("rejects terminal list requests with %s", async (_label, path) => {
    const harness = await createTestAppHarness();
    harnesses.push(harness);

    const response = await harness.app.request(path);

    expect(response.status).toBe(400);
    expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
      code: "invalid_request",
    });
  });

  it("rejects an unknown explicit terminal host instead of falling back", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);

    const response = await fixture.harness.app.request(
      "/api/v1/terminals?hostId=host_wrong",
    );

    expect(response.status).toBe(404);
    expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
      code: "host_not_found",
    });
  });

  it("creates and lists threadless terminal sessions for an environment", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);

    const pending = await startPendingEnvironmentTerminalOpen(fixture);

    expect(pending.openMessage).not.toHaveProperty("threadId");
    expect(pending.openMessage.target).toMatchObject({
      kind: "workspace",
      environmentId: fixture.environment.id,
      workspaceContext: {
        workspacePath: "/tmp/terminal-workspace",
      },
    });
    acknowledgeTerminalOpen(fixture, pending.openMessage);
    const response = await pending.responsePromise;

    expect(response.status).toBe(201);
    const created = terminalSessionSchema.parse(await readJson(response));
    expect(created).toMatchObject({
      environmentId: fixture.environment.id,
      threadId: null,
      status: "running",
      title: "zsh",
    });

    const environmentListResponse = await fixture.harness.app.request(
      `/api/v1/terminals?environmentId=${encodeURIComponent(
        fixture.environment.id,
      )}`,
    );
    expect(environmentListResponse.status).toBe(200);
    const environmentList = terminalListResponseSchema.parse(
      await readJson(environmentListResponse),
    );
    expect(environmentList.sessions).toEqual([
      expect.objectContaining({
        id: created.id,
        threadId: null,
      }),
    ]);

    const threadListResponse = await fixture.harness.app.request(
      `/api/v1/terminals?threadId=${encodeURIComponent(fixture.thread.id)}`,
    );
    const threadList = terminalListResponseSchema.parse(
      await readJson(threadListResponse),
    );
    expect(threadList.sessions).toEqual([]);
  });

  it("creates and lists terminal sessions for a host path without an environment", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);

    const pending = await startPendingStandaloneTerminalOpen(fixture);

    expect(pending.openMessage).not.toHaveProperty("threadId");
    expect(pending.openMessage.target).toEqual({
      kind: "host_path",
      cwd: "/tmp/standalone-terminal",
    });
    acknowledgeTerminalOpen(
      fixture,
      pending.openMessage,
      "/tmp/standalone-terminal",
    );
    const response = await pending.responsePromise;

    expect(response.status).toBe(201);
    const created = terminalSessionSchema.parse(await readJson(response));
    expect(created).toMatchObject({
      environmentId: null,
      hostId: fixture.host.id,
      initialCwd: "/tmp/standalone-terminal",
      threadId: null,
      status: "running",
    });

    const listResponse = await fixture.harness.app.request(
      `/api/v1/terminals?hostId=${encodeURIComponent(
        fixture.host.id,
      )}&cwd=${encodeURIComponent("/tmp/standalone-terminal")}`,
    );
    expect(listResponse.status).toBe(200);
    const list = terminalListResponseSchema.parse(await readJson(listResponse));
    expect(list.sessions).toEqual([
      expect.objectContaining({
        id: created.id,
        environmentId: null,
        threadId: null,
      }),
    ]);
  });

  it("creates a host terminal without an environment or cwd", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);

    const responsePromise = Promise.resolve(
      fixture.harness.app.request("/api/v1/terminals", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          cols: 100,
          rows: 30,
          target: {
            kind: "host_path",
            hostId: fixture.host.id,
            cwd: null,
          },
        }),
      }),
    );
    const openMessage = await waitForDaemonMessage(fixture.socket);
    if (openMessage.type !== "terminal.open") {
      throw new Error(`Expected terminal.open, received ${openMessage.type}`);
    }
    expect(openMessage).not.toHaveProperty("threadId");
    expect(openMessage.target).toEqual({
      kind: "host_path",
      cwd: null,
    });
    acknowledgeTerminalOpen(fixture, openMessage, "/home/bb");

    const response = await responsePromise;
    expect(response.status).toBe(201);
    expect(terminalSessionSchema.parse(await readJson(response))).toMatchObject(
      {
        environmentId: null,
        hostId: fixture.host.id,
        initialCwd: "/home/bb",
        threadId: null,
        status: "running",
      },
    );
  });

  it("keeps a non-empty cwd for a host home terminal disconnected before open", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);

    const responsePromise = Promise.resolve(
      fixture.harness.app.request("/api/v1/terminals", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          cols: 100,
          rows: 30,
          target: {
            kind: "host_path",
            hostId: fixture.host.id,
            cwd: null,
          },
        }),
      }),
    );
    const openMessage = await waitForDaemonMessage(fixture.socket);
    if (openMessage.type !== "terminal.open") {
      throw new Error(`Expected terminal.open, received ${openMessage.type}`);
    }

    fixture.harness.deps.terminalSessions.handleDaemonSessionClosed({
      sessionId: fixture.session.id,
    });

    const response = await responsePromise;
    expect(response.status).toBe(502);
    expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
      code: "host_disconnected",
    });

    const listResponse = await fixture.harness.app.request(
      `/api/v1/terminals?hostId=${encodeURIComponent(fixture.host.id)}`,
    );
    expect(listResponse.status).toBe(200);
    const list = terminalListResponseSchema.parse(await readJson(listResponse));
    expect(list.sessions).toEqual([
      expect.objectContaining({
        id: openMessage.terminalId,
        environmentId: null,
        initialCwd: "~",
        status: "disconnected",
        threadId: null,
      }),
    ]);
  });

  it("attaches browser sockets to threadless terminal sessions", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const stored = createTerminalSession(fixture.harness.db, {
      cols: 120,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: fixture.environment.path ?? "/tmp/terminal-workspace",
      rows: 32,
      status: "running",
      threadId: null,
      title: "Terminal 1",
    });
    const browserSocket = createFakeBrowserSocket();

    fixture.harness.deps.terminalSessions.attachBrowserTerminal({
      outputAcks: false,
      socket: browserSocket,
      sinceSeq: 0,
      terminalId: stored.id,
    });
    expect(await waitForDaemonMessage(fixture.socket, 0)).toEqual({
      type: "terminal.stream",
      terminalId: stored.id,
      enabled: true,
    });
    const attachMessage = await waitForDaemonMessage(fixture.socket, 1);
    expect(attachMessage).toMatchObject({
      type: "terminal.attach",
      terminalId: stored.id,
      sinceSeq: 0,
      tailBytes: 512 * 1024,
    });
    if (attachMessage.type !== "terminal.attach") {
      throw new Error(
        `Expected terminal.attach, received ${attachMessage.type}`,
      );
    }

    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.replay",
        requestId: attachMessage.requestId,
        terminalId: stored.id,
        chunks: [],
        replayStartSeq: 0,
        nextSeq: 0,
      },
    });
    expect(readBrowserMessages(browserSocket)).toContainEqual(
      expect.objectContaining({
        type: "attached",
        session: expect.objectContaining({
          id: stored.id,
          threadId: null,
        }),
      }),
    );

    fixture.harness.deps.terminalSessions.handleBrowserTerminalMessage({
      socket: browserSocket,
      terminalId: stored.id,
      message: {
        type: "input",
        dataBase64: Buffer.from("pwd\n").toString("base64"),
      },
    });
    const inputMessage = await waitForDaemonMessage(fixture.socket, 2);
    expect(inputMessage).toMatchObject({
      type: "terminal.input",
      terminalId: stored.id,
    });
    expect(
      getThreadlessTerminalSessionForEnvironment(fixture.harness.db, {
        environmentId: fixture.environment.id,
        terminalId: stored.id,
      }),
    ).toMatchObject({
      lastUserInputAt: expect.any(Number),
    });
  });

  it("rejects terminal creation when the thread has no environment", async () => {
    const harness = await createTestAppHarness();
    harnesses.push(harness);
    const host = seedHost(harness.deps, { id: "terminal-no-env-host" });
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
      path: "/tmp/terminal-no-env-project",
    });
    const thread = seedThread(harness.deps, {
      environmentId: null,
      projectId: project.id,
      status: "idle",
    });

    const response = await harness.app.request("/api/v1/terminals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        cols: 80,
        rows: 24,
        target: { kind: "thread", threadId: thread.id },
      }),
    });

    expect(response.status).toBe(409);
    expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
      code: "thread_environment_unavailable",
      details: {
        reason: "never_attached",
        environmentStatus: null,
      },
    });
  });

  it("opens a server thread's terminal in its one worktree unasked, and with several only in the one named", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const { harness } = fixture;
    const serverThread = seedThread(harness.deps, {
      environmentId: null,
      projectId: fixture.environment.projectId,
      status: "idle",
    });
    const make = (path: string, createdAt: number) => {
      const environment = seedEnvironment(harness.deps, {
        hostId: fixture.host.id,
        path,
        projectId: fixture.environment.projectId,
        status: "ready",
      });
      harness.db
        .update(environments)
        .set({ heldBy: threadEnvironmentHolder(serverThread.id), createdAt })
        .where(eq(environments.id, environment.id))
        .run();
      linkThreadEnvironment(harness.db, {
        threadId: serverThread.id,
        environmentId: environment.id,
        origin: "made",
      });
      return environment;
    };
    const older = make("/tmp/terminal-work-older", 1_000);

    const open = async (
      target: Record<string, string>,
      messageIndex: number,
    ) => {
      const responsePromise = harness.app.request("/api/v1/terminals", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cols: 100, rows: 30, target }),
      });
      const openMessage = await waitForDaemonMessage(
        fixture.socket,
        messageIndex,
      );
      if (openMessage.type !== "terminal.open") {
        throw new Error(`Expected terminal.open, received ${openMessage.type}`);
      }
      acknowledgeTerminalOpen(fixture, openMessage);
      const response = await responsePromise;
      expect(response.status).toBe(201);
      return {
        openMessage,
        session: terminalSessionSchema.parse(await readJson(response)),
      };
    };

    const onlyOne = await open(
      { kind: "thread", threadId: serverThread.id },
      0,
    );
    expect(onlyOne.openMessage).toMatchObject({
      threadId: serverThread.id,
      target: { kind: "workspace", environmentId: older.id },
    });
    expect(onlyOne.session).toMatchObject({
      threadId: serverThread.id,
      environmentId: older.id,
    });

    const newer = make("/tmp/terminal-work-newer", 2_000);
    const unnamed = await harness.app.request("/api/v1/terminals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        cols: 100,
        rows: 30,
        target: { kind: "thread", threadId: serverThread.id },
      }),
    });
    expect(unnamed.status).toBe(400);
    const unnamedError = apiErrorSchema.parse(await readJson(unnamed));
    expect(unnamedError.code).toBe("invalid_request");
    expect(unnamedError.message).toContain(newer.id);
    expect(unnamedError.message).toContain(older.id);

    const chosen = await open(
      { kind: "thread", threadId: serverThread.id, environmentId: newer.id },
      1,
    );
    expect(chosen.openMessage).toMatchObject({
      threadId: serverThread.id,
      target: { kind: "workspace", environmentId: newer.id },
    });

    const listResponse = await harness.app.request(
      `/api/v1/terminals?threadId=${serverThread.id}`,
    );
    expect(
      terminalListResponseSchema
        .parse(await readJson(listResponse))
        .sessions.map((session) => session.environmentId)
        .sort(),
    ).toEqual([newer.id, older.id].sort());

    const refused = await harness.app.request("/api/v1/terminals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        cols: 100,
        rows: 30,
        target: {
          kind: "thread",
          threadId: serverThread.id,
          environmentId: fixture.environment.id,
        },
      }),
    });
    expect(refused.status).toBe(400);
    expect(apiErrorSchema.parse(await readJson(refused))).toMatchObject({
      code: "invalid_request",
    });
  });

  it("opens a terminal after the daemon acknowledges the PTY", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);

    const responsePromise = fixture.harness.app.request("/api/v1/terminals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        cols: 100,
        rows: 30,
        target: { kind: "thread", threadId: fixture.thread.id },
      }),
    });
    const openMessage = await waitForDaemonMessage(fixture.socket);
    if (openMessage.type !== "terminal.open") {
      throw new Error(`Expected terminal.open, received ${openMessage.type}`);
    }
    expect(openMessage).toMatchObject({
      cols: 100,
      rows: 30,
      threadId: fixture.thread.id,
      target: {
        kind: "workspace",
        environmentId: fixture.environment.id,
        workspaceContext: {
          workspacePath: "/tmp/terminal-workspace",
        },
      },
    });

    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.opened",
        requestId: openMessage.requestId,
        terminalId: openMessage.terminalId,
        shell: "/bin/zsh",
        title: "zsh",
        initialCwd: "/tmp/terminal-workspace",
        cols: 100,
        rows: 30,
      },
    });

    const response = await responsePromise;
    expect(response.status).toBe(201);
    const body = terminalSessionSchema.parse(await readJson(response));
    expect(body).toMatchObject({
      initialCwd: "/tmp/terminal-workspace",
      status: "running",
      title: "zsh",
    });
  });

  it("opens a terminal under the ID the client chose", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const terminalId = "term_23456789ab";

    const responsePromise = fixture.harness.app.request("/api/v1/terminals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        cols: 100,
        id: terminalId,
        rows: 30,
        target: { kind: "thread", threadId: fixture.thread.id },
      }),
    });
    const openMessage = await waitForDaemonMessage(fixture.socket);
    if (openMessage.type !== "terminal.open") {
      throw new Error(`Expected terminal.open, received ${openMessage.type}`);
    }
    expect(openMessage.terminalId).toBe(terminalId);

    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.opened",
        requestId: openMessage.requestId,
        terminalId,
        shell: "/bin/zsh",
        title: "zsh",
        initialCwd: "/tmp/terminal-workspace",
        cols: 100,
        rows: 30,
      },
    });

    const response = await responsePromise;
    expect(response.status).toBe(201);
    expect(terminalSessionSchema.parse(await readJson(response))).toMatchObject(
      { id: terminalId, status: "running" },
    );
  });

  it("returns a terminal that exits before its open settles", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const { openMessage, responsePromise } =
      await startPendingTerminalOpen(fixture);

    acknowledgeTerminalOpen(fixture, openMessage);
    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.exited",
        terminalId: openMessage.terminalId,
        exitCode: 3,
        closeReason: "process-exit",
      },
    });

    const response = await responsePromise;
    expect(response.status).toBe(201);
    expect(terminalSessionSchema.parse(await readJson(response))).toMatchObject(
      {
        closeReason: "process-exit",
        exitCode: 3,
        id: openMessage.terminalId,
        status: "exited",
      },
    );
    expect(readDaemonOperationMessages(fixture.socket)).toEqual([openMessage]);
  });

  it("rejects a client-chosen terminal ID that already exists", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const existing = seedExitedTerminalSession(fixture, {
      daemonSessionId: fixture.session.id,
    });

    const response = await fixture.harness.app.request("/api/v1/terminals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        cols: 100,
        id: existing.id,
        rows: 30,
        target: { kind: "thread", threadId: fixture.thread.id },
      }),
    });

    expect(response.status).toBe(409);
    expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
      code: "terminal_id_conflict",
    });
    expect(
      getTerminalSession(fixture.harness.db, {
        kind: "terminal",
        terminalId: existing.id,
      }),
    ).toMatchObject({ status: "exited", title: "Terminal 1" });
  });

  it("rejects a client-chosen terminal ID outside the generated format", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);

    const response = await fixture.harness.app.request("/api/v1/terminals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        cols: 100,
        id: "thr_23456789ab",
        rows: 30,
        target: { kind: "thread", threadId: fixture.thread.id },
      }),
    });

    expect(response.status).toBe(400);
  });

  it("opens a command terminal with thread context for the daemon", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);

    const responsePromise = fixture.harness.app.request("/api/v1/terminals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        cols: 100,
        rows: 30,
        start: { mode: "command", command: "pnpm dev" },
        target: { kind: "thread", threadId: fixture.thread.id },
      }),
    });
    const openMessage = await waitForDaemonMessage(fixture.socket);
    if (openMessage.type !== "terminal.open") {
      throw new Error(`Expected terminal.open, received ${openMessage.type}`);
    }
    expect(openMessage).toMatchObject({
      threadId: fixture.thread.id,
      start: { mode: "command", command: "pnpm dev" },
      target: {
        kind: "workspace",
        environmentId: fixture.environment.id,
        workspaceContext: {
          workspacePath: "/tmp/terminal-workspace",
        },
      },
    });

    acknowledgeTerminalOpen(fixture, openMessage);
    const response = await responsePromise;
    expect(response.status).toBe(201);
  });

  it("sends input to a running terminal over the daemon session", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const session = createTerminalSession(fixture.harness.db, {
      cols: 120,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: fixture.environment.path ?? "/tmp/terminal-workspace",
      rows: 32,
      status: "running",
      threadId: fixture.thread.id,
      title: "Terminal 1",
    });

    const notify = vi.spyOn(
      fixture.harness.pluginService.events,
      "emitTerminalInput",
    );
    const response = await fixture.harness.app.request(
      `/api/v1/terminals/${session.id}/input`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          dataBase64: Buffer.from("echo hi\n", "utf8").toString("base64"),
        }),
      },
    );

    expect(response.status).toBe(200);
    expect(notify).toHaveBeenCalledOnce();
    expect(notify.mock.calls[0]?.[0]).toMatchObject({
      id: session.id,
      hostId: fixture.host.id,
    });
    expect(notify.mock.calls[0]?.[0]).not.toHaveProperty("dataBase64");
    const inputMessage = await waitForDaemonMessage(fixture.socket);
    expect(inputMessage).toMatchObject({
      type: "terminal.input",
      terminalId: session.id,
      dataBase64: Buffer.from("echo hi\n", "utf8").toString("base64"),
    });
    expect(
      getTerminalSessionForThread(fixture.harness.db, {
        threadId: fixture.thread.id,
        terminalId: session.id,
      })?.lastUserInputAt,
    ).not.toBeNull();
  });

  it("resizes a running terminal over the daemon session", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const session = createTerminalSession(fixture.harness.db, {
      cols: 120,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: fixture.environment.path ?? "/tmp/terminal-workspace",
      rows: 32,
      status: "running",
      threadId: fixture.thread.id,
      title: "Terminal 1",
    });

    const response = await fixture.harness.app.request(
      `/api/v1/terminals/${session.id}/resize`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cols: 140, rows: 40 }),
      },
    );

    expect(response.status).toBe(200);
    expect(terminalSessionSchema.parse(await readJson(response))).toEqual(
      expect.objectContaining({
        id: session.id,
        cols: 140,
        rows: 40,
      }),
    );
    const resizeMessage = await waitForDaemonMessage(fixture.socket);
    expect(resizeMessage).toMatchObject({
      type: "terminal.resize",
      terminalId: session.id,
      cols: 140,
      rows: 40,
    });
  });

  it.each([
    { limitChunks: 1, tailBytes: 6, keepBoth: false },
    { limitChunks: 2, tailBytes: 6, keepBoth: true },
    { limitChunks: 2, tailBytes: 5, keepBoth: false },
    { limitChunks: 2, tailBytes: 1, keepBoth: false },
  ])(
    "reads replay with at most $limitChunks chunks and a $tailBytes byte tail",
    async ({ limitChunks, tailBytes, keepBoth }) => {
      const fixture = await createTerminalRouteFixture();
      harnesses.push(fixture.harness);
      const session = createTerminalSession(fixture.harness.db, {
        cols: 120,
        daemonSessionId: fixture.session.id,
        environmentId: fixture.environment.id,
        hostId: fixture.host.id,
        initialCwd: fixture.environment.path ?? "/tmp/terminal-workspace",
        rows: 32,
        status: "running",
        threadId: fixture.thread.id,
        title: "Terminal 1",
      });

      const responsePromise = fixture.harness.app.request(
        `/api/v1/terminals/${session.id}/output?sinceSeq=2&limitChunks=${limitChunks}&tailBytes=${tailBytes}`,
      );
      const attachMessage = await waitForDaemonMessage(fixture.socket);
      if (attachMessage.type !== "terminal.attach") {
        throw new Error(
          `Expected terminal.attach, received ${attachMessage.type}`,
        );
      }
      expect(attachMessage).toMatchObject({
        terminalId: session.id,
        sinceSeq: 2,
        tailBytes,
      });

      fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
        hostId: fixture.host.id,
        sessionId: fixture.session.id,
        message: {
          type: "terminal.replay",
          requestId: attachMessage.requestId,
          terminalId: session.id,
          chunks: [
            {
              seq: 2,
              dataBase64: Buffer.from("old", "utf8").toString("base64"),
            },
            {
              seq: 3,
              dataBase64: Buffer.from("new", "utf8").toString("base64"),
            },
          ],
          replayStartSeq: 2,
          nextSeq: 4,
        },
      });

      const response = await responsePromise;
      expect(response.status).toBe(200);
      expect(
        terminalOutputResponseSchema.parse(await readJson(response)),
      ).toEqual({
        chunks: [
          ...(keepBoth
            ? [
                {
                  seq: 2,
                  dataBase64: Buffer.from("old", "utf8").toString("base64"),
                },
              ]
            : []),
          {
            seq: 3,
            dataBase64: Buffer.from("new", "utf8").toString("base64"),
          },
        ],
        nextSeq: 4,
        truncated: !keepBoth,
        status: "running",
        exitCode: null,
        closeReason: null,
      });
    },
  );

  it("reads retained output for an exited terminal", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const session = seedExitedTerminalSession(fixture, {
      daemonSessionId: fixture.session.id,
    });

    const responsePromise = fixture.harness.app.request(
      `/api/v1/terminals/${session.id}/output`,
    );
    const attachMessage = await waitForDaemonMessage(fixture.socket);
    if (attachMessage.type !== "terminal.attach") {
      throw new Error(
        `Expected terminal.attach, received ${attachMessage.type}`,
      );
    }
    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.replay",
        requestId: attachMessage.requestId,
        terminalId: session.id,
        chunks: [
          {
            seq: 0,
            dataBase64: Buffer.from("build failed\n", "utf8").toString(
              "base64",
            ),
          },
        ],
        replayStartSeq: 0,
        nextSeq: 1,
      },
    });

    const response = await responsePromise;
    expect(response.status).toBe(200);
    expect(
      terminalOutputResponseSchema.parse(await readJson(response)),
    ).toEqual({
      chunks: [
        {
          seq: 0,
          dataBase64: Buffer.from("build failed\n", "utf8").toString("base64"),
        },
      ],
      nextSeq: 1,
      truncated: false,
      status: "exited",
      exitCode: 1,
      closeReason: "process-exit",
    });
  });

  it("falls back to retained output when a terminal exits during the read", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const session = createTerminalSession(fixture.harness.db, {
      cols: 120,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: fixture.environment.path ?? "/tmp/terminal-workspace",
      rows: 32,
      status: "running",
      threadId: fixture.thread.id,
      title: "Terminal 1",
    });

    const responsePromise = fixture.harness.app.request(
      `/api/v1/terminals/${session.id}/output`,
    );
    await waitForDaemonMessage(fixture.socket);
    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.exited",
        terminalId: session.id,
        exitCode: 2,
        closeReason: "process-exit",
      },
    });
    const retryMessage = await waitForDaemonMessage(fixture.socket, 1);
    if (retryMessage.type !== "terminal.attach") {
      throw new Error(
        `Expected terminal.attach, received ${retryMessage.type}`,
      );
    }
    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.replay",
        requestId: retryMessage.requestId,
        terminalId: session.id,
        chunks: [
          {
            seq: 0,
            dataBase64: Buffer.from("build failed\n", "utf8").toString(
              "base64",
            ),
          },
        ],
        replayStartSeq: 0,
        nextSeq: 1,
      },
    });

    const response = await responsePromise;
    expect(response.status).toBe(200);
    expect(
      terminalOutputResponseSchema.parse(await readJson(response)),
    ).toEqual({
      chunks: [
        {
          seq: 0,
          dataBase64: Buffer.from("build failed\n", "utf8").toString("base64"),
        },
      ],
      nextSeq: 1,
      truncated: false,
      status: "exited",
      exitCode: 2,
      closeReason: "process-exit",
    });
  });

  it("explains that the host no longer has output for an exited terminal", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const session = seedExitedTerminalSession(fixture, {
      daemonSessionId: fixture.session.id,
    });

    const responsePromise = fixture.harness.app.request(
      `/api/v1/terminals/${session.id}/output`,
    );
    const attachMessage = await waitForDaemonMessage(fixture.socket);
    if (attachMessage.type !== "terminal.attach") {
      throw new Error(
        `Expected terminal.attach, received ${attachMessage.type}`,
      );
    }
    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.error",
        requestId: attachMessage.requestId,
        terminalId: session.id,
        code: "terminal_not_found",
        message: "Terminal session is not open",
      },
    });

    const response = await responsePromise;
    expect(response.status).toBe(409);
    expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
      code: "terminal_output_unavailable",
      message: expect.stringContaining("30 minutes"),
    });
  });

  it("explains that the host that ran an exited terminal is gone", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const session = seedExitedTerminalSession(fixture, {
      daemonSessionId: fixture.session.id,
    });
    handleDaemonSocketClosed(fixture.harness.deps, {
      sessionId: fixture.session.id,
    });

    const response = await fixture.harness.app.request(
      `/api/v1/terminals/${session.id}/output`,
    );

    expect(response.status).toBe(409);
    expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
      code: "terminal_output_unavailable",
      message: expect.stringContaining("no longer connected"),
    });
    expect(readDaemonOperationMessages(fixture.socket)).toEqual([]);
  });

  it("rejects output reads for terminals that are not running", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const session = createTerminalSession(fixture.harness.db, {
      cols: 120,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: fixture.environment.path ?? "/tmp/terminal-workspace",
      rows: 32,
      status: "running",
      threadId: fixture.thread.id,
      title: "Terminal 1",
    });
    markDaemonTerminalSessionsDisconnected(fixture.harness.db, {
      daemonSessionId: fixture.session.id,
    });

    const response = await fixture.harness.app.request(
      `/api/v1/terminals/${session.id}/output`,
    );

    expect(response.status).toBe(409);
    expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
      code: "terminal_output_unavailable",
      message:
        "Terminal output is unavailable because the session is not running",
    });
    expect(readDaemonOperationMessages(fixture.socket)).toEqual([]);
  });

  it("does not resurrect a pending terminal after thread deletion", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const { openMessage, responsePromise } =
      await startPendingTerminalOpen(fixture);

    markThreadTerminalSessionsExited(fixture.harness.db, {
      threadId: fixture.thread.id,
      closeReason: "thread-deleted",
    });
    acknowledgeTerminalOpen(fixture, openMessage);

    const response = await responsePromise;
    expect(response.status).toBe(409);
    expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
      code: "terminal_open_cancelled",
    });
    expect(
      listTerminalSessionsByThread(fixture.harness.db, fixture.thread.id),
    ).toEqual([
      expect.objectContaining({
        id: openMessage.terminalId,
        closeReason: "thread-deleted",
        daemonSessionId: null,
        status: "exited",
      }),
    ]);
    const closeMessage = await waitForDaemonMessage(fixture.socket, 1);
    expect(closeMessage).toMatchObject({
      type: "terminal.close",
      terminalId: openMessage.terminalId,
      reason: "thread-deleted",
    });
  });

  it("does not resurrect a pending terminal after daemon disconnect", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const { openMessage, responsePromise } =
      await startPendingTerminalOpen(fixture);

    markDaemonTerminalSessionsDisconnected(fixture.harness.db, {
      daemonSessionId: fixture.session.id,
    });
    acknowledgeTerminalOpen(fixture, openMessage);

    const response = await responsePromise;
    expect(response.status).toBe(409);
    expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
      code: "terminal_open_cancelled",
    });
    expect(
      listTerminalSessionsByThread(fixture.harness.db, fixture.thread.id),
    ).toEqual([
      expect.objectContaining({
        id: openMessage.terminalId,
        daemonSessionId: null,
        status: "disconnected",
      }),
    ]);
    const closeMessage = await waitForDaemonMessage(fixture.socket, 1);
    expect(closeMessage).toMatchObject({
      type: "terminal.close",
      terminalId: openMessage.terminalId,
      reason: "daemon-disconnect",
    });
  });

  it("marks timed-out terminal opens exited", async () => {
    const fixture = await createTerminalRouteFixture({
      terminalOpenTimeoutMs: 50,
    });
    harnesses.push(fixture.harness);

    const response = await fixture.harness.app.request("/api/v1/terminals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        cols: 80,
        rows: 24,
        target: { kind: "thread", threadId: fixture.thread.id },
      }),
    });

    expect(response.status).toBe(504);
    expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
      code: "terminal_open_timeout",
    });
    const sessions = listTerminalSessionsByThread(
      fixture.harness.db,
      fixture.thread.id,
    );
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      closeReason: "open-timeout",
      status: "exited",
    });
    const closeMessage = readDaemonOperationMessages(fixture.socket)[1];
    expect(closeMessage).toMatchObject({
      type: "terminal.close",
      reason: "open-timeout",
    });
  });

  it("reattaches disconnected terminals when the same daemon instance reconnects and replays the output browsers missed", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const stored = createTerminalSession(fixture.harness.db, {
      cols: 80,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
      status: "running",
      threadId: fixture.thread.id,
      title: "Terminal 1",
    });
    const browserSocket = createFakeBrowserSocket();
    fixture.harness.hub.registerTerminalClient(stored.id, browserSocket);
    const chunk = (seq: number) => ({
      seq,
      dataBase64: Buffer.from(`chunk-${seq}`).toString("base64"),
    });
    const sendOutput = (sessionId: string, seq: number) =>
      fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
        hostId: fixture.host.id,
        sessionId,
        message: {
          type: "terminal.output",
          terminalId: stored.id,
          chunk: chunk(seq),
        },
      });
    const browserOutputSeqs = () =>
      readBrowserMessages(browserSocket).flatMap((message) =>
        message.type === "output" ? [message.chunk.seq] : [],
      );

    sendOutput(fixture.session.id, 0);
    handleDaemonSocketClosed(fixture.harness.deps, {
      sessionId: fixture.session.id,
    });
    const replacementSession = seedSession(
      fixture.harness.deps,
      fixture.host.id,
    );
    const replacementSocket = createFakeDaemonSocket();
    onDaemonSocketOpen(fixture.harness.deps, {
      hostId: fixture.host.id,
      sessionId: replacementSession.id,
      socket: replacementSocket,
    });

    expect(
      getTerminalSessionForThread(fixture.harness.db, {
        terminalId: stored.id,
        threadId: fixture.thread.id,
      }),
    ).toMatchObject({
      daemonSessionId: replacementSession.id,
      status: "running",
    });
    expect(readBrowserMessages(browserSocket).at(-1)).toMatchObject({
      type: "session-updated",
      session: { id: stored.id, status: "running" },
    });
    const attach = readDaemonOperationMessages(replacementSocket).find(
      (message) => message.type === "terminal.attach",
    );
    if (attach?.type !== "terminal.attach") {
      throw new Error("Expected a catch-up terminal.attach");
    }
    expect(attach).toMatchObject({ terminalId: stored.id, sinceSeq: 1 });
    expect(
      readDaemonOperationMessages(replacementSocket).some(
        (message) => message.type === "terminal.close",
      ),
    ).toBe(false);

    sendOutput(replacementSession.id, 3);
    expect(browserOutputSeqs()).toEqual([0]);

    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: replacementSession.id,
      message: {
        type: "terminal.replay",
        requestId: attach.requestId,
        terminalId: stored.id,
        chunks: [chunk(1), chunk(2), chunk(3)],
        replayStartSeq: 1,
        nextSeq: 4,
      },
    });
    sendOutput(replacementSession.id, 4);

    expect(browserOutputSeqs()).toEqual([0, 1, 2, 3, 4]);
  });

  it.each([
    { name: "whose terminal is already disconnected", closeSession: true },
    { name: "before its daemon has re-registered", closeSession: false },
  ])(
    "keeps a browser that attaches $name and catches it up when the terminal reattaches",
    async ({ closeSession }) => {
      const fixture = await createTerminalRouteFixture();
      harnesses.push(fixture.harness);
      const stored = createTerminalSession(fixture.harness.db, {
        cols: 80,
        daemonSessionId: fixture.session.id,
        environmentId: fixture.environment.id,
        hostId: fixture.host.id,
        initialCwd: "/tmp/terminal-workspace",
        rows: 24,
        status: "running",
        threadId: fixture.thread.id,
        title: "Terminal 1",
      });
      if (closeSession) {
        handleDaemonSocketClosed(fixture.harness.deps, {
          sessionId: fixture.session.id,
        });
      } else {
        fixture.harness.hub.unregisterDaemon(fixture.session.id);
      }
      const browserSocket = createFakeBrowserSocket();
      fixture.harness.deps.terminalSessions.attachBrowserTerminal({
        outputAcks: false,
        socket: browserSocket,
        sinceSeq: 5,
        terminalId: stored.id,
      });

      fixture.harness.deps.terminalSessions.handleBrowserTerminalMessage({
        message: { type: "resize", cols: 100, rows: 30 },
        socket: browserSocket,
        terminalId: stored.id,
      });
      fixture.harness.deps.terminalSessions.handleBrowserTerminalMessage({
        message: { type: "input", dataBase64: btoa("ls\n") },
        socket: browserSocket,
        terminalId: stored.id,
      });
      expect(
        readBrowserMessages(browserSocket).filter(
          (message) => message.type === "error",
        ),
      ).toEqual([]);
      expect(
        getTerminalSessionForThread(fixture.harness.db, {
          terminalId: stored.id,
          threadId: fixture.thread.id,
        }),
      ).toMatchObject({ status: "disconnected" });

      const replacementSession = seedSession(
        fixture.harness.deps,
        fixture.host.id,
      );
      const replacementSocket = createFakeDaemonSocket();
      onDaemonSocketOpen(fixture.harness.deps, {
        hostId: fixture.host.id,
        sessionId: replacementSession.id,
        socket: replacementSocket,
      });

      expect(readBrowserMessages(browserSocket).at(-1)).toMatchObject({
        type: "session-updated",
        session: { id: stored.id, status: "running" },
      });
      expect(
        readDaemonOperationMessages(replacementSocket).find(
          (message) => message.type === "terminal.attach",
        ),
      ).toMatchObject({ terminalId: stored.id, sinceSeq: 5 });
    },
  );

  it.each([
    { name: "no browser was watching", watchedFirst: false },
    { name: "a browser watched and then left", watchedFirst: true },
  ])(
    "catches a browser attached during a disconnect up from its own position after $name",
    async ({ watchedFirst }) => {
      const fixture = await createTerminalRouteFixture();
      harnesses.push(fixture.harness);
      const stored = createTerminalSession(fixture.harness.db, {
        cols: 80,
        daemonSessionId: fixture.session.id,
        environmentId: fixture.environment.id,
        hostId: fixture.host.id,
        initialCwd: "/tmp/terminal-workspace",
        rows: 24,
        status: "running",
        threadId: fixture.thread.id,
        title: "Terminal 1",
      });
      const sendOutput = (seq: number) =>
        fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
          hostId: fixture.host.id,
          sessionId: fixture.session.id,
          message: {
            type: "terminal.output",
            terminalId: stored.id,
            chunk: {
              seq,
              dataBase64: Buffer.from(`chunk-${seq}`).toString("base64"),
            },
          },
        });
      if (watchedFirst) {
        const firstBrowserSocket = createFakeBrowserSocket();
        fixture.harness.deps.terminalSessions.attachBrowserTerminal({
          outputAcks: false,
          socket: firstBrowserSocket,
          sinceSeq: 0,
          terminalId: stored.id,
        });
        const attachMessage = await waitForDaemonMessage(fixture.socket, 1);
        if (attachMessage.type !== "terminal.attach") {
          throw new Error(
            `Expected terminal.attach, received ${attachMessage.type}`,
          );
        }
        fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
          hostId: fixture.host.id,
          sessionId: fixture.session.id,
          message: {
            type: "terminal.replay",
            requestId: attachMessage.requestId,
            terminalId: stored.id,
            chunks: [],
            replayStartSeq: 0,
            nextSeq: 0,
          },
        });
        sendOutput(0);
        sendOutput(1);
        fixture.harness.deps.terminalSessions.detachBrowserTerminal({
          socket: firstBrowserSocket,
          terminalId: stored.id,
        });
      }
      for (const seq of watchedFirst ? [2] : [0, 1, 2]) {
        sendOutput(seq);
      }
      handleDaemonSocketClosed(fixture.harness.deps, {
        sessionId: fixture.session.id,
      });
      const browserSocket = createFakeBrowserSocket();
      fixture.harness.deps.terminalSessions.attachBrowserTerminal({
        outputAcks: false,
        socket: browserSocket,
        sinceSeq: 0,
        terminalId: stored.id,
      });

      const replacementSession = seedSession(
        fixture.harness.deps,
        fixture.host.id,
      );
      const replacementSocket = createFakeDaemonSocket();
      onDaemonSocketOpen(fixture.harness.deps, {
        hostId: fixture.host.id,
        sessionId: replacementSession.id,
        socket: replacementSocket,
      });

      expect(
        readDaemonOperationMessages(replacementSocket).filter(
          (message) =>
            message.type === "terminal.stream" ||
            message.type === "terminal.attach",
        ),
      ).toMatchObject([
        { type: "terminal.stream", terminalId: stored.id, enabled: true },
        { type: "terminal.attach", terminalId: stored.id, sinceSeq: 0 },
      ]);
    },
  );

  it("expires disconnected terminals when a restarted daemon instance reconnects", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const stored = createTerminalSession(fixture.harness.db, {
      cols: 80,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
      status: "running",
      threadId: fixture.thread.id,
      title: "Terminal 1",
    });
    const browserSocket = createFakeBrowserSocket();
    fixture.harness.hub.registerTerminalClient(stored.id, browserSocket);

    fixture.harness.deps.terminalSessions.handleDaemonSessionClosed({
      sessionId: fixture.session.id,
    });
    const replacement = {
      session: seedSession(fixture.harness.deps, fixture.host.id, {
        instanceId: "instance-restarted",
      }),
    };
    const replacementSocket = createFakeDaemonSocket();
    onDaemonSocketOpen(fixture.harness.deps, {
      hostId: fixture.host.id,
      sessionId: replacement.session.id,
      socket: replacementSocket,
    });

    expect(await waitForDaemonMessage(replacementSocket)).toEqual({
      type: "connect-shares.replace",
      generation: 0,
      ports: [],
    });
    const closeMessage = await waitForDaemonMessage(replacementSocket, 1);
    expect(closeMessage).toMatchObject({
      type: "terminal.close",
      terminalId: stored.id,
      reason: "daemon-disconnect",
    });
    expect(
      listTerminalSessionsByThread(fixture.harness.db, fixture.thread.id),
    ).toEqual([
      expect.objectContaining({
        id: stored.id,
        closeReason: "daemon-disconnect",
        daemonSessionId: null,
        status: "exited",
      }),
    ]);
    expect(readBrowserMessages(browserSocket)).toContainEqual(
      expect.objectContaining({
        type: "exited",
        session: expect.objectContaining({
          id: stored.id,
          closeReason: "daemon-disconnect",
          status: "exited",
        }),
      }),
    );
  });

  it("expires terminals when a replacement daemon session opens before the old socket closes", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const stored = createTerminalSession(fixture.harness.db, {
      cols: 80,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
      status: "running",
      threadId: fixture.thread.id,
      title: "Terminal 1",
    });
    const browserSocket = createFakeBrowserSocket();
    fixture.harness.hub.registerTerminalClient(stored.id, browserSocket);

    const replacementSession = seedSession(
      fixture.harness.deps,
      fixture.host.id,
      { instanceId: "instance-restarted" },
    );
    await handleHostSessionOpened(fixture.harness.deps, {
      activeThreads: [],
      openThreadWork: [],
      turnCommandThreadIds: [],
      undeliveredEventThreadIds: [],
      hostId: fixture.host.id,
      openedSession: replacementSession,
      previousSession: fixture.session,
    });

    expect(
      listTerminalSessionsByThread(fixture.harness.db, fixture.thread.id),
    ).toEqual([
      expect.objectContaining({
        id: stored.id,
        daemonSessionId: fixture.session.id,
        status: "disconnected",
      }),
    ]);

    const replacementSocket = createFakeDaemonSocket();
    onDaemonSocketOpen(fixture.harness.deps, {
      hostId: fixture.host.id,
      sessionId: replacementSession.id,
      socket: replacementSocket,
    });

    expect(await waitForDaemonMessage(replacementSocket)).toEqual({
      type: "connect-shares.replace",
      generation: 0,
      ports: [],
    });
    const closeMessage = await waitForDaemonMessage(replacementSocket, 1);
    expect(closeMessage).toMatchObject({
      type: "terminal.close",
      terminalId: stored.id,
      reason: "daemon-disconnect",
    });
    expect(
      listTerminalSessionsByThread(fixture.harness.db, fixture.thread.id),
    ).toEqual([
      expect.objectContaining({
        id: stored.id,
        closeReason: "daemon-disconnect",
        daemonSessionId: null,
        status: "exited",
      }),
    ]);
    expect(readBrowserMessages(browserSocket)).toContainEqual(
      expect.objectContaining({
        type: "exited",
        session: expect.objectContaining({
          id: stored.id,
          closeReason: "daemon-disconnect",
          status: "exited",
        }),
      }),
    );
  });

  it("marks running terminals disconnected when their daemon socket closes, keeping the owning session", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const stored = createTerminalSession(fixture.harness.db, {
      cols: 80,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
      status: "running",
      threadId: fixture.thread.id,
      title: "Terminal 1",
    });
    const browserSocket = createFakeBrowserSocket();
    fixture.harness.hub.registerTerminalClient(stored.id, browserSocket);

    handleDaemonSocketClosed(fixture.harness.deps, {
      sessionId: fixture.session.id,
    });

    expect(
      listTerminalSessionsByThread(fixture.harness.db, fixture.thread.id),
    ).toEqual([
      expect.objectContaining({
        daemonSessionId: fixture.session.id,
        id: stored.id,
        status: "disconnected",
      }),
    ]);
    expect(readBrowserMessages(browserSocket)).toContainEqual(
      expect.objectContaining({
        type: "session-updated",
        session: expect.objectContaining({
          id: stored.id,
          status: "disconnected",
        }),
      }),
    );
  });

  it("closes terminal sessions when the owning thread is deleted", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const stored = createTerminalSession(fixture.harness.db, {
      cols: 80,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
      status: "running",
      threadId: fixture.thread.id,
      title: "Terminal 1",
    });
    const browserSocket = createFakeBrowserSocket();
    fixture.harness.hub.registerTerminalClient(stored.id, browserSocket);

    const response = await fixture.harness.app.request(
      `/api/v1/threads/${fixture.thread.id}`,
      {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ childThreadsConfirmed: false }),
      },
    );

    expect(response.status).toBe(200);
    const closeMessage = await waitForDaemonMessage(fixture.socket);
    expect(closeMessage).toMatchObject({
      type: "terminal.close",
      terminalId: stored.id,
      reason: "thread-deleted",
    });
    const storageDeleteRequest = await waitForDaemonMessage(fixture.socket, 1);
    expect(storageDeleteRequest).toMatchObject({
      type: "host-rpc.request",
      command: {
        type: "thread.storage.delete",
        threadId: fixture.thread.id,
      },
    });
    if (storageDeleteRequest.type !== "host-rpc.request") {
      throw new Error("Expected thread storage deletion request");
    }
    fixture.harness.hub.recordHostOnlineRpcResponse({
      message: hostDaemonOnlineRpcResponseMessageSchema.parse({
        type: "host-rpc.response",
        requestId: storageDeleteRequest.requestId,
        commandType: "thread.storage.delete",
        ok: true,
        result: { providerCheckpointId: null },
      }),
      sessionId: fixture.session.id,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await runThreadPurges(fixture.harness.deps);
    expect(
      listTerminalSessionsByThread(fixture.harness.db, fixture.thread.id),
    ).toEqual([]);
    expect(readBrowserMessages(browserSocket)).toContainEqual(
      expect.objectContaining({
        type: "exited",
        session: expect.objectContaining({
          id: stored.id,
          closeReason: "thread-deleted",
          status: "exited",
        }),
      }),
    );
  });

  it("closes running and pending environment terminals when the environment is deleted", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    expireArchiveUndoGrace(fixture.harness.deps, fixture.thread.id);
    const running = createTerminalSession(fixture.harness.db, {
      cols: 80,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
      status: "running",
      threadId: null,
      title: "Terminal 1",
    });
    const browserSocket = createFakeBrowserSocket();
    fixture.harness.hub.registerTerminalClient(running.id, browserSocket);
    const { openMessage, responsePromise } =
      await startPendingEnvironmentTerminalOpen(fixture);

    const response = await fixture.harness.app.request(
      `/api/v1/environments/${fixture.environment.id}`,
      { method: "DELETE" },
    );
    expect(response.status).toBe(200);
    acknowledgeTerminalOpen(fixture, openMessage);

    const opened = await responsePromise;
    expect(opened.status).toBe(409);
    expect(apiErrorSchema.parse(await readJson(opened))).toMatchObject({
      code: "terminal_closed",
      message: "Terminal session closed because the environment was destroyed",
    });
    await waitForDaemonMessage(fixture.socket, 2);
    expect(
      readDaemonOperationMessages(fixture.socket)
        .filter((message) => message.type === "terminal.close")
        .map((message) => [message.terminalId, message.reason])
        .sort(),
    ).toEqual(
      [
        [running.id, "environment-destroyed"],
        [openMessage.terminalId, "environment-destroyed"],
      ].sort(),
    );
    expect(
      getTerminalSession(fixture.harness.db, {
        kind: "terminal",
        terminalId: running.id,
      }),
    ).toMatchObject({ status: "exited", closeReason: "environment-destroyed" });
    expect(
      getTerminalSession(fixture.harness.db, {
        kind: "terminal",
        terminalId: openMessage.terminalId,
      })?.status,
    ).toBe("exited");
    expect(readBrowserMessages(browserSocket)).toContainEqual(
      expect.objectContaining({
        type: "exited",
        session: expect.objectContaining({
          id: running.id,
          closeReason: "environment-destroyed",
          status: "exited",
        }),
      }),
    );
  });

  it("closes terminal sessions once the archived thread's undo grace expires", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const stored = createTerminalSession(fixture.harness.db, {
      cols: 80,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
      status: "running",
      threadId: fixture.thread.id,
      title: "Terminal 1",
    });
    const browserSocket = createFakeBrowserSocket();
    fixture.harness.hub.registerTerminalClient(stored.id, browserSocket);

    const response = await fixture.harness.app.request(
      `/api/v1/threads/${fixture.thread.id}/archive-all`,
      {
        method: "POST",
      },
    );

    expect(response.status).toBe(200);
    expect(
      getTerminalSession(fixture.harness.db, {
        kind: "terminal",
        terminalId: stored.id,
      }),
    ).toMatchObject({ closeReason: null, status: "running" });

    expireArchiveUndoGrace(fixture.harness.deps, fixture.thread.id);
    await runThreadLifecycleSweep(fixture.harness.deps);

    const closeMessage = await waitForDaemonMessage(fixture.socket);
    expect(closeMessage).toMatchObject({
      type: "terminal.close",
      terminalId: stored.id,
      reason: "thread-archived",
    });
    expect(
      listTerminalSessionsByThread(fixture.harness.db, fixture.thread.id),
    ).toEqual([
      expect.objectContaining({
        id: stored.id,
        closeReason: "thread-archived",
        daemonSessionId: null,
        status: "exited",
      }),
    ]);
    expect(readBrowserMessages(browserSocket)).toContainEqual(
      expect.objectContaining({
        type: "exited",
        session: expect.objectContaining({
          id: stored.id,
          closeReason: "thread-archived",
          status: "exited",
        }),
      }),
    );
  });

  it("serializes concurrent restarts and keeps the old terminal until replacement opens", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const stored = createTerminalSession(fixture.harness.db, {
      cols: 100,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: "/tmp/terminal-workspace",
      rows: 30,
      status: "running",
      threadId: fixture.thread.id,
      title: "Terminal 1",
    });
    const restartRequest = () =>
      fixture.harness.app.request(`/api/v1/terminals/${stored.id}/restart`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });

    const firstResponsePromise = restartRequest();
    const secondResponsePromise = restartRequest();
    const openMessage = await waitForDaemonMessage(fixture.socket);
    if (openMessage.type !== "terminal.open") {
      throw new Error(`Expected terminal.open, received ${openMessage.type}`);
    }
    expect(
      getTerminalSession(fixture.harness.db, {
        kind: "terminal",
        terminalId: stored.id,
      }),
    ).toMatchObject({ status: "running" });
    acknowledgeTerminalOpen(fixture, openMessage);

    const closeMessage = await waitForDaemonMessage(fixture.socket, 1);
    expect(closeMessage).toMatchObject({
      type: "terminal.close",
      terminalId: stored.id,
      reason: "user",
    });
    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.exited",
        terminalId: stored.id,
        exitCode: 0,
        closeReason: "user",
      },
    });

    const [firstResponse, secondResponse] = await Promise.all([
      firstResponsePromise,
      secondResponsePromise,
    ]);
    expect(firstResponse.status).toBe(201);
    expect(secondResponse.status).toBe(201);
    const firstReplacement = terminalSessionSchema.parse(
      await readJson(firstResponse),
    );
    const secondReplacement = terminalSessionSchema.parse(
      await readJson(secondResponse),
    );
    expect(firstReplacement.id).toBe(openMessage.terminalId);
    expect(secondReplacement.id).toBe(openMessage.terminalId);
    expect(
      readDaemonOperationMessages(fixture.socket).filter(
        (message) => message.type === "terminal.open",
      ),
    ).toHaveLength(1);
  });

  it("preserves the old terminal when restart cannot open a replacement", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const stored = createTerminalSession(fixture.harness.db, {
      cols: 100,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: "/tmp/terminal-workspace",
      rows: 30,
      status: "running",
      threadId: fixture.thread.id,
      title: "Terminal 1",
    });
    const responsePromise = fixture.harness.app.request(
      `/api/v1/terminals/${stored.id}/restart`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      },
    );
    const openMessage = await waitForDaemonMessage(fixture.socket);
    if (openMessage.type !== "terminal.open") {
      throw new Error(`Expected terminal.open, received ${openMessage.type}`);
    }
    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.error",
        requestId: openMessage.requestId,
        terminalId: openMessage.terminalId,
        code: "terminal_open_failed",
        message: "spawn failed",
      },
    });

    const response = await responsePromise;
    expect(response.status).toBe(502);
    expect(
      getTerminalSession(fixture.harness.db, {
        kind: "terminal",
        terminalId: stored.id,
      }),
    ).toMatchObject({ status: "running" });
    expect(
      readDaemonOperationMessages(fixture.socket).filter(
        (message) => message.type === "terminal.close",
      ),
    ).toEqual([]);
  });

  it("closes a clean terminal through the public route when if-clean mode is requested", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const stored = createTerminalSession(fixture.harness.db, {
      cols: 80,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
      status: "running",
      threadId: fixture.thread.id,
      title: "Terminal 1",
    });

    const responsePromise = fixture.harness.app.request(
      `/api/v1/terminals/${stored.id}/close`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "if-clean", reason: "user" }),
      },
    );

    const closeMessage = await waitForDaemonMessage(fixture.socket);
    expect(closeMessage).toMatchObject({
      type: "terminal.close",
      terminalId: stored.id,
      reason: "user",
    });
    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.exited",
        terminalId: stored.id,
        exitCode: 0,
        closeReason: "user",
      },
    });

    const response = await responsePromise;
    expect(response.status).toBe(200);
    expect(terminalSessionSchema.parse(await readJson(response))).toMatchObject(
      {
        id: stored.id,
        closeReason: "user",
        status: "exited",
      },
    );
  });

  it("completes a terminal close when its daemon acknowledgement times out", async () => {
    const fixture = await createTerminalRouteFixture({
      terminalCloseTimeoutMs: 50,
    });
    harnesses.push(fixture.harness);
    const stored = createTerminalSession(fixture.harness.db, {
      cols: 80,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
      status: "running",
      threadId: fixture.thread.id,
      title: "zsh",
    });

    const responsePromise = fixture.harness.app.request(
      `/api/v1/terminals/${stored.id}/close`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "force", reason: "user" }),
      },
    );

    await expect(waitForDaemonMessage(fixture.socket)).resolves.toMatchObject({
      type: "terminal.close",
      terminalId: stored.id,
      reason: "user",
    });
    const response = await responsePromise;

    expect(response.status).toBe(200);
    expect(terminalSessionSchema.parse(await readJson(response))).toMatchObject(
      {
        id: stored.id,
        closeReason: "user",
        exitCode: null,
        status: "exited",
      },
    );
    expect(
      getTerminalSessionForThread(fixture.harness.db, {
        terminalId: stored.id,
        threadId: fixture.thread.id,
      }),
    ).toMatchObject({
      closeReason: "user",
      daemonSessionId: null,
      exitCode: null,
      status: "exited",
    });
  });

  it("keeps an undeliverable terminal close available for reconnect cleanup", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const stored = createTerminalSession(fixture.harness.db, {
      cols: 80,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
      status: "running",
      threadId: fixture.thread.id,
      title: "zsh",
    });
    fixture.harness.hub.unregisterDaemon(fixture.session.id);

    const response = await fixture.harness.app.request(
      `/api/v1/terminals/${stored.id}/close`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "force", reason: "user" }),
      },
    );

    expect(response.status).toBe(502);
    expect(apiErrorSchema.parse(await readJson(response))).toMatchObject({
      code: "host_disconnected",
    });
    expect(
      getTerminalSessionForThread(fixture.harness.db, {
        terminalId: stored.id,
        threadId: fixture.thread.id,
      }),
    ).toMatchObject({
      closeReason: null,
      daemonSessionId: fixture.session.id,
      status: "disconnected",
    });

    const replacementSession = seedSession(
      fixture.harness.deps,
      fixture.host.id,
      { instanceId: "instance-restarted" },
    );
    const replacementSocket = createFakeDaemonSocket();
    onDaemonSocketOpen(fixture.harness.deps, {
      hostId: fixture.host.id,
      sessionId: replacementSession.id,
      socket: replacementSocket,
    });

    expect(await waitForDaemonMessage(replacementSocket)).toEqual({
      type: "connect-shares.replace",
      generation: 0,
      ports: [],
    });
    await expect(
      waitForDaemonMessage(replacementSocket, 1),
    ).resolves.toMatchObject({
      type: "terminal.close",
      terminalId: stored.id,
      reason: "daemon-disconnect",
    });
    expect(
      getTerminalSessionForThread(fixture.harness.db, {
        terminalId: stored.id,
        threadId: fixture.thread.id,
      }),
    ).toMatchObject({
      closeReason: "daemon-disconnect",
      daemonSessionId: null,
      status: "exited",
    });
  });

  it("does not close a dirty terminal unless force mode is requested", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const stored = createTerminalSession(fixture.harness.db, {
      cols: 80,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
      status: "running",
      threadId: fixture.thread.id,
      title: "Terminal 1",
    });
    markTerminalSessionUserInput(fixture.harness.db, {
      terminalId: stored.id,
      threadId: fixture.thread.id,
      now: 10,
    });

    const response = await fixture.harness.app.request(
      `/api/v1/terminals/${stored.id}/close`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "if-clean", reason: "user" }),
      },
    );

    expect(response.status).toBe(200);
    expect(terminalSessionSchema.parse(await readJson(response))).toMatchObject(
      {
        id: stored.id,
        lastUserInputAt: 10,
        status: "running",
      },
    );
    expect(readDaemonOperationMessages(fixture.socket)).toEqual([]);

    const forceResponsePromise = fixture.harness.app.request(
      `/api/v1/terminals/${stored.id}/close`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "force", reason: "user" }),
      },
    );

    const closeMessage = await waitForDaemonMessage(fixture.socket);
    expect(closeMessage).toMatchObject({
      type: "terminal.close",
      terminalId: stored.id,
      reason: "user",
    });
    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.exited",
        terminalId: stored.id,
        exitCode: 0,
        closeReason: "user",
      },
    });

    const forceResponse = await forceResponsePromise;
    expect(forceResponse.status).toBe(200);
    expect(
      terminalSessionSchema.parse(await readJson(forceResponse)),
    ).toMatchObject({
      id: stored.id,
      closeReason: "user",
      lastUserInputAt: 10,
      status: "exited",
    });
  });

  it("restores resize ownership when a newer browser attach fails", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const stored = createTerminalSession(fixture.harness.db, {
      cols: 80,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
      status: "running",
      threadId: fixture.thread.id,
      title: "Terminal 1",
    });
    const firstSocket = createFakeBrowserSocket();
    const secondSocket = createFakeBrowserSocket();

    fixture.harness.deps.terminalSessions.attachBrowserTerminal({
      outputAcks: false,
      terminalId: stored.id,
      socket: firstSocket,
      sinceSeq: 0,
    });
    const firstAttach = await waitForDaemonMessage(fixture.socket, 1);
    if (firstAttach.type !== "terminal.attach") {
      throw new Error(`Expected terminal.attach, received ${firstAttach.type}`);
    }
    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.replay",
        requestId: firstAttach.requestId,
        terminalId: stored.id,
        chunks: [],
        replayStartSeq: 0,
        nextSeq: 0,
      },
    });

    fixture.harness.deps.terminalSessions.attachBrowserTerminal({
      outputAcks: false,
      terminalId: stored.id,
      socket: secondSocket,
      sinceSeq: 0,
    });
    const secondAttach = await waitForDaemonMessage(fixture.socket, 2);
    if (secondAttach.type !== "terminal.attach") {
      throw new Error(
        `Expected terminal.attach, received ${secondAttach.type}`,
      );
    }
    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.error",
        requestId: secondAttach.requestId,
        terminalId: stored.id,
        code: "terminal_attach_failed",
        message: "attach failed",
      },
    });

    fixture.harness.deps.terminalSessions.handleBrowserTerminalMessage({
      terminalId: stored.id,
      socket: firstSocket,
      message: { type: "resize", cols: 120, rows: 40 },
    });

    expect(await waitForDaemonMessage(fixture.socket, 3)).toMatchObject({
      type: "terminal.resize",
      terminalId: stored.id,
      cols: 120,
      rows: 40,
    });
  });

  it("paces the daemon by the output an acknowledging browser has parsed", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const stored = createTerminalSession(fixture.harness.db, {
      cols: 80,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
      status: "running",
      threadId: fixture.thread.id,
      title: "Terminal 1",
    });
    const browserSocket = createFakeBrowserSocket();
    const sendOutput = (seq: number) =>
      fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
        hostId: fixture.host.id,
        sessionId: fixture.session.id,
        message: {
          type: "terminal.output",
          terminalId: stored.id,
          chunk: {
            seq,
            dataBase64: Buffer.from(`line ${seq}\n`, "utf8").toString("base64"),
          },
        },
      });

    fixture.harness.deps.terminalSessions.attachBrowserTerminal({
      outputAcks: true,
      terminalId: stored.id,
      socket: browserSocket,
      sinceSeq: 0,
    });
    const attachMessage = await waitForDaemonMessage(fixture.socket, 1);
    if (attachMessage.type !== "terminal.attach") {
      throw new Error(
        `Expected terminal.attach, received ${attachMessage.type}`,
      );
    }
    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.replay",
        requestId: attachMessage.requestId,
        terminalId: stored.id,
        chunks: [],
        replayStartSeq: 0,
        nextSeq: 0,
      },
    });

    sendOutput(0);
    sendOutput(1);
    sendOutput(2);
    fixture.harness.deps.terminalSessions.handleBrowserTerminalMessage({
      terminalId: stored.id,
      socket: browserSocket,
      message: { type: "ack", nextSeq: 3 },
    });
    fixture.harness.deps.terminalSessions.detachBrowserTerminal({
      terminalId: stored.id,
      socket: browserSocket,
    });

    expect(
      readDaemonOperationMessages(fixture.socket).filter(
        (message) => message.type !== "terminal.attach",
      ),
    ).toEqual([
      { type: "terminal.stream", terminalId: stored.id, enabled: true },
      { type: "terminal.ack", terminalId: stored.id, nextSeq: 3 },
      { type: "terminal.stream", terminalId: stored.id, enabled: false },
    ]);
  });

  it("streams terminal traffic between browser sockets and the owning daemon", async () => {
    const fixture = await createTerminalRouteFixture();
    harnesses.push(fixture.harness);
    const stored = createTerminalSession(fixture.harness.db, {
      cols: 80,
      daemonSessionId: fixture.session.id,
      environmentId: fixture.environment.id,
      hostId: fixture.host.id,
      initialCwd: "/tmp/terminal-workspace",
      rows: 24,
      status: "running",
      threadId: fixture.thread.id,
      title: "Terminal 1",
    });
    const browserSocket = createFakeBrowserSocket();

    fixture.harness.deps.terminalSessions.attachBrowserTerminal({
      outputAcks: false,
      terminalId: stored.id,
      socket: browserSocket,
      sinceSeq: 0,
    });
    const attachMessage = await waitForDaemonMessage(fixture.socket, 1);
    if (attachMessage.type !== "terminal.attach") {
      throw new Error(
        `Expected terminal.attach, received ${attachMessage.type}`,
      );
    }
    expect(attachMessage).toMatchObject({
      terminalId: stored.id,
      sinceSeq: 0,
      tailBytes: 512 * 1024,
    });

    const replayChunk = {
      seq: 0,
      dataBase64: Buffer.from("hello\n", "utf8").toString("base64"),
    };
    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.output",
        terminalId: stored.id,
        chunk: replayChunk,
      },
    });
    expect(readBrowserMessages(browserSocket)).toEqual([]);

    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.replay",
        requestId: attachMessage.requestId,
        terminalId: stored.id,
        chunks: [replayChunk],
        replayStartSeq: 0,
        nextSeq: 1,
      },
    });
    expect(readBrowserMessages(browserSocket)).toEqual([
      expect.objectContaining({
        type: "attached",
        replayStartSeq: 0,
        nextSeq: 1,
        session: expect.objectContaining({ id: stored.id }),
      }),
      { type: "output", chunk: replayChunk },
    ]);

    const liveChunk = {
      seq: 1,
      dataBase64: Buffer.from("world\n", "utf8").toString("base64"),
    };
    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.output",
        terminalId: stored.id,
        chunk: liveChunk,
      },
    });
    expect(readBrowserMessages(browserSocket)).toContainEqual({
      type: "output",
      chunk: liveChunk,
    });

    fixture.harness.deps.terminalSessions.handleBrowserTerminalMessage({
      terminalId: stored.id,
      socket: browserSocket,
      message: {
        type: "input",
        dataBase64: Buffer.from("pwd\n", "utf8").toString("base64"),
      },
    });
    expect(
      readDaemonOperationMessages(fixture.socket).filter(
        (message) => message.type === "terminal.ack",
      ),
    ).toEqual([
      { type: "terminal.ack", terminalId: stored.id, nextSeq: 1 },
      { type: "terminal.ack", terminalId: stored.id, nextSeq: 2 },
    ]);
    const inputMessage = await waitForDaemonMessage(fixture.socket, 4);
    expect(inputMessage).toMatchObject({
      type: "terminal.input",
      terminalId: stored.id,
      dataBase64: Buffer.from("pwd\n", "utf8").toString("base64"),
    });
    expect(
      getTerminalSessionForThread(fixture.harness.db, {
        terminalId: stored.id,
        threadId: fixture.thread.id,
      })?.lastUserInputAt,
    ).toBeTypeOf("number");
    expect(readBrowserMessages(browserSocket)).toContainEqual(
      expect.objectContaining({
        type: "session-updated",
        session: expect.objectContaining({
          id: stored.id,
          lastUserInputAt: expect.any(Number),
        }),
      }),
    );

    fixture.harness.deps.terminalSessions.handleBrowserTerminalMessage({
      terminalId: stored.id,
      socket: browserSocket,
      message: {
        type: "resize",
        cols: 120,
        rows: 40,
      },
    });
    const resizeMessage = await waitForDaemonMessage(fixture.socket, 5);
    expect(resizeMessage).toMatchObject({
      type: "terminal.resize",
      terminalId: stored.id,
      cols: 120,
      rows: 40,
    });
    expect(readBrowserMessages(browserSocket)).toContainEqual(
      expect.objectContaining({
        type: "session-updated",
        session: expect.objectContaining({
          id: stored.id,
          cols: 120,
          rows: 40,
        }),
      }),
    );

    const closeResponsePromise = fixture.harness.app.request(
      `/api/v1/terminals/${stored.id}/close`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "force", reason: "user" }),
      },
    );
    const closeMessage = await waitForDaemonMessage(fixture.socket, 6);
    expect(closeMessage).toMatchObject({
      type: "terminal.close",
      terminalId: stored.id,
      reason: "user",
    });
    const finalChunk = {
      seq: 2,
      dataBase64: Buffer.from("final output\n", "utf8").toString("base64"),
    };
    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.output",
        terminalId: stored.id,
        chunk: finalChunk,
      },
    });
    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.exited",
        terminalId: stored.id,
        exitCode: 0,
        closeReason: "user",
      },
    });
    expect((await closeResponsePromise).status).toBe(200);
    const closingMessages = readBrowserMessages(browserSocket).slice(-2);
    expect(closingMessages).toEqual([
      { type: "output", chunk: finalChunk },
      expect.objectContaining({
        type: "exited",
        session: expect.objectContaining({
          id: stored.id,
          closeReason: "user",
          status: "exited",
        }),
      }),
    ]);

    fixture.harness.deps.terminalSessions.handleDaemonTerminalMessage({
      hostId: fixture.host.id,
      sessionId: fixture.session.id,
      message: {
        type: "terminal.output",
        terminalId: stored.id,
        chunk: {
          seq: 3,
          dataBase64: Buffer.from("stale", "utf8").toString("base64"),
        },
      },
    });
    expect(readBrowserMessages(browserSocket).slice(-2)).toEqual(
      closingMessages,
    );
  });
});
