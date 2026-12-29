import { getThread, updateThread } from "@bb/db";
import { encodeClientTurnRequestIdNumber, threadScope } from "@bb/domain";
import { expect, it } from "vitest";
import {
  startThreadTitleGeneration,
  threadTitleSettled,
} from "../../../src/services/threads/thread-metadata-inference.js";
import { registerFakeAiService } from "../../helpers/ai-services.js";
import { textInput } from "../../helpers/prompt-input.js";
import {
  seedEvent,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../../helpers/seed.js";
import { startTestServer } from "../../helpers/test-app.js";

const PLUGIN = "bb--threads";

it("titles threads with the bundled plugin, and leaves them alone while it is off", async () => {
  const harness = await startTestServer({ threadsPlugin: false });
  try {
    registerFakeAiService(harness.deps.aiServices, {
      complete: async () => "Fix the login page",
    });
    await harness.pluginService.install("builtin:ai-services", {
      kind: "root",
    });
    expect(
      await harness.pluginService.install("builtin:threads", { kind: "root" }),
    ).toMatchObject({ id: PLUGIN, status: "running", statusDetail: null });
    const { host } = seedHostSession(harness.deps, { id: "host-titles" });
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
    });
    const titled = async () => {
      const thread = seedThread(harness.deps, { projectId: project.id });
      updateThread(harness.db, harness.hub, thread.id, { title: null });
      const input = textInput("The login page shows an error, please fix it");
      seedEvent(harness.deps, {
        threadId: thread.id,
        sequence: 1,
        type: "client/turn/requested",
        scope: threadScope(),
        data: {
          direction: "outbound",
          requestId: encodeClientTurnRequestIdNumber({ value: 1 }),
          input,
          target: { kind: "thread-start" },
          execution: {
            model: "gpt-5",
            serviceTier: "default",
            reasoningLevel: "medium",
            permissionMode: "full",
            source: "client/turn/requested",
          },
          initiator: "user",
          senderThreadId: null,
          request: { method: "thread/start", params: {} },
          source: "spawn",
        },
      });
      startThreadTitleGeneration(harness.deps, {
        threadId: thread.id,
        projectId: project.id,
        input,
      });
      await threadTitleSettled(harness.deps, thread.id);
      return getThread(harness.db, thread.id);
    };
    expect(await titled()).toMatchObject({ title: "Fix the login page" });

    await harness.pluginService.setEnabled(PLUGIN, false);
    const untitled = await titled();
    expect(untitled).toMatchObject({ title: null });
    const answer = await fetch(
      `${harness.baseUrl}/api/v1/threads/${untitled!.id}/title/regenerate`,
      { method: "POST" },
    );
    expect(answer.status).toBe(501);
    expect(await answer.json()).toMatchObject({ code: "not_configured" });

    await harness.pluginService.setEnabled(PLUGIN, true);
    expect(await titled()).toMatchObject({ title: "Fix the login page" });
  } finally {
    await harness.cleanup();
  }
});
