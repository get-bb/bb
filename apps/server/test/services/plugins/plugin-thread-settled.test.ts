import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TurnLifecycle, MessageLifecycle } from "@get-bb/plugin/lifecycle";
import { definePlugin } from "@get-bb/plugin/server";
import { installServiceEntry } from "../../helpers/service-reader.js";
import { toThreadQueuedMessage } from "../../../src/services/threads/thread-queued-messages.js";
import type { PluginThreadSettledEvent } from "@get-bb/plugin-sdk";
import { moveThreadStatus } from "../../helpers/thread-status.js";
import { textInput } from "../../helpers/prompt-input.js";
import { seedQueuedMessage, seedThreadFixture } from "../../helpers/seed.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../../helpers/test-app.js";

interface Recorded {
  outcome: PluginThreadSettledEvent["outcome"];
  threadId: string;
  entryId: string | null;
}

const globals = globalThis as Record<string, unknown>;

async function installRecorder(harness: TestAppHarness, workDir: string) {
  const rootDir = join(workDir, "bb-plugin-settled-recorder");
  await mkdir(rootDir, { recursive: true });
  await writeFile(
    join(rootDir, "package.json"),
    JSON.stringify({
      name: "bb-plugin-settled-recorder",
      version: "0.1.0",
      bb: {
        name: "Settled recorder",
        description: "Records thread outcomes.",
        branding: { icon: "Zap" },
        server: "./server.ts",
      },
    }),
  );
  await writeFile(
    join(rootDir, "server.ts"),
    `
      export default function plugin(bb: any) {
        bb.events.on("experimental_thread.settled", (event: any) => {
          globalThis.__originalSettled(event);
          (globalThis as any).__settled.push({
            outcome: event.outcome,
            threadId: event.thread.id,
            entryId: event.outcome === "cancelled" ? event.entry.id : null,
          });
        });
      }
    `,
  );
  const entry = await harness.pluginService.installPath(rootDir);
  expect(entry.status).toBe("running");
}

function lifecycleDeps(harness: TestAppHarness) {
  return {
    db: harness.db,
    hub: harness.hub,
    providerRegistry: harness.deps.providerRegistry,
  };
}

const OUTCOME_TRIGGERS: Record<
  PluginThreadSettledEvent["outcome"],
  (
    harness: TestAppHarness,
  ) => Promise<{ threadId: string; entryId: string | null }>
