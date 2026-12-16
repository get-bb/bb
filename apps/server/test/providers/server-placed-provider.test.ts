import {
  ServerProviders,
  type ServerBridgeHost,
} from "@get-bb/plugin/server-providers";
import { Agents } from "@get-bb/plugin/agents";
import { definePlugin } from "@get-bb/plugin/server";
import {
  createBridge,
  echoProvider,
} from "../fixtures/plugins/bb-plugin-echo-server/server.js";
import { installServiceEntry } from "../helpers/service-reader.js";
import * as v from "valibot";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { environments, getThread as readThread, hosts } from "@bb/db";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import { acceptedAt, requestOf, sendAs } from "../helpers/steer.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  api,
  completedTurns,
  contextClears,
  createServerPlacedThread,
  getThread,
  send,
  sendClearCommand,
  storedRows,
  storedTypes,
  waitFor,
  waitForStatus,
  waitForTimeline,
} from "../helpers/server-placed.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const PLUGIN_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../fixtures/plugins/bb-plugin-echo-server",
);
const PROVIDER_ID = "echo-server-placed";

interface BridgeLogEntry {
  call: string;
  threadId: string;
  detail?: unknown;
}

function bridgeLog(): BridgeLogEntry[] {
  const globals = globalThis as { __echoServerBridgeLog?: BridgeLogEntry[] };
  globals.__echoServerBridgeLog ??= [];
  return globals.__echoServerBridgeLog;
}

function bridgeCalls(threadId: string): string[] {
  return bridgeLog()
    .filter((entry) => entry.threadId === threadId)
    .map((entry) => entry.call);
}

function createThread(harness: TestAppHarness, prompt: string) {
  return createServerPlacedThread(harness, PROVIDER_ID, prompt);
}

