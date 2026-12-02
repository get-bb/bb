import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BRIDGE_JSON_RPC_ERRORS } from "@get-bb/plugin-sdk/provider-bridge";
import { handleLine } from "./bridge.js";
import { PI_BRIDGE_ARGS_ENV, PI_BRIDGE_COMMAND_ENV } from "./rpc-child.js";
import {
  FULL_PERMISSION_OPTIONS,
  type FakePiBridgeHarness,
  startFakePiBridge,
} from "./test-support.js";

let harness: FakePiBridgeHarness;
let nextId = 1000;

beforeEach(async () => {
  harness = await startFakePiBridge({
    prefix: "bb-pi-round2-",
    initialize: true,
    processLog: true,
  });
});

afterEach(async () => {
  await harness.teardown();
});

function providerThreadIdFor(threadId: string): string {
  const identity = [...harness.messages]
    .reverse()
    .find(
      (message) =>
        message.method === "thread/identity" &&
        (message.params as { threadId?: unknown }).threadId === threadId,
    );
  const providerThreadId = (identity?.params as { providerThreadId?: unknown })
    .providerThreadId;
  expect(typeof providerThreadId).toBe("string");
  if (typeof providerThreadId !== "string")
    throw new Error("missing provider thread identity");
  return providerThreadId;
}

function turnStart(
  threadId: string,
  text: string,
  clientRequestId: string,
): void {
  handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: (nextId += 1),
      method: "turn/start",
      params: {
        threadId,
        providerThreadId: providerThreadIdFor(threadId),
        clientRequestId,
        input: [{ type: "text", text, mentions: [] }],
        options: FULL_PERMISSION_OPTIONS,
      },
    }),
  );
}

it("a child that dies mid-run does not take the bridge down: the next write is answered, not thrown", async () => {
  const threadId = "thr_r2_epipe";
  expect((await harness.startThread(threadId)).result).toMatchObject({
    providerThreadId: expect.stringMatching(/^pi_/u),
  });
  turnStart(threadId, "/die", "creq_ab23456789");
  await harness.waitForDelta(
    threadId,
    (d) => d.kind === "turn.boundary" && d.status === "failed",
  );
  const steer = await harness.request((nextId += 1), "turn/steer", {
    threadId,
    providerThreadId: providerThreadIdFor(threadId),
    expectedTurnId: "turn-1",
    clientRequestId: "creq_cd23456789",
    input: [{ type: "text", text: "still there?", mentions: [] }],
    options: FULL_PERMISSION_OPTIONS,
  });
  expect(steer.error).toMatchObject({
    message: expect.stringMatching(/No active Pi session|pi exited/u),
  });
  const nextStarted = await harness.startThread("thr_r2_epipe_next");
  expect(nextStarted.result).toMatchObject({
    providerThreadId: expect.stringMatching(/^pi_[0-9a-f-]{36}$/u),
  });
}, 90_000);

it("after pi dies, a steer is rejected as stale and the next turn runs in a rebuilt session", async () => {
  const threadId = "thr_r2_restore";
  await harness.startThread(threadId);
  turnStart(threadId, "/die", "creq_ab23456789");
  await harness.waitForDelta(
    threadId,
    (d) => d.kind === "turn.boundary" && d.status === "failed",
  );
  const steer = await harness.request((nextId += 1), "turn/steer", {
    threadId,
    providerThreadId: providerThreadIdFor(threadId),
    expectedTurnId: "turn-1",
    clientRequestId: "creq_cd23456789",
    input: [{ type: "text", text: "still there?", mentions: [] }],
    options: FULL_PERMISSION_OPTIONS,
  });
  expect(steer.error).toMatchObject({
    code: BRIDGE_JSON_RPC_ERRORS.NO_ACTIVE_TURN,
    data: { recovery: { kind: "staleTurn" } },
  });
  const providerThreadId = providerThreadIdFor(threadId);
  const next = await harness.request((nextId += 1), "turn/start", {
    threadId,
    providerThreadId,
    clientRequestId: "creq_ef23456789",
    input: [{ type: "text", text: "hello again", mentions: [] }],
    options: FULL_PERMISSION_OPTIONS,
  });
  expect(next.error).toBeUndefined();
  await harness.waitForDelta(
    threadId,
    (d) =>
      d.kind === "input.accepted" && d.clientRequestId === "creq_ef23456789",
  );
  expect(providerThreadIdFor(threadId)).toBe(providerThreadId);
}, 90_000);

function sessionReplacedFor(threadId: string): Record<string, unknown>[] {
  return harness.messages
    .filter(
      (message) =>
        message.method === "session/replaced" &&
        (message.params as { threadId?: unknown }).threadId === threadId,
    )
    .map((message) => message.params as Record<string, unknown>);
}

