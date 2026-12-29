import { getThread, listQueuedThreadMessages } from "@bb/db";
import { listEvents } from "@bb/db/testing";
import { turnRequestEventDataSchema } from "@bb/domain";
import { describe, expect, it, vi } from "vitest";
import { acceptThreadSendRequest } from "../../src/services/threads/thread-send-request.js";
import {
  reportQueuedCommandError,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedThread,
  seedThreadFixture,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

function seedSenderAndTarget(
  harness: TestAppHarness,
  options: { senderIsParent: boolean },
) {
  const { environment, project, thread: sender } = seedThreadFixture(harness);
  const target = seedThread(harness.deps, {
    environmentId: environment.id,
    parentThreadId: options.senderIsParent ? sender.id : null,
    projectId: project.id,
    status: "idle",
    title: "Target",
  });
  for (const thread of [sender, target]) {
    seedThreadRuntimeState(harness.deps, {
      environmentId: environment.id,
      providerThreadId: `provider-${thread.id}`,
      threadId: thread.id,
    });
  }
  return { sender, target };
}

async function sendAndRefuse(
  harness: TestAppHarness,
  args: { senderThreadId: string | null; targetId: string; text: string },
) {
  const thread = getThread(harness.db, args.targetId);
  if (thread === null) throw new Error("Expected the target thread");
  await expect(
    acceptThreadSendRequest(harness.deps, {
      payload: {
        input: textInput(args.text),
        mode: "steer-if-supported",
        ...(args.senderThreadId === null
          ? {}
          : { senderThreadId: args.senderThreadId }),
      },
      senderUserId: null,
      thread,
    }),
  ).resolves.toMatchObject({ delivery: "sent" });
  await refuseNextTurn(harness, args.targetId);
}

async function refuseNextTurn(harness: TestAppHarness, threadId: string) {
  const queued = await waitForQueuedCommand(
    harness,
    ({ command }) =>
      command.type === "turn.submit" && command.threadId === threadId,
  );
  await reportQueuedCommandError(harness, queued, {
    errorCode: "command_failed",
    errorMessage: "No conversation found with this session ID",
  });
  await vi.waitFor(() => {
    expect(getThread(harness.db, threadId)?.status).toBe("error");
  });
}

function systemRequests(harness: TestAppHarness, threadId: string) {
  return listEvents(harness.db, { threadId })
    .filter((event) => event.type === "client/turn/requested")
    .map((event) => turnRequestEventDataSchema.parse(JSON.parse(event.data)))
    .filter((request) => request.initiator === "system");
}

async function settled() {
  await new Promise((resolve) => setTimeout(resolve, 200));
}

describe("a sent message the target rejects", () => {
  it("tells the sending thread once which message was not confirmed and why", async () => {
    await withTestHarness(async (harness) => {
      const { sender, target } = seedSenderAndTarget(harness, {
        senderIsParent: false,
      });
      await sendAndRefuse(harness, {
        senderThreadId: sender.id,
        targetId: target.id,
        text: "What was the code word?",
      });

      await vi.waitFor(() => {
        expect(systemRequests(harness, sender.id)).toHaveLength(1);
      });
      await settled();
      const [notice, ...others] = systemRequests(harness, sender.id);
      expect(others).toEqual([]);
      const text = JSON.stringify(notice?.input);
      expect(text).toContain(`@thread:${target.id} did not confirm`);
      expect(text).toContain("Message: What was the code word?");
      expect(text).toContain("No conversation found with this session ID");
    });
  });

  it("does not answer a rejected notice with another notice", async () => {
    await withTestHarness(async (harness) => {
      const { sender, target } = seedSenderAndTarget(harness, {
        senderIsParent: false,
      });
      await sendAndRefuse(harness, {
        senderThreadId: sender.id,
        targetId: target.id,
        text: "What was the code word?",
      });
      await refuseNextTurn(harness, sender.id);
      await settled();

      expect(systemRequests(harness, sender.id)).toHaveLength(1);
      expect(systemRequests(harness, target.id)).toEqual([]);
      expect(listQueuedThreadMessages(harness.db, sender.id)).toEqual([]);
    });
  });

  it("tells a parent only that its child failed", async () => {
    await withTestHarness(async (harness) => {
      const { sender, target } = seedSenderAndTarget(harness, {
        senderIsParent: true,
      });
      await sendAndRefuse(harness, {
        senderThreadId: sender.id,
        targetId: target.id,
        text: "What was the code word?",
      });

      await vi.waitFor(() => {
        expect(listQueuedThreadMessages(harness.db, sender.id)).toHaveLength(1);
      });
      await settled();
      expect(systemRequests(harness, sender.id)).toEqual([]);
      expect(
        listQueuedThreadMessages(harness.db, sender.id).map(
          (row) => row.systemNotice,
        ),
      ).toEqual([expect.stringContaining('"child-failed"')]);
    });
  });

  it("tells no thread when a person sent the message", async () => {
    await withTestHarness(async (harness) => {
      const { sender, target } = seedSenderAndTarget(harness, {
        senderIsParent: false,
      });
      await sendAndRefuse(harness, {
        senderThreadId: null,
        targetId: target.id,
        text: "What was the code word?",
      });
      await settled();

      expect(systemRequests(harness, sender.id)).toEqual([]);
    });
  });
});