> = {
  async completed(harness) {
    const { thread } = seedThreadFixture(harness, {
      thread: { status: "active" },
    });
    expect(
      moveThreadStatus(lifecycleDeps(harness), {
        move: "run.succeeded",
        threadId: thread.id,
      }).applied,
    ).toBe(true);
    return { threadId: thread.id, entryId: null };
  },
  async failed(harness) {
    const { thread } = seedThreadFixture(harness, {
      thread: { status: "active" },
    });
    expect(
      moveThreadStatus(lifecycleDeps(harness), {
        move: "run.failed",
        threadId: thread.id,
      }).applied,
    ).toBe(true);
    return { threadId: thread.id, entryId: null };
  },
  async cancelled(harness) {
    const { thread } = seedThreadFixture(harness, {
      thread: { status: "idle" },
    });
    const queued = seedQueuedMessage(harness.deps, {
      threadId: thread.id,
      content: textInput("Later"),
      waitingOn: {
        kind: "plugin",
        pluginId: "settled-recorder",
        reason: "Holding for the test",
      },
    });
    const response = await harness.app.request(
      `/api/v1/threads/${thread.id}/queued-messages/${queued.id}`,
      { method: "DELETE" },
    );
    expect(response.status).toBe(200);
    return { threadId: thread.id, entryId: queued.id };
  },
  async archived(harness) {
    const { thread } = seedThreadFixture(harness, {
      thread: { status: "idle" },
    });
    const response = await harness.app.request(
      `/api/v1/threads/${thread.id}/archive-all`,
      { method: "POST" },
    );
    expect(response.status).toBe(200);
    return { threadId: thread.id, entryId: null };
  },
  async deleted(harness) {
    const { thread } = seedThreadFixture(harness, {
      thread: { status: "idle" },
    });
    const response = await harness.app.request(`/api/v1/threads/${thread.id}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ childThreadsConfirmed: true }),
    });
    expect(response.status).toBe(200);
    return { threadId: thread.id, entryId: null };
  },
};

describe("experimental_thread.settled", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete globals.__settled;
  });

  it("keeps row identity, group order, wait and cancellation data on independent event listeners", async () => {
    const observed = vi.fn(),
      original = vi.fn();
    const harness = await createTestAppHarness();
    const plugins = harness.pluginService;
    const workDir = await mkdtemp(join(tmpdir(), "bb-plugin-queue-lifecycle-"));
    globals.__settled = [];
    vi.stubGlobal("__originalSettled", vi.fn());
    try {
      const { thread } = seedThreadFixture(harness);
      const rows = ["one", "two", "three"].map((value) =>
        toThreadQueuedMessage(
          seedQueuedMessage(harness.deps, {
            threadId: thread.id,
            content: textInput(value),
            waitingOn: { kind: "plugin", pluginId: "holder", reason: "wait" },
          }),
        ),
      );
      await installRecorder(harness, workDir);
      const api = plugins.getApi("settled-recorder")!;
      for (const name of [
        "message.queued",
        "message.dispatched",
        "message.cancelled",
      ] as const) {
        api.events.on(name, (value) => {
          original(name, value);
        });
      }
      await installServiceEntry(
        harness,
        "queue-listener",
        definePlugin({
          inject: [MessageLifecycle],
          apply(ctx) {
            expect(ctx).not.toHaveProperty("threads");
            ctx.on("threads/queue/lifecycle/queued", (value) => {
              observed("message.queued", value);
            });
            ctx.on("threads/queue/lifecycle/dispatched", (value) => {
              observed("message.dispatched", value);
            });
            ctx.on("threads/queue/lifecycle/cancelled", (value) => {
              observed("message.cancelled", value);
            });
          },
        }),
      );
      const [first, second, third] = rows;
      if (!first || !second || !third) throw Error("expected three messages");
      const grouped = { ...first, groupWithNext: true };
      const cancelled = {
        ...third,
        waitingOn: { kind: "time" as const },
        sendAt: 12,
      };
      plugins.events.emitMessageQueued(grouped);
      plugins.events.emitMessageQueued(second);
      plugins.events.emitMessageDispatched(grouped);
      plugins.events.emitMessageDispatched(second);
      plugins.events.emitMessageQueued(cancelled);
      plugins.events.emitMessageCancelled(cancelled);
      await vi.waitFor(() => expect(original).toHaveBeenCalledTimes(6));
      expect(observed.mock.calls).toEqual(original.mock.calls);
      expect(
        observed.mock.calls.map(([name, { entry }]) => [name, entry]),
      ).toEqual([
        ["message.queued", grouped],
        ["message.queued", second],
        ["message.dispatched", grouped],
        ["message.dispatched", second],
        ["message.queued", cancelled],
        ["message.cancelled", cancelled],
      ]);
    } finally {
      await plugins.stop();
      await rm(workDir, { recursive: true, force: true });
      await harness.cleanup();
    }
  });
  it.each(Object.entries(OUTCOME_TRIGGERS))(
    "reports a thread that ends as %s through core's own path",
    async (outcome, trigger) => {
      const recorded: Recorded[] = [];
      globals.__settled = recorded;
      const harness = await createTestAppHarness();
      const workDir = await mkdtemp(join(tmpdir(), "bb-plugin-settled-"));
      try {
        const original = vi.fn();
        const received = vi.fn();
        vi.stubGlobal("__originalSettled", original);
        await installServiceEntry(
          harness,
          "ended",
          definePlugin({
            inject: [TurnLifecycle],
            apply(ctx) {
              ctx.on("threads/turns/settled", (event) => {
                received(event);
              });
            },
          }),
        );
        await installRecorder(harness, workDir);
        const { threadId, entryId } = await trigger(harness);
        await vi.waitFor(() =>
          expect(recorded).toEqual([{ outcome, threadId, entryId }]),
        );
        expect(received).toHaveBeenCalledOnce();
        expect(received.mock.calls).toEqual(original.mock.calls);
      } finally {
        await harness.pluginService.stop();
        await rm(workDir, { recursive: true, force: true });
        await harness.cleanup();
      }
    },
  );
});