async function installNative(harness: TestAppHarness) {
  await installServiceEntry(
    harness,
    "echo-server",
    definePlugin({
      inject: [ServerProviders, Agents],
      apply(ctx) {
        expect(ctx).not.toHaveProperty("providersHost");
        ctx.agents.tool({
          name: "echo_server_stamp",
          description: "Stamp a piece of text",
          input: v.strictObject({ text: v.string() }),
          execute: ({ text }) => "stamped: " + text,
        });
        ctx.providersServer.register({ ...echoProvider, bridge: createBridge });
      },
    }),
  );
  const current = harness.deps.providerRegistry.get(PROVIDER_ID)!;
  expect(current.placement).toBe("server");
  expect(current.serverBridge).not.toBeNull();
}
it("never binds a rejected bridge, retires the original once and gates both sides when a generation changes", async () => {
  const harness = await createTestAppHarness({
    seedFirstPartyProviders: false,
  });
  const disposed = vi.fn();
  let finish!: () => void;
  const catalog = vi.fn(
    () =>
      new Promise<{ models: [] }>((resolve) => {
        finish = () => resolve({ models: [] });
      }),
  );
  const hosts: ServerBridgeHost[] = [];
  let mode = "ok";
  try {
    const { providerRegistry } = harness.deps;
    const service = harness.pluginService;
    const pluginId = "fixture-lease";
    await installServiceEntry(
      harness,
      pluginId,
      definePlugin({
        inject: [ServerProviders],
        apply(ctx) {
          expect(() =>
            ctx.providersServer.register({
              ...echoProvider,
              bridge: createBridge,
              ...{ env: { passthrough: [] } },
            }),
          ).toThrow(/Unexpected server provider field/);
          expect(() =>
            ctx.providersServer.register({
              ...echoProvider,
              bridge: () => ({}) as never,
            }),
          ).toThrow(/Expected a bridge method/);
          ctx.providersServer.register({
            ...echoProvider,
            bridge(host) {
              const index = hosts.push(host);
              expect(() => host.modelsChanged()).toThrow(/not active/);
              if (mode === "broken") throw Error("invalid bridge");
              return {
                ...createBridge(host),
                listModels: catalog,
                dispose() {
                  disposed(index);
                },
              };
            },
          });
          if (mode === "refuse") throw Error("draft rollback");
        },
      }),
    );
    const original = providerRegistry.get(PROVIDER_ID)!;
    expect(original.placement).toBe("server");
    expect(() => hosts[0]!.modelsChanged()).not.toThrow();
    mode = "broken";
    expect(await service.reload(pluginId)).toMatchObject({
      ok: false,
      error: expect.stringContaining("invalid bridge"),
    });
    expect(providerRegistry.get(PROVIDER_ID)).toBe(original);
    mode = "refuse";
    expect(await service.reload(pluginId)).toMatchObject({
      ok: false,
      error: expect.stringContaining("draft rollback"),
    });
    expect(disposed.mock.calls).toEqual([[3]]);
    expect(() => hosts[2]!.modelsChanged()).toThrow();
    expect(() => hosts[0]!.modelsChanged()).not.toThrow();
    const prior = original.serverBridge!;
    const pending = prior.listModels();
    expect(catalog).toHaveBeenCalledTimes(1);
    mode = "ok";
    expect(await service.reload(pluginId)).toMatchObject({ ok: true });
    expect(providerRegistry.get(PROVIDER_ID)).not.toBe(original);
    finish();
    await expect(pending).rejects.toThrow();
    await expect(prior.listModels()).rejects.toThrow();
    expect(catalog).toHaveBeenCalledTimes(1);
    expect(disposed.mock.calls).toEqual([[3], [1]]);
    expect(() => hosts[0]!.modelsChanged()).toThrow();
    expect(() => hosts[3]!.modelsChanged()).not.toThrow();
    await service.setEnabled(pluginId, false);
    expect(disposed.mock.calls).toEqual([[3], [1], [4]]);
    expect(() => hosts[3]!.modelsChanged()).toThrow();
    expect(providerRegistry.get(PROVIDER_ID)).toBeNull();
  } finally {
    vi.unstubAllGlobals();
    await harness.cleanup();
  }
});
it("delivers one steer to the running server session without starting another turn", async () => {
  const harness = await createTestAppHarness({
    seedFirstPartyProviders: false,
  });
  const steer = vi.fn();
  try {
    await installServiceEntry(
      harness,
      "steerable-echo",
      definePlugin({
        inject: [ServerProviders],
        apply(ctx) {
          ctx.providersServer.register({
            ...echoProvider,
            bridge(host) {
              return {
                ...createBridge(host),
                turnSteer(params) {
                  steer(params);
                  host.emit(params.threadId, [
                    {
                      kind: "input.accepted",
                      clientRequestId: params.clientRequestId,
                    },
                  ]);
                  return Promise.resolve();
                },
              };
            },
          });
        },
      }),
    );
    const { id } = await createThread(harness, "slow reply");
    await waitForTimeline(harness, id, "working on: slow reply");
    const turnId = storedRows(harness, id).find(
      (row) => row.type === "turn/started",
    )?.turnId;
    expect(turnId).toBeTruthy();
    expect(await sendAs(harness, id, "steer", "look again")).toMatchObject({
      delivery: "sent",
    });
    const request = requestOf(storedRows(harness, id), "look again");
    expect(steer).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        threadId: id,
        clientRequestId: request.data.requestId,
        expectedTurnId: turnId,
      }),
    );
    await waitFor(
      "the steer receipt",
      () =>
        acceptedAt(storedRows(harness, id), request.data.requestId).length ===
        1,
    );
    await api(harness, "POST", "/threads/" + id + "/stop");
    await waitForStatus(harness, id, "idle");
    const rows = storedRows(harness, id);
    expect(rows.filter((row) => row.type === "turn/started")).toHaveLength(1);
    expect(acceptedAt(rows, request.data.requestId)).toHaveLength(1);
    expect(completedTurns(harness, id)).toEqual(["interrupted"]);
  } finally {
    vi.unstubAllGlobals();
    await harness.cleanup();
  }
});
async function installEchoServer(harness: TestAppHarness): Promise<void> {
  const entry = await harness.pluginService.installPath(PLUGIN_ROOT);
  expect(entry.statusDetail ?? entry.status).toBe("running");
  const registration = harness.deps.providerRegistry.get(PROVIDER_ID);
  expect(registration?.placement).toBe("server");
  expect(registration?.serverBridge).not.toBeNull();
}

