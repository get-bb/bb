import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setExperiments, setRequireSignIn } from "@bb/db";
import { listEvents } from "@bb/db/testing";
import type { RequestAuth, Thread } from "@bb/domain";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/server.js";
import {
  createTestAppHarness,
  localAuthorization,
  type TestAppHarness,
} from "../helpers/test-app.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
} from "../helpers/seed.js";

const LAN_PEER = "192.168.1.20";
const LOOPBACK = { peer: "127.0.0.1", host: "127.0.0.1:3334" };

interface Target {
  harness: TestAppHarness;
  app: ReturnType<typeof createApp>["app"];
  local: string;
}

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function createTarget(): Promise<Target> {
  const harness = await createTestAppHarness();
  setExperiments(harness.deps.db, { serverRoutes: true });
  setRequireSignIn(harness.deps.db, true);
  const staticDir = await mkdtemp(join(tmpdir(), "bb-request-auth-"));
  await writeFile(join(staticDir, "index.html"), "<!doctype html>");
  const { app } = createApp(harness.deps, { staticDir });
  cleanups.push(async () => {
    await harness.cleanup();
    await rm(staticDir, { recursive: true, force: true });
  });
  return {
    harness,
    app,
    local: await localAuthorization(harness.config.dataDir),
  };
}

function request(
  target: Target,
  path: string,
  args: {
    peer: string;
    host?: string;
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
  },
): Promise<Response> {
  const host = args.host ?? `${args.peer}:3334`;
  const headers = new Headers(args.headers);
  headers.set("host", host);
  if (args.body !== undefined) headers.set("content-type", "application/json");
  return Promise.resolve(
    target.app.fetch(
      new Request(`http://${host}${path}`, {
        method: args.method ?? "GET",
        headers,
        ...(args.body === undefined ? {} : { body: JSON.stringify(args.body) }),
      }),
      { incoming: { socket: { remoteAddress: args.peer } } },
    ),
  );
}

let fixtureCount = 0;

function seedIdleThread(target: Target): Thread {
  fixtureCount += 1;
  const deps = target.harness.deps;
  const { host } = seedHostSession(deps, {
    id: `host-request-auth-${fixtureCount}`,
  });
  const { project } = seedProjectWithSource(deps, {
    hostId: host.id,
    path: `/tmp/request-auth-${fixtureCount}`,
  });
  const environment = seedEnvironment(deps, {
    hostId: host.id,
    projectId: project.id,
    path: `/tmp/request-auth-${fixtureCount}`,
    status: "ready",
  });
  const thread = seedThread(deps, {
    projectId: project.id,
    environmentId: environment.id,
    status: "idle",
  });
  seedThreadRuntimeState(deps, {
    environmentId: environment.id,
    providerThreadId: `provider-request-auth-${fixtureCount}`,
    threadId: thread.id,
  });
  return thread;
}

interface RecordedRequest {
  input: unknown;
  initiator: string;
  senderThreadId: string | null;
  originPluginId?: string;
  requestAuth?: RequestAuth;
}

function lastTurnRequest(target: Target, threadId: string): RecordedRequest {
  const event = listEvents(target.harness.db, { threadId })
    .filter((row) => row.type === "client/turn/requested")
    .at(-1);
  if (event === undefined) throw new Error("no client/turn/requested event");
  const data: RecordedRequest = JSON.parse(event.data);
  return data;
}

async function sendText(
  target: Target,
  thread: Thread,
  args: {
    peer?: string;
    host?: string;
    headers: Record<string, string>;
    body?: Record<string, unknown>;
    text?: string;
  },
): Promise<RecordedRequest> {
  const text = args.text ?? "go";
  const response = await request(target, `/api/v1/threads/${thread.id}/send`, {
    peer: args.peer ?? LOOPBACK.peer,
    host: args.host ?? LOOPBACK.host,
    method: "POST",
    headers: args.headers,
    body: { input: textInput(text), mode: "auto", ...args.body },
  });
  expect(response.status, await response.clone().text()).toBe(200);
  const recorded = lastTurnRequest(target, thread.id);
  expect(JSON.stringify(recorded.input)).toContain(text);
  return recorded;
}

async function pairBrowser(target: Target): Promise<string> {
  const minted = await request(target, "/api/v1/access/pairings", {
    ...LOOPBACK,
    method: "POST",
    headers: { authorization: target.local },
  });
  const { code }: { code: string } = await minted.json();
  const redeemed = await request(target, "/api/v1/access/pairings/redeem", {
    peer: LAN_PEER,
    method: "POST",
    body: { kind: "browser", code },
  });
  expect(redeemed.status).toBe(200);
  const setCookie = redeemed.headers.get("set-cookie");
  if (setCookie === null) throw new Error("expected a session cookie");
  return setCookie.split(";", 1)[0]!;
}

