import {
  createProject,
  createThread,
  noopNotifier,
  upsertHost,
  getOwnerUserId,
} from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import { describe, expect, it } from "vitest";
import { ApiError } from "../../src/errors.js";
import {
  assertValidParentThread,
  isParentNotifiableChildThread,
  type ParentNotificationOutcome,
} from "../../src/services/threads/thread-parent.js";

type ThrowingCallback = () => void;

function setup() {
  const db = createMigratedConnection();
  const host = upsertHost(db, noopNotifier, {
    name: "test-host",
  });
  const { project } = createProject(db, noopNotifier, {
    name: "test-project",
    source: {
      hostId: host.id,
      path: "/tmp/thread-parent-test",
      type: "local_path",
    },
  });
  return { db, host, project };
}

function captureApiError(callback: ThrowingCallback): ApiError {
  try {
    callback();
  } catch (error) {
    if (error instanceof ApiError) {
      return error;
    }
    throw error;
  }
  throw new Error("Expected ApiError");
}

describe("thread parent validation", () => {
  it("accepts a live parent thread from another project", () => {
    const { db, host } = setup();
    const { project: otherProject } = createProject(db, noopNotifier, {
      name: "other-project",
      source: {
        hostId: host.id,
        path: "/tmp/thread-parent-test-other",
        type: "local_path",
      },
    });
    const parentThread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: otherProject.id,
      providerId: "codex",
    });

    const validatedParent = assertValidParentThread(
      { db },
      { parentThreadId: parentThread.id },
    );

    expect(validatedParent.projectId).toBe(otherProject.id);
  });

  it("rejects self-parenting", () => {
    const { db, project } = setup();
    const thread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: project.id,
      providerId: "codex",
    });

    const error = captureApiError(() => {
      assertValidParentThread(
        { db },
        {
          childThreadId: thread.id,
          parentThreadId: thread.id,
        },
      );
    });

    expect(error.body.details).toEqual({
      reason: "self",
      subject: "parent",
    });
  });

  it("rejects parent assignments that would create a cycle", () => {
    const { db, project } = setup();
    const rootThread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: project.id,
      providerId: "codex",
    });
    const childThread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      parentThreadId: rootThread.id,
      projectId: project.id,
      providerId: "codex",
    });
    const grandchildThread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      parentThreadId: childThread.id,
      projectId: project.id,
      providerId: "codex",
    });

    const error = captureApiError(() => {
      assertValidParentThread(
        { db },
        {
          childThreadId: rootThread.id,
          parentThreadId: grandchildThread.id,
        },
      );
    });

    expect(error.body.details).toEqual({
      reason: "cycle",
      subject: "parent",
    });
  });

  it("allows nesting up to the configured depth cap", () => {
    const { db, project } = setup();
    const rootThread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: project.id,
      providerId: "codex",
    });
    const level2Thread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      parentThreadId: rootThread.id,
      projectId: project.id,
      providerId: "codex",
    });
    const level3Thread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      parentThreadId: level2Thread.id,
      projectId: project.id,
      providerId: "codex",
    });

    const validatedParent = assertValidParentThread(
      { db },
      {
        parentThreadId: level3Thread.id,
      },
    );

    expect(validatedParent.id).toBe(level3Thread.id);
  });

  it("rejects new children beyond the configured depth cap", () => {
    const { db, project } = setup();
    const rootThread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: project.id,
      providerId: "codex",
    });
    const level2Thread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      parentThreadId: rootThread.id,
      projectId: project.id,
      providerId: "codex",
    });
    const level3Thread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      parentThreadId: level2Thread.id,
      projectId: project.id,
      providerId: "codex",
    });
    const level4Thread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      parentThreadId: level3Thread.id,
      projectId: project.id,
      providerId: "codex",
    });

    const error = captureApiError(() => {
      assertValidParentThread(
        { db },
        {
          parentThreadId: level4Thread.id,
        },
      );
    });

    expect(error.body.details).toEqual({
      reason: "too_deep",
      subject: "parent",
    });
  });

  it("rejects moves whose existing descendants would exceed the depth cap", () => {
    const { db, project } = setup();
    const rootThread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: project.id,
      providerId: "codex",
    });
    const level2Thread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      parentThreadId: rootThread.id,
      projectId: project.id,
      providerId: "codex",
    });
    const level3Thread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      parentThreadId: level2Thread.id,
      projectId: project.id,
      providerId: "codex",
    });
    const movingThread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: project.id,
      providerId: "codex",
    });
    createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      parentThreadId: movingThread.id,
      projectId: project.id,
      providerId: "codex",
    });

    const error = captureApiError(() => {
      assertValidParentThread(
        { db },
        {
          childThreadId: movingThread.id,
          parentThreadId: level3Thread.id,
        },
      );
    });

    expect(error.body.details).toEqual({
      reason: "too_deep",
      subject: "parent",
    });
  });
});

describe("isParentNotifiableChildThread", () => {
  it("is false for a fork that kept a parent id", () => {
    expect(
      isParentNotifiableChildThread(
        {
          originKind: "fork",
          parentNotifications: "auto",
          parentThreadId: "thr_parent",
        },
        "failed",
      ),
    ).toBe(false);
  });

  it("is false for a root thread", () => {
    expect(
      isParentNotifiableChildThread(
        {
          originKind: null,
          parentNotifications: "auto",
          parentThreadId: null,
        },
        "failed",
      ),
    ).toBe(false);
  });

  const outcomes: ParentNotificationOutcome[] = [
    "completed",
    "failed",
    "interrupted",
    "needs-attention",
  ];

  it.each([
    ["auto", outcomes],
    ["stuck", ["failed", "interrupted", "needs-attention"]],
    ["off", []],
  ] as const)(
    "notifies the parent for exactly the %s outcomes",
    (policy, notifying) => {
      expect(
        outcomes.filter((outcome) =>
          isParentNotifiableChildThread(
            {
              originKind: null,
              parentNotifications: policy,
              parentThreadId: "thr_parent",
            },
            outcome,
          ),
        ),
      ).toEqual(notifying);
    },
  );
});