describe.each(["V1", "service"])("server bridge: %s", (kind) => {
  let harness: TestAppHarness;

  beforeEach(async () => {
    bridgeLog().length = 0;
    harness = await createTestAppHarness({ seedFirstPartyProviders: false });
    if (kind === "service") await installNative(harness);
    else await installEchoServer(harness);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await harness.cleanup();
    expect(harness.db.select().from(hosts).all()).toEqual([]);
    expect(harness.db.select().from(environments).all()).toEqual([]);
  });

  it("D2: a server-placed provider supplies its own model list with no machine, its default is the model of a thread that names none, and ProviderInfo says where it runs", async () => {
    const globals = globalThis as {
      __echoServerModels?: readonly string[] | "broken";
      __echoServerSelectedOnlyModels?: readonly string[];
    };
    interface Options {
      providers: { id: string; placement?: string }[];
      models: { model: string; isDefault: boolean }[];
      selectedOnlyModels: { model: string; isDefault: boolean }[];
      modelLoadError: { code: string; detail: string | null } | null;
    }
    const options = () =>
      api<Options>(
        harness,
        "GET",
        `/system/execution-options?providerId=${PROVIDER_ID}`,
      );
    const modelAsked = (threadId: string) =>
      storedRows(harness, threadId)
        .filter((row) => row.type === "client/turn/requested")
        .map((row) => (row.data.execution as { model?: string }).model);
    try {
      const declared = await options();
      expect(declared.modelLoadError).toBeNull();
      expect(declared.models.map((model) => model.model)).toEqual([
        "echo-server-1",
      ]);
      expect(
        declared.providers.find((provider) => provider.id === PROVIDER_ID)
          ?.placement,
      ).toBe("server");

      globals.__echoServerModels = ["first", "second-default", "third"];
      globals.__echoServerSelectedOnlyModels = ["dated-20251001"];
      const offered = await options();
      expect(
        offered.models.map((model) => [model.model, model.isDefault]),
      ).toEqual([
        ["first", false],
        ["second-default", true],
        ["third", false],
      ]);
      expect(offered.selectedOnlyModels.map((model) => model.model)).toEqual([
        "dated-20251001",
      ]);
      for (const model of [...offered.models, ...offered.selectedOnlyModels]) {
        expect(model).toMatchObject({
          routeProviderId: "echo-route",
          routeProviderLabel: "Echo Route",
        });
      }
      const unnamed = await createThread(harness, "which model am I");
      await waitForTimeline(harness, unnamed.id, "echo: which model am I");
      expect(modelAsked(unnamed.id)).toEqual(["second-default"]);

      globals.__echoServerModels = ["only", "other"];
      expect(
        (await options()).models.map((model) => [model.model, model.isDefault]),
      ).toEqual([
        ["only", true],
        ["other", false],
      ]);
      const named = await createServerPlacedThread(
        harness,
        PROVIDER_ID,
        "a model nobody listed",
        { model: "unlisted" },
      );
      await waitForTimeline(harness, named.id, "echo: a model nobody listed");
      expect(modelAsked(named.id)).toEqual(["unlisted"]);

      globals.__echoServerModels = [];
      expect(await options()).toMatchObject({
        models: [],
        modelLoadError: null,
      });

      globals.__echoServerModels = "broken";
      expect(await options()).toMatchObject({
        models: [],
        modelLoadError: {
          code: "failed",
          detail: "the model list is broken today",
        },
      });
    } finally {
      delete globals.__echoServerModels;
      delete globals.__echoServerSelectedOnlyModels;
    }
  });

  it("D2b: a server-placed provider's models carry the session options it offers, and the choices made at creation reach its bridge", async () => {
    const globals = globalThis as {
      __echoServerModels?: readonly string[];
      __echoServerModelOptions?: readonly unknown[];
    };
    const account = {
      id: "account:echo",
      label: "Echo account",
      type: "select",
      value: "home",
      values: [
        {
          id: "home",
          label: "Home",
          description: "The account new threads use",
        },
        { id: "work", label: "Work" },
      ],
    };
    const options = () =>
      api<{ models: { model: string; sessionOptions?: unknown[] }[] }>(
        harness,
        "GET",
        `/system/execution-options?providerId=${PROVIDER_ID}`,
      );
    try {
      globals.__echoServerModels = ["first-default"];
      globals.__echoServerModelOptions = [account];
      expect((await options()).models).toMatchObject([
        { model: "first-default", sessionOptions: [account] },
      ]);

      const thread = await createServerPlacedThread(
        harness,
        PROVIDER_ID,
        "on the work account",
        { sessionOptions: { "account:echo": "work" } },
      );
      await waitForTimeline(harness, thread.id, "echo: on the work account");
      expect(
        bridgeLog().find(
          (entry) =>
            entry.threadId === thread.id && entry.call === "threadStart",
        )?.detail,
      ).toMatchObject({ sessionOptions: { "account:echo": "work" } });

      globals.__echoServerModelOptions = [
        { id: "account:echo", type: "select" },
      ];
      expect((await options()).models).toEqual([
        expect.not.objectContaining({ sessionOptions: expect.anything() }),
      ]);
    } finally {
      delete globals.__echoServerModels;
      delete globals.__echoServerModelOptions;
    }
  });

  it("A1+A2: a thread with no environment streams a reply and takes a second turn", async () => {
    const thread = await createThread(harness, "hello server");
    expect(thread).toMatchObject({
      environmentId: null,
      projectId: PERSONAL_PROJECT_ID,
      providerId: PROVIDER_ID,
    });

    await waitForTimeline(harness, thread.id, "echo: hello server");
    await waitForStatus(harness, thread.id, "idle");
    const firstTurnTypes = storedTypes(harness, thread.id);
    expect(firstTurnTypes).toEqual(
      expect.arrayContaining([
        "client/turn/requested",
        "thread/identity",
        "turn/input/accepted",
        "turn/started",
        "item/started",
        "item/agentMessage/delta",
        "item/completed",
        "turn/completed",
      ]),
    );
    expect(
      firstTurnTypes.filter((type) => type === "item/agentMessage/delta")
        .length,
    ).toBeGreaterThanOrEqual(2);
    expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
    expect(bridgeCalls(thread.id)).toEqual(["threadStart", "turnStart"]);

    await expect(
      send(harness, thread.id, "second message"),
    ).resolves.toMatchObject({ delivery: "sent" });
    await waitForTimeline(harness, thread.id, "echo: second message");
    await waitForStatus(harness, thread.id, "idle");
    expect(completedTurns(harness, thread.id)).toEqual([
      "completed",
      "completed",
    ]);
    expect(bridgeCalls(thread.id)).toEqual([
      "threadStart",
      "turnStart",
      "turnStart",
    ]);
    expect(await getThread(harness, thread.id)).toMatchObject({
      environmentId: null,
      status: "idle",
    });
  });

  it("A3: stopping a running turn settles it interrupted and the thread goes idle", async () => {
    const thread = await createThread(harness, "slow walk");
    await waitForTimeline(harness, thread.id, "working on: slow walk");
    expect(await getThread(harness, thread.id)).toMatchObject({
      status: "active",
    });

    await api(harness, "POST", `/threads/${thread.id}/stop`);
    await waitForStatus(harness, thread.id, "idle");
    expect(completedTurns(harness, thread.id)).toEqual(["interrupted"]);
    expect(storedTypes(harness, thread.id)).toContain(
      "system/thread/interrupted",
    );
    expect(bridgeCalls(thread.id)).toEqual([
      "threadStart",
      "turnStart",
      "threadStop",
    ]);

    await send(harness, thread.id, "after the stop");
    await waitForTimeline(harness, thread.id, "echo: after the stop");
    await waitForStatus(harness, thread.id, "idle");
    expect(completedTurns(harness, thread.id)).toEqual([
      "interrupted",
      "completed",
    ]);
    expect(bridgeCalls(thread.id).slice(3)).toEqual([
      "threadResume",
      "turnStart",
    ]);
  });

  it("A4: the bridge opens a turn by itself with no user message", async () => {
    const thread = await createThread(harness, "wake me later");
    await waitForTimeline(harness, thread.id, "echo: wake me later");
    await waitForStatus(harness, thread.id, "idle");
    const requestsBeforeWake = storedTypes(harness, thread.id).filter(
      (type) => type === "client/turn/requested",
    ).length;
    const statuses: string[] = [];
    const unsubscribe = harness.hub.onChangedMessage(() => {
      const status = readThread(harness.db, thread.id)?.status;
      if (status !== undefined && statuses.at(-1) !== status) {
        statuses.push(status);
      }
    });

    await waitFor("the bridge to wake the thread", () =>
      bridgeCalls(thread.id).includes("wake"),
    );
    await waitForTimeline(
      harness,
      thread.id,
      "woke by itself after: wake me later",
    );
    await waitForStatus(harness, thread.id, "idle");
    unsubscribe();

    const rows = storedRows(harness, thread.id);
    const started = rows.filter((row) => row.type === "turn/started");
    expect(started).toHaveLength(2);
    expect(completedTurns(harness, thread.id)).toEqual([
      "completed",
      "completed",
    ]);
    expect(
      rows.filter((row) => row.type === "client/turn/requested"),
    ).toHaveLength(requestsBeforeWake);
    expect(statuses).toEqual(["idle", "active", "idle"]);
    expect(bridgeCalls(thread.id)).toEqual([
      "threadStart",
      "turnStart",
      "wake",
    ]);
  });

  it("A5: a question raised by the bridge is answered through the API", async () => {
    const thread = await createThread(harness, "ask me first");
    const pending = await waitFor("a pending interaction", async () => {
      const list = await api<
        { id: string; status: string; payload: { kind: string } }[]
      >(harness, "GET", `/threads/${thread.id}/interactions`);
      return list.find((interaction) => interaction.status === "pending");
    });
    expect(pending.payload.kind).toBe("user_question");
    expect(await getThread(harness, thread.id)).toMatchObject({
      status: "active",
    });

    await api(
      harness,
      "POST",
      `/threads/${thread.id}/interactions/${pending.id}/resolve`,
      { kind: "user_answer", answers: { flavor: { selected: ["loud"] } } },
    );
    await waitForTimeline(harness, thread.id, "answered: loud");
    await waitForStatus(harness, thread.id, "idle");
    expect(
      bridgeLog().find(
        (entry) =>
          entry.threadId === thread.id && entry.call === "interaction.resolved",
      )?.detail,
    ).toEqual({
      kind: "user_answer",
      answers: { flavor: { selected: ["loud"] } },
    });
    const settled = await api<{ status: string }>(
      harness,
      "GET",
      `/threads/${thread.id}/interactions/${pending.id}`,
    );
    expect(settled.status).toBe("resolved");
  });

  for (const answer of [
    { decision: "deny", reply: "the command was denied" },
    { decision: "allow_once", reply: "the command was allowed" },
  ] as const) {
    it(`an approval answered with ${answer.decision} is settled once: one resolved event and one close of its item`, async () => {
      const thread = await createThread(harness, "approve this");
      const pending = await waitFor("a pending approval", async () => {
        const list = await api<
          { id: string; status: string; payload: { kind: string } }[]
        >(harness, "GET", `/threads/${thread.id}/interactions`);
        return list.find((interaction) => interaction.status === "pending");
      });
      expect(pending.payload.kind).toBe("approval");

      const resolving = await api<{ status: string }>(
        harness,
        "POST",
        `/threads/${thread.id}/interactions/${pending.id}/resolve`,
        answer.decision === "deny"
          ? { decision: "deny" }
          : { decision: "allow_once", grantedPermissions: null },
      );
      expect(resolving.status).toBe("resolving");
      await waitForTimeline(harness, thread.id, answer.reply);
      await waitForStatus(harness, thread.id, "idle");

      const rows = storedRows(harness, thread.id);
      expect(
        rows
          .filter((row) => row.type === "system/interaction/lifecycle")
          .map((row) => (row.data.interaction as { status: string }).status),
      ).toEqual(["pending", "resolving", "resolved"]);
      const closes = rows
        .filter((row) => row.type === "item/completed")
        .map((row) => row.data.item as { type?: string; status?: string })
        .filter((item) => item.type === "commandExecution");
      expect(closes).toHaveLength(1);
      expect(closes[0]).toMatchObject(
        answer.decision === "deny"
          ? { status: "interrupted", approvalStatus: "denied" }
          : { status: "completed" },
      );
      expect(
        (
          await api<{ status: string }>(
            harness,
            "GET",
            `/threads/${thread.id}/interactions/${pending.id}`,
          )
        ).status,
      ).toBe("resolved");
    });
  }

  it("A6: after a restart a running turn is settled and a new message works", async () => {
    const finished = await createThread(harness, "before restart");
    await waitForTimeline(harness, finished.id, "echo: before restart");
    await waitForStatus(harness, finished.id, "idle");
    const running = await createThread(harness, "slow at shutdown");
    await waitForTimeline(harness, running.id, "working on: slow at shutdown");
    expect(await getThread(harness, running.id)).toMatchObject({
      status: "active",
    });

    await harness.shutdown();
    const first = harness;
    harness = await createTestAppHarness({
      seedFirstPartyProviders: false,
      restartOn: { dataDir: first.config.dataDir, db: first.db },
    });
    bridgeLog().length = 0;
    expect(harness.deps.providerRegistry.get(PROVIDER_ID)).toBeNull();
    await harness.pluginService.reload();
    expect(harness.deps.providerRegistry.get(PROVIDER_ID)?.placement).toBe(
      "server",
    );

    const settled = await waitForStatus(harness, running.id, "error");
    expect(settled.environmentId).toBeNull();
    expect(completedTurns(harness, running.id)).toEqual(["interrupted"]);
    const afterRestart = storedRows(harness, running.id);
    expect(
      afterRestart.find((row) => row.type === "system/thread/interrupted")
        ?.data,
    ).toMatchObject({ reason: "server-restarted" });
    expect(
      afterRestart.find((row) => row.type === "system/error")?.data,
    ).toMatchObject({
      message: "Thread interrupted because the bb server restarted",
    });
    expect(JSON.stringify(afterRestart).toLowerCase()).not.toContain("daemon");
    expect(await getThread(harness, finished.id)).toMatchObject({
      status: "idle",
    });

    await send(harness, finished.id, "after restart");
    await waitForTimeline(harness, finished.id, "echo: after restart");
    await waitForStatus(harness, finished.id, "idle");
    expect(bridgeCalls(finished.id)).toEqual(["threadResume", "turnStart"]);

    await send(harness, running.id, "pick up again");
    await waitForTimeline(harness, running.id, "echo: pick up again");
    await waitForStatus(harness, running.id, "idle");
    expect(bridgeCalls(running.id)).toEqual(["threadResume", "turnStart"]);
    expect(completedTurns(harness, running.id)).toEqual([
      "interrupted",
      "completed",
    ]);
  });

  it("A7: clearing the context, by the route or by /clear, starts a new provider thread with no environment", async () => {
    const thread = await createThread(harness, "hello server");
    await waitForTimeline(harness, thread.id, "echo: hello server");
    await waitForStatus(harness, thread.id, "idle");

    await api(harness, "POST", `/threads/${thread.id}/context/clear`);
    expect(contextClears(harness, thread.id)).toBe(1);
    await send(harness, thread.id, "after the route clear");
    await waitForTimeline(harness, thread.id, "echo: after the route clear");
    await waitForStatus(harness, thread.id, "idle");

    await expect(sendClearCommand(harness, thread.id)).resolves.toEqual({
      ok: true,
      delivery: "sent",
      messageSequence: null,
    });
    expect(contextClears(harness, thread.id)).toBe(2);
    await send(harness, thread.id, "after the command clear");
    await waitForTimeline(harness, thread.id, "echo: after the command clear");
    await waitForStatus(harness, thread.id, "idle");

    expect(completedTurns(harness, thread.id)).toEqual([
      "completed",
      "completed",
      "completed",
    ]);
    expect(bridgeCalls(thread.id)).toEqual([
      "threadStart",
      "turnStart",
      "threadStart",
      "turnStart",
      "threadStart",
      "turnStart",
    ]);
    expect(await getThread(harness, thread.id)).toMatchObject({
      environmentId: null,
      status: "idle",
    });
  });

  it("runs a plugin tool the bridge calls and settles a turn the bridge refuses", async () => {
    const thread = await createThread(harness, "stamp this");
    await waitForTimeline(harness, thread.id, "stamped: stamp this");
    await waitForStatus(harness, thread.id, "idle");
    expect(
      bridgeLog().find(
        (entry) => entry.threadId === thread.id && entry.call === "tool.result",
      )?.detail,
    ).toMatchObject({ success: true });

    await send(harness, thread.id, "refuse this");
    await waitFor("the refused turn to settle", async () => {
      const current = await getThread(harness, thread.id);
      return current.status !== "active" ? current : null;
    });
    expect(storedTypes(harness, thread.id)).toContain("client/turn/rejected");
    expect(await getThread(harness, thread.id)).toMatchObject({
      status: "error",
    });

    await send(harness, thread.id, "once more");
    await waitForTimeline(harness, thread.id, "echo: once more");
    await waitForStatus(harness, thread.id, "idle");
  });

  it("refuses an environment that does not exist, which it would only describe", async () => {
    await expect(
      api(harness, "POST", "/threads", {
        origin: "app",
        projectId: PERSONAL_PROJECT_ID,
        providerId: PROVIDER_ID,
        input: textInput("hello"),
        environment: { type: "reuse", environmentId: "env_missing" },
      }),
    ).rejects.toThrow(/names no environment bb has/u);
  });
});