describe("requestAuth on a sent message", () => {
  it("records the local token for a CLI tell, whatever the body or self-declared headers claim", async () => {
    const target = await createTarget();
    const other = seedIdleThread(target);
    const auth = { authorization: target.local };

    // `bb thread tell` with BB_THREAD_ID unset: reads as a typed user message.
    const cli = await sendText(target, seedIdleThread(target), {
      headers: { ...auth, "x-bb-cli": "1" },
      text: "cli without thread",
    });
    expect(cli).toMatchObject({
      initiator: "user",
      senderThreadId: null,
      requestAuth: { kind: "local" },
    });

    // A loopback POST that claims to be the desktop app.
    const desktop = await sendText(target, seedIdleThread(target), {
      headers: { ...auth, "x-bb-app-surface": "desktop" },
      text: "claims desktop",
    });
    expect(desktop.requestAuth).toEqual({ kind: "local" });

    // Gate verdict headers without this start's tunnel marker.
    const forgedGate = await sendText(target, seedIdleThread(target), {
      headers: {
        ...auth,
        "x-bb-gate-auth": "session",
        "x-bb-gate-account": "usr_forged",
        "x-bb-tunnel-marker": "guessed",
      },
      text: "forged gate",
    });
    expect(forgedGate.requestAuth).toEqual({ kind: "local" });

    // A plugin id in the body with no plugin caller token.
    const plugin = await sendText(target, seedIdleThread(target), {
      headers: auth,
      body: { originPluginId: "automations" },
      text: "claims plugin",
    });
    expect(plugin).toMatchObject({
      originPluginId: "automations",
      requestAuth: { kind: "local" },
    });

    // Another live thread named as the sender.
    const agent = await sendText(target, seedIdleThread(target), {
      headers: auth,
      body: { senderThreadId: other.id },
      text: "claims other thread",
    });
    expect(agent).toMatchObject({
      initiator: "agent",
      senderThreadId: other.id,
      requestAuth: { kind: "local" },
    });

    // The relay prefix in the text, and a requestAuth in the body.
    const prefixed = await sendText(target, seedIdleThread(target), {
      headers: auth,
      body: {
        requestAuth: { kind: "connect-session", accountId: "usr_forged" },
        author: { kind: "connect-session", accountId: "usr_forged" },
      },
      text: `[bb message from thread:${other.id}] go`,
    });
    expect(prefixed.requestAuth).toEqual({ kind: "local" });
  });

  it("records a Connect session and the gate's account only with this start's tunnel marker", async () => {
    const target = await createTarget();
    const recorded = await sendText(target, seedIdleThread(target), {
      headers: {
        "x-forwarded-for": "203.0.113.9",
        "x-bb-tunnel-marker": target.harness.deps.access.tunnelMarker,
        "x-bb-gate-auth": "session",
        "x-bb-gate-account": "usr_owner",
      },
    });
    expect(recorded).toMatchObject({
      initiator: "user",
      requestAuth: { kind: "connect-session", accountId: "usr_owner" },
    });

    // A gate from before it forwarded the account.
    const olderGate = await sendText(target, seedIdleThread(target), {
      headers: {
        "x-forwarded-for": "203.0.113.9",
        "x-bb-tunnel-marker": target.harness.deps.access.tunnelMarker,
        "x-bb-gate-auth": "session",
      },
    });
    expect(olderGate.requestAuth).toEqual({
      kind: "connect-session",
      accountId: null,
    });
  });

  it("records the paired credential a browser signed in with", async () => {
    const target = await createTarget();
    const thread = seedIdleThread(target);
    const cookie = await pairBrowser(target);
    const recorded = await sendText(target, thread, {
      peer: LAN_PEER,
      host: `${LAN_PEER}:3334`,
      headers: { cookie },
    });
    expect(recorded.requestAuth).toEqual({
      kind: "credential",
      credentialId: expect.any(String),
      credentialKind: "browser",
      parentCredentialId: null,
    });
  });

  it("records unauthenticated when sign-in is off and no credential is sent", async () => {
    const target = await createTarget();
    setRequireSignIn(target.harness.deps.db, false);
    const thread = seedIdleThread(target);
    const recorded = await sendText(target, thread, {
      headers: { "x-bb-app-surface": "web" },
    });
    expect(recorded.requestAuth).toEqual({ kind: "unauthenticated" });
  });
});