async function killPiThenStartTurn(
  threadId: string,
  damage: (sessionFile: string) => void,
): Promise<{ error: unknown; originalProviderThreadId: string }> {
  await harness.startThread(threadId);
  const providerThreadId = providerThreadIdFor(threadId);
  turnStart(threadId, "/die", "creq_ab23456789");
  await harness.waitForDelta(
    threadId,
    (d) => d.kind === "turn.boundary" && d.status === "failed",
  );
  damage(join(harness.sessionDir, `${providerThreadId}.jsonl`));
  const next = await harness.request((nextId += 1), "turn/start", {
    threadId,
    providerThreadId,
    clientRequestId: "creq_ef23456789",
    input: [{ type: "text", text: "hello again", mentions: [] }],
    options: FULL_PERMISSION_OPTIONS,
  });
  await harness.waitForDelta(
    threadId,
    (d) =>
      d.kind === "input.accepted" && d.clientRequestId === "creq_ef23456789",
  );
  return { error: next.error, originalProviderThreadId: providerThreadId };
}

it("after pi dies with its session file gone, the next turn runs and says the earlier context is lost", async () => {
  const threadId = "thr_r2_missing_session";
  const next = await killPiThenStartTurn(threadId, (file) => rmSync(file));
  expect(next.error).toBeUndefined();
  expect(providerThreadIdFor(threadId)).toBe(next.originalProviderThreadId);
  expect(sessionReplacedFor(threadId).at(-1)).toMatchObject({
    contextLost: true,
  });
}, 90_000);

it("after pi dies with a corrupt session file, the next turn runs in a new session that says the earlier context is lost", async () => {
  const threadId = "thr_r2_corrupt_session";
  const next = await killPiThenStartTurn(threadId, (file) =>
    writeFileSync(file, "not a pi session\n"),
  );
  expect(next.error).toBeUndefined();
  expect(sessionReplacedFor(threadId).at(-1)).toMatchObject({
    contextLost: true,
    reason: expect.stringMatching(/not a valid pi session/u),
  });
  expect(providerThreadIdFor(threadId)).not.toBe(next.originalProviderThreadId);
}, 90_000);

it("after pi dies, a failed restart keeps the session, and the next turn resumes it", async () => {
  const threadId = "thr_r2_failed_restart";
  await harness.startThread(threadId);
  const providerThreadId = providerThreadIdFor(threadId);
  turnStart(threadId, "/die", "creq_ab23456789");
  await harness.waitForDelta(
    threadId,
    (d) => d.kind === "turn.boundary" && d.status === "failed",
  );
  const failNextStartFile = join(harness.workspaceDir, "fail-next-pi-start");
  vi.stubEnv("FAKE_PI_FAIL_NEXT_START_FILE", failNextStartFile);
  writeFileSync(failNextStartFile, "");
  const failed = await harness.request((nextId += 1), "turn/start", {
    threadId,
    providerThreadId,
    clientRequestId: "creq_cd23456789",
    input: [{ type: "text", text: "hello again", mentions: [] }],
    options: FULL_PERMISSION_OPTIONS,
  });
  expect(failed.error).toBeDefined();
  expect(sessionReplacedFor(threadId)).toEqual([]);
  expect(providerThreadIdFor(threadId)).toBe(providerThreadId);

  const next = await harness.request((nextId += 1), "turn/start", {
    threadId,
    providerThreadId,
    clientRequestId: "creq_ef23456789",
    input: [{ type: "text", text: "hello once more", mentions: [] }],
    options: FULL_PERMISSION_OPTIONS,
  });
  expect(next.error).toBeUndefined();
  await harness.waitForDelta(
    threadId,
    (d) =>
      d.kind === "input.accepted" && d.clientRequestId === "creq_ef23456789",
  );
  expect(providerThreadIdFor(threadId)).toBe(providerThreadId);
  expect(sessionReplacedFor(threadId).at(-1)).toMatchObject({
    contextLost: false,
  });
}, 90_000);

it("a missing executable fails thread/start fast with the spawn error", async () => {
  vi.stubEnv(PI_BRIDGE_COMMAND_ENV, join(harness.workspaceDir, "no-such-pi"));
  vi.stubEnv(PI_BRIDGE_ARGS_ENV, "[]");
  const startedAt = Date.now();
  const response = await harness.startThread("thr_r2_enoent");
  expect(Date.now() - startedAt).toBeLessThan(5_000);
  expect(response.error).toMatchObject({
    message: expect.stringMatching(/ENOENT/u),
  });
}, 90_000);

