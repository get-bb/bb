import {
  getThread,
  hasThreadStartTurnRequest,
  setEnvironmentColumns,
  setThreadStartupContext,
} from "@bb/db";
import { listEvents } from "@bb/db/testing";
import { encodeClientTurnRequestIdNumber } from "@bb/domain";
import { expect, it } from "vitest";
import { advanceThreadProvisioning } from "../../src/services/threads/thread-provisioning.js";
import { createThreadStartup } from "../../src/services/threads/thread-startup-store.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

it("fails a follow-up when its interrupted startup references a removed workspace", async () => {
  await withTestHarness(async (harness) => {
    const { host } = seedHostSession(harness.deps);
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
    });
    const environment = seedEnvironment(harness.deps, {
      hostId: host.id,
      projectId: project.id,
      environmentProviderId: "git-worktree",
      status: "destroyed",
    });
    setEnvironmentColumns(harness.db, environment.id, {
      createPending: true,
      teardownStatus: "removed",
    });
    const thread = seedThread(harness.deps, {
      projectId: project.id,
      status: "idle",
    });
    const startup = createThreadStartup({
      clientRequestId: encodeClientTurnRequestIdNumber({ value: 1 }),
      environmentIntent: { type: "reuse", environmentId: environment.id },
      execution: null,
      fork: null,
      input: textInput("Initial prompt"),
      initiator: "user",
      titleProvided: true,
      seedWithoutRun: false,
    });
    setThreadStartupContext(harness.db, {
      threadId: thread.id,
      startupContext: JSON.stringify({ kind: "provisioning", ...startup }),
    });

    const response = await harness.app.request(
      `/api/v1/threads/${thread.id}/send`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          input: textInput("Continue"),
          mode: "auto",
          model: "gpt-5",
        }),
      },
    );
    expect(response.status, await response.text()).toBe(200);
    await advanceThreadProvisioning(harness.deps, { threadId: thread.id });

    expect(hasThreadStartTurnRequest(harness.db, thread.id)).toBe(false);
    expect(getThread(harness.db, thread.id)?.environmentId).toBeNull();
    expect(getThread(harness.db, thread.id)?.status).toBe("error");
    const error = listEvents(harness.db, { threadId: thread.id }).find(
      (event) => event.type === "system/error",
    );
    expect(error).toBeDefined();
    expect(JSON.parse(error!.data)).toMatchObject({
      code: "thread_provisioning_failed",
      detail:
        "The selected environment was destroyed. Choose a different workspace.",
    });
  });
});