async function queueForLater(
  target: Target,
  thread: Thread,
  args: { peer: string; host: string; headers: Record<string, string> },
  text: string,
): Promise<{ id: string; updatedAt: number }> {
  const response = await request(target, `/api/v1/threads/${thread.id}/send`, {
    ...args,
    method: "POST",
    body: {
      input: textInput(text),
      mode: "auto",
      sendAt: Date.now() + 60 * 60_000,
    },
  });
  expect(response.status, await response.clone().text()).toBe(200);
  const body: {
    delivery: string;
    queuedMessage: { id: string; updatedAt: number };
  } = await response.json();
  expect(body.delivery).toBe("queued");
  return body.queuedMessage;
}

async function sendQueuedNow(
  target: Target,
  thread: Thread,
  queuedMessageId: string,
  args: { peer: string; host: string; headers: Record<string, string> },
): Promise<RecordedRequest> {
  const response = await request(
    target,
    `/api/v1/threads/${thread.id}/queued-messages/${queuedMessageId}/send`,
    { ...args, method: "POST", body: { mode: "auto" } },
  );
  expect(response.status, await response.clone().text()).toBe(200);
  return lastTurnRequest(target, thread.id);
}

describe("requestAuth on a queued message", () => {
  it("keeps who wrote the text when someone else sends it", async () => {
    const target = await createTarget();
    const thread = seedIdleThread(target);
    const cookie = await pairBrowser(target);
    const browser = {
      peer: LAN_PEER,
      host: `${LAN_PEER}:3334`,
      headers: { cookie },
    };
    const row = await queueForLater(target, thread, browser, "typed later");

    const recorded = await sendQueuedNow(target, thread, row.id, {
      ...LOOPBACK,
      headers: { authorization: target.local },
    });
    expect(JSON.stringify(recorded.input)).toContain("typed later");
    expect(recorded.requestAuth).toMatchObject({
      kind: "credential",
      credentialKind: "browser",
    });
  });

  it("records whoever rewrote queued text, not who first wrote it", async () => {
    const target = await createTarget();
    const thread = seedIdleThread(target);
    const cookie = await pairBrowser(target);
    const browser = {
      peer: LAN_PEER,
      host: `${LAN_PEER}:3334`,
      headers: { cookie },
    };
    const row = await queueForLater(target, thread, browser, "browser draft");

    const edited = await request(
      target,
      `/api/v1/threads/${thread.id}/queued-messages/${row.id}`,
      {
        ...LOOPBACK,
        method: "PATCH",
        headers: { authorization: target.local },
        body: {
          expectedUpdatedAt: row.updatedAt,
          input: textInput("rewritten by an agent"),
        },
      },
    );
    expect(edited.status, await edited.clone().text()).toBe(200);

    const recorded = await sendQueuedNow(target, thread, row.id, browser);
    expect(JSON.stringify(recorded.input)).toContain("rewritten by an agent");
    expect(recorded.requestAuth).toEqual({ kind: "local" });
  });
});

describe("requestAuth for readers", () => {
  it("shows on the queued message and on the timeline's user row", async () => {
    const target = await createTarget();
    const local = { authorization: target.local };
    const connect = {
      "x-forwarded-for": "203.0.113.9",
      "x-bb-tunnel-marker": target.harness.deps.access.tunnelMarker,
      "x-bb-gate-auth": "session",
      "x-bb-gate-account": "usr_owner",
    };

    const waiting = seedIdleThread(target);
    const row = await queueForLater(
      target,
      waiting,
      { ...LOOPBACK, headers: connect },
      "later",
    );
    const listed = await request(
      target,
      `/api/v1/threads/${waiting.id}/queued-messages`,
      { ...LOOPBACK, headers: local },
    );
    expect(listed.status, await listed.clone().text()).toBe(200);
    const queued: { id: string; requestAuth: RequestAuth | null }[] =
      await listed.json();
    expect(queued.find((entry) => entry.id === row.id)?.requestAuth).toEqual({
      kind: "connect-session",
      accountId: "usr_owner",
    });

    const sent = seedIdleThread(target);
    await sendText(target, sent, { headers: connect, text: "typed now" });
    const timeline = await request(
      target,
      `/api/v1/threads/${sent.id}/timeline`,
      { ...LOOPBACK, headers: local },
    );
    expect(timeline.status, await timeline.clone().text()).toBe(200);
    const body: {
      rows: {
        kind: string;
        role?: string;
        text?: string;
        requestAuth?: unknown;
      }[];
    } = await timeline.json();
    const userRows = body.rows.filter(
      (entry) => entry.kind === "conversation" && entry.role === "user",
    );
    // The seeded earlier message predates the field.
    expect(userRows[0]?.requestAuth).toBeNull();
    const userRow = userRows.find((entry) => entry.text === "typed now");
    expect(userRow?.requestAuth).toEqual({
      kind: "connect-session",
      accountId: "usr_owner",
    });
  });
});