it("refuses a manual compaction while pi reports a run still streaming", async () => {
  vi.stubEnv("FAKE_PI_STREAMING_AFTER_END", "1");
  const threadId = "thr_r2_compact";
  await harness.startThread(threadId);
  turnStart(threadId, "/hold", "creq_ab23456789");
  await harness.waitForDelta(threadId, (d) => d.kind === "turn.open");
  await harness.request((nextId += 1), "turn/steer", {
    threadId,
    providerThreadId: providerThreadIdFor(threadId),
    expectedTurnId: "turn-1",
    clientRequestId: "creq_cd23456789",
    input: [{ type: "text", text: "go", mentions: [] }],
    options: FULL_PERMISSION_OPTIONS,
  });
  await harness.waitForDelta(threadId, (d) => d.kind === "turn.boundary");
  const before = harness.deltasOf(threadId).length;
  handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: (nextId += 1),
      method: "turn/start",
      params: {
        threadId,
        providerThreadId: providerThreadIdFor(threadId),
        clientRequestId: "creq_ef23456789",
        input: [
          {
            type: "text",
            text: "/compact",
            mentions: [
              {
                start: 0,
                end: 8,
                resource: {
                  kind: "command",
                  trigger: "/",
                  name: "compact",
                  source: "command",
                  origin: "builtin",
                  label: "compact",
                  argumentHint: null,
                },
              },
            ],
          },
        ],
        options: FULL_PERMISSION_OPTIONS,
      },
    }),
  );
  await harness.waitForDelta(
    threadId,
    (d) => d.kind === "turn.boundary",
    before,
  );
  const boundary = harness
    .deltasOf(threadId)
    .slice(before)
    .find((d) => d.kind === "turn.boundary");
  expect(boundary).toMatchObject({
    status: "failed",
    error: {
      message: expect.stringContaining(
        "Cannot compact context while Pi is processing a turn",
      ),
    },
  });
  expect(
    harness
      .deltasOf(threadId)
      .slice(before)
      .some((d) => d.kind === "item.open"),
  ).toBe(false);
}, 90_000);

it("a steer consumed by the run is reported accepted and named in the reply", async () => {
  const threadId = "thr_r2_steer_ok";
  const filePath = join(harness.workspaceDir, "notes.md");
  await harness.startThread(threadId);
  turnStart(threadId, "/hold", "creq_ab23456789");
  await harness.waitForDelta(threadId, (d) => d.kind === "turn.open");
  const steer = await harness.request((nextId += 1), "turn/steer", {
    threadId,
    providerThreadId: providerThreadIdFor(threadId),
    expectedTurnId: "turn-1",
    clientRequestId: "creq_cd23456789",
    input: [
      { type: "text", text: "take the left path", mentions: [] },
      { type: "localFile", path: filePath },
    ],
    options: FULL_PERMISSION_OPTIONS,
  });
  expect(steer.result).toMatchObject({ threadId });
  await harness.waitForDelta(threadId, (d) => d.kind === "turn.boundary");
  expect(
    harness
      .deltasOf(threadId)
      .some(
        (d) =>
          d.kind === "input.accepted" &&
          d.clientRequestId === "creq_cd23456789",
      ),
  ).toBe(true);
  expect(
    harness
      .deltasOf(threadId)
      .some(
        (d) =>
          d.kind === "item.textDelta" &&
          String(d.text).includes(
            `Steered: take the left path\n[Attached file: ${filePath}]`,
          ),
      ),
  ).toBe(true);
  expect(harness.messages.some((m) => m.method === "error")).toBe(false);
}, 90_000);

it("a steer's ack precedes the event pi wrote in the same chunk as the prompt response", async () => {
  vi.stubEnv("FAKE_PI_BATCH_STEER_REPLY", "1");
  const threadId = "thr_r2_steer_batch";
  await harness.startThread(threadId);
  turnStart(threadId, "/hold", "creq_ab23456789");
  await harness.waitForDelta(threadId, (d) => d.kind === "turn.open");
  const steer = await harness.request((nextId += 1), "turn/steer", {
    threadId,
    providerThreadId: providerThreadIdFor(threadId),
    expectedTurnId: "turn-1",
    clientRequestId: "creq_cd23456789",
    input: [{ type: "text", text: "take the left path", mentions: [] }],
    options: FULL_PERMISSION_OPTIONS,
  });
  expect(steer.result).toMatchObject({ threadId });
  await harness.waitForDelta(threadId, (d) => d.kind === "turn.boundary");
  const deltas = harness.deltasOf(threadId);
  const queued = deltas.findIndex(
    (d) => queueUpdateSteering(d)?.includes("take the left path") === true,
  );
  const accepted = deltas.findIndex(
    (d) =>
      d.kind === "input.accepted" && d.clientRequestId === "creq_cd23456789",
  );
  const consumed = deltas.findIndex(
    (d, index) => index > queued && queueUpdateSteering(d)?.length === 0,
  );
  expect(queued).toBeGreaterThan(-1);
  expect(accepted).toBeGreaterThan(queued);
  expect(consumed).toBeGreaterThan(accepted);
}, 90_000);

