import {
  getLastStoredProviderThreadId,
  getThread,
  listCompletedThreadProviderSwitches,
} from "@bb/db";
import {
  createBuiltinPlanCommandTextInput,
  LEGACY_CODEX_GOAL_EXTENSION_KIND,
  LOCAL_SCRIPT_TASK_TYPE,
  threadScope,
  turnScope,
} from "@bb/domain";
import type { HostDaemonOnlineRpcRequestMessage } from "@bb/host-daemon-contract";
import { describe, expect, it } from "vitest";
import { listOpenThreadBackgroundTasks } from "../../src/services/threads/background-task-reconciliation.js";
import { threadHasGoal } from "../../src/services/threads/thread-runtime-display.js";
import {
  EMPTY_WORKSPACE_AGENT_CONTEXT,
  registerHostRpcResponder,
  type HostRpcHandlerResult,
} from "../helpers/host-rpc.js";
import { readJson } from "../helpers/json.js";
import { healthAnswer, modelList } from "../helpers/provider-model-catalogs.js";
import {
  seedEnvironment,
  seedEvent,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
  seedTurnStarted,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

function seedCodexThread(harness: TestAppHarness) {
  const { host, session } = seedHostSession(harness.deps);
  const { project } = seedProjectWithSource(harness.deps, { hostId: host.id });
  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
  });
  const thread = seedThread(harness.deps, {
    environmentId: environment.id,
    projectId: project.id,
    providerId: "codex",
    status: "idle",
  });
  seedThreadRuntimeState(harness.deps, {
    environmentId: environment.id,
    providerThreadId: "codex-session",
    inputText: "Remember the codeword OSPREY-12",
    threadId: thread.id,
  });
  return { environment, host, session, thread };
}

function respond(
  harness: TestAppHarness,
  fixture: ReturnType<typeof seedCodexThread>,
) {
  return registerHostRpcResponder(harness, {
    hostId: fixture.host.id,
    sessionId: fixture.session.id,
    handle: (request): HostRpcHandlerResult => {
      const { command } = request;
      switch (command.type) {
        case "provider.list_models":
          return {
            ok: true,
            result: {
              models: modelList(
                command.providerId === "claude-code"
                  ? "claude-opus-5"
                  : "gpt-5",
              ),
              selectedOnlyModels: [],
            },
          };
        case "thread.stop":
          return { ok: true, result: { providerCheckpointId: null } };
        case "thread.start":
          return { ok: true, result: { providerThreadId: "claude-session" } };
        case "provider.health":
          return healthAnswer("ready");
        case "host.read_workspace_agent_context":
          return { ok: true, result: EMPTY_WORKSPACE_AGENT_CONTEXT };
        default:
          throw new Error(`Unexpected command: ${command.type}`);
      }
    },
  });
}

function commandsOfType(
  requests: readonly HostDaemonOnlineRpcRequestMessage[],
  type: string,
) {
  return requests.flatMap(({ command }) =>
    command.type === type ? [command] : [],
  );
}

describe("switching a thread's provider in place", () => {
  it("stops the old session, closes its leftovers and starts the new provider with the conversation", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedCodexThread(harness);
      const { environment, thread } = fixture;
      seedTurnStarted(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "codex-session",
        sequence: 19,
        threadId: thread.id,
        turnId: "turn-1",
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "codex-session",
        sequence: 20,
        type: "item/started",
        scope: turnScope("turn-1"),
        data: {
          providerThreadId: "codex-session",
          item: {
            type: "backgroundTask",
            id: "bg-dev-server",
            taskType: LOCAL_SCRIPT_TASK_TYPE,
            description: "Run the dev server",
            status: "pending",
            taskStatus: "running",
            skipTranscript: false,
            foreground: false,
          },
        },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "codex-session",
        sequence: 21,
        type: "thread/extensionState/updated",
        scope: threadScope(),
        data: {
          providerThreadId: "codex-session",
          kind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
          payload: { objective: "Ship it", status: "active" },
        },
      });
      expect(threadHasGoal(harness.deps, thread)).toBe(true);
      const responder = respond(harness, fixture);

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            mode: "auto",
            input: [{ type: "text", text: "What was the codeword?" }],
            providerId: "claude-code",
            model: "claude-opus-5",
          }),
        },
      );
      expect(response.status, await response.clone().text()).toBe(200);
      await readJson(response);

      await expect
        .poll(() => commandsOfType(responder.requests, "thread.start").length)
        .toBe(1);
      const kinds = responder.requests.map(({ command }) => command.type);
      expect(kinds.indexOf("thread.stop")).toBeGreaterThanOrEqual(0);
      expect(kinds.indexOf("thread.stop")).toBeLessThan(
        kinds.indexOf("thread.start"),
      );
      const [start] = commandsOfType(responder.requests, "thread.start");
      expect(start).toMatchObject({ providerId: "claude-code" });
      expect(JSON.stringify(start)).toContain("OSPREY-12");

      const switched = getThread(harness.db, thread.id);
      expect(switched?.providerId).toBe("claude-code");
      expect(
        listCompletedThreadProviderSwitches(harness.db, {
          threadId: thread.id,
        }),
      ).toHaveLength(1);
      // The Codex session is not resumed under Claude Code.
      expect(getLastStoredProviderThreadId(harness.db, thread.id)).toBeNull();
      expect(
        listOpenThreadBackgroundTasks(harness.db, { threadId: thread.id }),
      ).toEqual([]);
      expect(threadHasGoal(harness.deps, switched!)).toBe(false);
    });
  });

  it("refuses a switch while a turn runs and leaves the thread on its provider", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedCodexThread(harness);
      harness.db.$client
        .prepare("update threads set status = 'active' where id = ?")
        .run(fixture.thread.id);
      const responder = respond(harness, fixture);

      const response = await harness.app.request(
        `/api/v1/threads/${fixture.thread.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            mode: "auto",
            input: [{ type: "text", text: "Switch now" }],
            providerId: "claude-code",
          }),
        },
      );

      expect(response.status, await response.clone().text()).toBe(409);
      expect(getThread(harness.db, fixture.thread.id)?.providerId).toBe(
        "codex",
      );
      expect(commandsOfType(responder.requests, "thread.stop")).toEqual([]);
    });
  });

  it("refuses a message the new provider cannot take before switching", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedCodexThread(harness);
      const responder = respond(harness, fixture);

      const response = await harness.app.request(
        `/api/v1/threads/${fixture.thread.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            mode: "auto",
            input: [createBuiltinPlanCommandTextInput("Plan the release")],
            providerId: "pi",
          }),
        },
      );

      expect(response.status).toBe(400);
      expect(await response.text()).toContain("Pi has no plan mode");
      expect(getThread(harness.db, fixture.thread.id)?.providerId).toBe(
        "codex",
      );
      expect(
        listCompletedThreadProviderSwitches(harness.db, {
          threadId: fixture.thread.id,
        }),
      ).toEqual([]);
      expect(responder.requests).toEqual([]);
    });
  });
});
