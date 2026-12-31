import { describe, expect, it, vi } from "vitest";
import { formatPendingInteractionSubjectDetailLines } from "@bb/core-ui";
import type {
  ApprovalPendingInteractionPayload,
  PendingInteraction,
} from "@bb/domain";
import { makeThread } from "@bb/test-helpers/domain-fixtures";
import {
  createFileChangeApprovalPayload,
  createPermissionGrantApprovalPayload,
} from "../../../test/helpers/pending-interactions.js";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { deferAfterResponse } from "../lib/response-deferral.js";
import { queueParentSystemMessage } from "../threads/parent-system-messages.js";
import {
  buildChildThreadBlockerSummary,
  requestPendingInteractionParentNotice,
} from "./pending-interaction-parent-notice.js";

vi.mock("@bb/db", () => ({}));
vi.mock("../lib/response-deferral.js", () => ({ deferAfterResponse: vi.fn() }));
vi.mock("../threads/thread-commands.js", () => ({}));
vi.mock("../threads/queued-message-dispatch.js", () => ({}));
vi.mock("../plugins/plugin-thread-events.js", () => ({}));
vi.mock("../threads/thread-queued-messages.js", () => ({}));
vi.mock("../threads/thread-execution-plan.js", () => ({}));
vi.mock("../threads/coalesced-system-notices.js", () => ({}));
vi.mock("../threads/thread-data.js", () => ({}));
vi.mock(import("../threads/parent-system-messages.js"), async (original) => ({
  ...(await original()),
  queueParentSystemMessage: vi.fn(),
}));

function interaction(
  payload: ApprovalPendingInteractionPayload,
  providerId = "acp",
): PendingInteraction {
  return {
    id: "pint_123",
    threadId: "thr_child",
    turnId: "turn_1",
    providerId,
    providerThreadId: "thread",
    providerRequestId: "request",
    status: "pending",
    statusReason: null,
    resolution: null,
    resolvedAt: null,
    createdAt: 1,
    payload,
  };
}

function summary(payload: ApprovalPendingInteractionPayload) {
  return buildChildThreadBlockerSummary(interaction(payload));
}

describe("file paths in the parent notice", () => {
  it.each([
    "/tmp/notes.txt",
    "/tmp/__BB_CHILD_THREAD_MENTION__.txt",
    "/tmp/__BB_CHILD_THREAD_MENTION____/__BB_CHILD_THREAD_MENTION__.txt",
  ])(
    "keeps the Claude Edit target %s and a single child link in the final message",
    async (file) => {
      vi.clearAllMocks();
      const pending = interaction(
        {
          ...createFileChangeApprovalPayload({
            sessionGrant: { network: null, fileSystem: null },
          }),
          fileChangePaths: [file],
        },
        "claude-code",
      );
      const target = "Target path: " + file;
      expect(formatPendingInteractionSubjectDetailLines(pending)).toContain(
        target,
      );
      const thread = makeThread({
        id: pending.threadId,
        parentThreadId: "thr_parent",
      });
      const deps = {
        logger: { error: vi.fn() },
      } as LoggedPendingInteractionWorkSessionDeps;
      requestPendingInteractionParentNotice(deps, thread, pending);
      const deferred = vi.mocked(deferAfterResponse).mock.lastCall?.[0];
      if (!deferred) throw new Error("Expected a deferred notification");
      await deferred.work();
      expect(deps.logger.error).not.toHaveBeenCalled();
      expect(queueParentSystemMessage).toHaveBeenCalledOnce();
      const notice = vi.mocked(queueParentSystemMessage).mock.lastCall?.[1];
      expect(notice).toMatchObject({
        parentThreadId: thread.parentThreadId,
        systemMessageKind: "child-needs-attention",
        systemMessageSubject: {
          kind: "thread",
          threadId: thread.id,
          threadName: thread.title,
        },
      });
      const input = notice?.input[0];
      if (input?.type !== "text")
        throw new Error("Expected a text notification");
      expect(input.text.split("\n")).toContain(target);
      const link = "@thread:" + thread.id;
      const start = input.text.indexOf(link);
      expect(start).toBeGreaterThanOrEqual(0);
      expect(input.mentions).toEqual([
        {
          start,
          end: start + link.length,
          resource: {
            kind: "thread",
            threadId: thread.id,
            projectId: thread.projectId,
            label: thread.title,
          },
        },
      ]);
    },
  );

  it("never substitutes the write root for a missing target", () => {
    expect(
      summary(createFileChangeApprovalPayload({ writeScope: "/project" })),
    ).toContain("Write root: /project\nTarget path unavailable");
  });

  it("includes the target even when the subject is a permission grant", () => {
    expect(
      summary({
        ...createPermissionGrantApprovalPayload({ toolName: "NotebookEdit" }),
        fileChangePaths: ["C:\\work\\a.ipynb"],
      }),
    ).toContain("Tool: NotebookEdit\nTarget path: C:\\work\\a.ipynb");
  });

  it("keeps the write root visible and marks omitted paths", () => {
    expect(
      summary({
        ...createFileChangeApprovalPayload({ writeScope: "/work" }),
        fileChangePaths: ["a", "b", "c", "d", "e"],
      }),
    ).toBe(
      [
        "Blocked on file-change approval:",
        "Write root: /work",
        "Target path: a",
        "Target path: b",
        "Target path: c",
        "[... summary truncated ...]",
      ].join("\n"),
    );
  });
});