function queueUpdateSteering(delta: Record<string, unknown>): unknown[] | null {
  if (delta.kind !== "unhandled") return null;
  const raw = delta.raw as
    | { params?: { message?: { type?: unknown; steering?: unknown } } }
    | undefined;
  const message = raw?.params?.message;
  if (message?.type !== "queue_update" || !Array.isArray(message.steering))
    return null;
  return message.steering;
}

it("a steer still queued when the run ends is reported dropped through the delivery barrier, not a timer", async () => {
  vi.stubEnv("FAKE_PI_DROP_STEER_AT_END", "1");
  const threadId = "thr_r2_steer_drop";
  await harness.startThread(threadId);
  turnStart(threadId, "/hold", "creq_ab23456789");
  await harness.waitForDelta(threadId, (d) => d.kind === "turn.open");
  handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: (nextId += 1),
      method: "turn/steer",
      params: {
        threadId,
        providerThreadId: providerThreadIdFor(threadId),
        expectedTurnId: "turn-1",
        clientRequestId: "creq_cd23456789",
        input: [{ type: "text", text: "never consumed", mentions: [] }],
        options: FULL_PERMISSION_OPTIONS,
      },
    }),
  );
  await harness.waitForDelta(threadId, (d) => d.kind === "turn.boundary");
  const deadline = Date.now() + 10_000;
  while (
    Date.now() < deadline &&
    !harness.messages.some((m) => m.method === "error")
  ) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const error = harness.messages.find((m) => m.method === "error");
  expect(error?.params).toMatchObject({
    threadId,
    message: expect.stringContaining("Pi turn ended before steer was consumed"),
  });
  expect(
    harness
      .deltasOf(threadId)
      .some(
        (d) =>
          d.kind === "item.textDelta" && String(d.text).includes("Steered:"),
      ),
  ).toBe(false);
}, 90_000);

it("recovers from one transient login miss by respawning", async () => {
  const catalog = await harness.request((nextId += 1), "model/list", {
    envVars: {},
    cwd: harness.workspaceDir,
  });
  expect(catalog.error).toBeUndefined();
  const catalogPids = new Set(harness.readProcessLog().spawned);
  vi.stubEnv(
    "FAKE_PI_SPAWN_COUNTER_FILE",
    join(harness.workspaceDir, "spawns"),
  );
  vi.stubEnv("FAKE_PI_NO_MODELS_FIRST_SPAWN", "1");
  const threadId = "thr_r2_mismatch";
  const response = await harness.startThread(threadId, {
    options: { ...FULL_PERMISSION_OPTIONS, model: "fake-provider/fake-mini" },
  });
  expect(response.result).toMatchObject({
    providerThreadId: expect.stringMatching(/^pi_/u),
  });
  const spawned = harness
    .readProcessLog()
    .spawned.filter((pid) => !catalogPids.has(pid));
  expect(spawned).toHaveLength(2);
  const deadline = Date.now() + 10_000;
  while (
    Date.now() < deadline &&
    !spawned
      .slice(0, 1)
      .every((pid) => harness.readProcessLog().exited.includes(pid))
  ) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  expect(harness.readProcessLog().exited).toContain(spawned[0]);
  expect(harness.messages.some((m) => m.method === "error")).toBe(false);
  expect(harness.messages.some((m) => m.method === "session/ended")).toBe(
    false,
  );
}, 90_000);

it("a child whose extension never reports ready is a construction error, not a hung tool call", async () => {
  vi.stubEnv("FAKE_PI_NO_SESSION_START", "1");
  vi.stubEnv("BB_PI_BRIDGE_READINESS_TIMEOUT_MS", "1500");
  const response = await harness.startThread("thr_r2_noready");
  expect(response.error).toMatchObject({
    message: expect.stringContaining("did not report ready"),
  });
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const log = harness.readProcessLog();
    if (
      log.spawned.length > 0 &&
      log.spawned.every((pid) => log.exited.includes(pid))
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const log = harness.readProcessLog();
  expect(log.spawned.every((pid) => log.exited.includes(pid))).toBe(true);
}, 60_000);

it("evicts an idle catalog child", async () => {
  vi.stubEnv("BB_PI_CATALOG_IDLE_MS", "300");
  const models = await harness.request((nextId += 1), "model/list", {
    envVars: {},
    cwd: harness.workspaceDir,
  });
  expect(models.error, JSON.stringify(models)).toBeUndefined();
  expect(models.result).toMatchObject({ models: expect.any(Array) });
  const { spawned } = harness.readProcessLog();
  expect(spawned).toHaveLength(1);
  const deadline = Date.now() + 10_000;
  while (
    Date.now() < deadline &&
    !harness.readProcessLog().exited.includes(spawned[0]!)
  ) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  expect(harness.readProcessLog().exited).toContain(spawned[0]);
  await harness.request((nextId += 1), "model/list", {
    envVars: {},
    cwd: harness.workspaceDir,
  });
  expect(harness.readProcessLog().spawned).toHaveLength(2);
}, 90_000);

it("reports a bash call's cwd as the thread's working directory, never an empty string", async () => {
  const threadId = "thr-bash-cwd";
  await harness.startThread(threadId);
  turnStart(threadId, '/tool bash {"command":"ls"}', "creq_cwd2345678");
  await harness.waitForDelta(threadId, (d) => d.kind === "item.close");
  const opened = harness.deltasOf(threadId).find((d) => d.kind === "item.open");
  expect(opened?.item).toMatchObject({
    type: "command",
    command: "ls",
    cwd: harness.workspaceDir,
  });
  expect(JSON.stringify(harness.deltasOf(threadId))).not.toContain('"cwd":""');
}, 90_000);

it("after an idle pi child exits cleanly (extension shutdown), the next turn runs in a rebuilt session", async () => {
  const threadId = "thr_r2_idle_shutdown";
  await harness.startThread(threadId);
  const providerThreadId = providerThreadIdFor(threadId);
  const first = await harness.request((nextId += 1), "turn/start", {
    threadId,
    providerThreadId,
    clientRequestId: "creq_ab23456789",
    input: [{ type: "text", text: "hello", mentions: [] }],
    options: FULL_PERMISSION_OPTIONS,
  });
  expect(first.error).toBeUndefined();
  const firstBoundary = await harness.waitForTurnBoundary(threadId);
  const [pid] = harness.runningChildPids();
  expect(pid).toBeDefined();
  process.kill(pid!, "SIGTERM");
  await harness.waitFor(
    () => harness.readProcessLog().exited.includes(pid!),
    "idle child exit",
  );
  await harness.waitForMessage(
    (message) =>
      message.method === "error" &&
      (message.params as { threadId?: unknown }).threadId === threadId,
    "session exit error",
  );
  const next = await harness.request((nextId += 1), "turn/start", {
    threadId,
    providerThreadId,
    clientRequestId: "creq_cd23456789",
    input: [{ type: "text", text: "after shutdown", mentions: [] }],
    options: FULL_PERMISSION_OPTIONS,
  });
  expect(next.error).toBeUndefined();
  await harness.waitForTurnBoundary(threadId, firstBoundary);
  expect(providerThreadIdFor(threadId)).toBe(providerThreadId);
}, 90_000);

it("after pi receives SIGTERM during a tool call, the next turn runs in a rebuilt session", async () => {
  const threadId = "thr_r2_sigterm_tool";
  await harness.startThread(threadId, {
    dynamicTools: [
      {
        name: "bb_echo",
        description: "echo",
        inputSchema: {
          type: "object",
          properties: { text: { type: "string" } },
        },
      },
    ],
  });
  const providerThreadId = providerThreadIdFor(threadId);
  turnStart(threadId, '/tool bb_echo {"text":"hi"}', "creq_ab23456789");
  await harness.waitForMessage(
    (message) =>
      message.method === "item/tool/call" &&
      (message.params as { threadId?: unknown }).threadId === threadId,
    "forwarded item/tool/call",
  );
  const [pid] = harness.runningChildPids();
  expect(pid).toBeDefined();
  process.kill(pid!, "SIGTERM");
  const failedBoundary = await harness.waitForTurnBoundary(threadId);
  const next = await harness.request((nextId += 1), "turn/start", {
    threadId,
    providerThreadId,
    clientRequestId: "creq_cd23456789",
    input: [{ type: "text", text: "after sigterm", mentions: [] }],
    options: FULL_PERMISSION_OPTIONS,
  });
  expect(next.error).toBeUndefined();
  await harness.waitForTurnBoundary(threadId, failedBoundary);
  expect(providerThreadIdFor(threadId)).toBe(providerThreadId);
}, 90_000);
