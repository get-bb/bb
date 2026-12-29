// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createFakePluginHost } from "@get-bb/plugin/bb-only/testing";
import { makeThreadResponse } from "@get-bb/plugin/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createComment, createStore } from "../../api/index.js";
import { withServices } from "../../test-services.js";
import type { Attachment, DisplayComment } from "../../shared/contract.js";
import {
  activityFeedEntries,
  agentNotificationTarget,
  CommentComposer,
} from "./task-activity.js";

const { createCommentCall } = vi.hoisted(() => ({
  createCommentCall: vi.fn(),
}));

vi.mock("../../shell/data.js", () => ({
  useMentionItems: () => [],
  useTasksQuery: () => ({ data: [] }),
  useTasksUi: () => ({ createComment: createCommentCall }),
}));

vi.mock("@get-bb/plugin/app", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@get-bb/plugin/app")>()),
  useService: () => ({ toThread: vi.fn() }),
}));

vi.mock("../../editor/tasks-editor.js", () => ({
  TasksEditor: (props: {
    value: string;
    onChange: (value: string) => void;
    onSubmit?: () => void;
  }) => (
    <textarea
      aria-label="Comment body"
      value={props.value}
      onChange={(event) => props.onChange(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || !props.onSubmit) return;
        event.preventDefault();
        props.onSubmit();
      }}
    />
  ),
}));

afterEach(() => {
  cleanup();
  createCommentCall.mockReset();
});

function comment(
  kind: DisplayComment["kind"],
  threadId: string | null = null,
  threadTitle: string | null = null,
): DisplayComment {
  return {
    id: `01HZZZZZZZZZZZZZZZZZZZZZ${kind === "agent" ? "A" : "U"}`,
    taskId: "01HZZZZZZZZZZZZZZZZZZZZZT1",
    kind,
    authorName: kind === "agent" ? "Agent" : "You",
    presetName: null,
    threadId,
    threadTitle,
    body: "Reply",
    notifiedCount: 0,
    createdAt: "2026-07-15T00:00:00.000Z",
    provider: null,
  };
}

describe("activity feed entries", () => {
  it("groups one task-wide attachment listing under the comments that own each file", () => {
    const first = { ...comment("user"), id: "01HZZZZZZZZZZZZZZZZZZZZZC1" };
    const second = { ...comment("agent"), id: "01HZZZZZZZZZZZZZZZZZZZZZC2" };
    const file = (id: string, commentId: string | null): Attachment => ({
      id,
      taskId: commentId === null ? first.taskId : null,
      commentId,
      fileName: `${id}.txt`,
      mime: "text/plain",
      sizeBytes: 1,
      isImage: false,
      createdAt: "2026-07-15T00:00:00.000Z",
    });

    const entries = activityFeedEntries(
      [first, second],
      [
        file("a", second.id),
        file("b", first.id),
        file("c", second.id),
        file("task-file", null),
        file("orphan", "01HZZZZZZZZZZZZZZZZZZZZZC9"),
      ],
    );

    expect(
      entries.map((entry) => [
        entry.comment.id,
        entry.attachments.map((attachment) => attachment.id),
      ]),
    ).toEqual([
      [first.id, ["b"]],
      [second.id, ["a", "c"]],
    ]);
  });
});

describe("agent notification target", () => {
  it("uses the last agent reply rather than the last activity entry", () => {
    expect(
      agentNotificationTarget([
        comment("agent", "thr_first", "First agent"),
        comment("agent", "thr_latest", "Latest agent"),
        comment("user"),
      ]),
    ).toEqual({ kind: "ready", title: "Latest agent" });
  });

  it("distinguishes no prior reply from an unavailable latest responder", () => {
    expect(agentNotificationTarget([comment("user")])).toEqual({
      kind: "none",
    });
    expect(
      agentNotificationTarget([comment("agent", "thr_private", null)]),
    ).toEqual({ kind: "unavailable" });
  });
});

async function renderComposerWithTask(options?: {
  body?: string;
  holdSend?: boolean;
}) {
  let releaseSend!: () => void;
  const sendGate = options?.holdSend
    ? new Promise<void>((resolve) => {
        releaseSend = resolve;
      })
    : Promise.resolve();
  if (!options?.holdSend) {
    releaseSend = () => {};
  }
  const { bb, harness } = createFakePluginHost({
    pluginId: "tasks",
    sdk: {
      threads: {
        get: async ({ threadId }) =>
          makeThreadResponse({ id: threadId, status: "active" }),
        send: async () => sendGate,
      },
    },
  });
  const store = createStore(bb.storage.database());
  const services = await withServices(bb);
  const project = store.tasks.createProject({
    name: "Composer",
    prefix: "CMP",
    color: "blue",
  });
  const task = store.tasks.createTask({
    projectId: project.id,
    title: "Submit once",
  });
  store.tasks.createComment({
    taskId: task.id,
    kind: "agent",
    authorName: "Worker",
    threadId: "thr_worker",
    body: "Ready for input",
  });
  createCommentCall.mockImplementation(async (input) => {
    const request = input as {
      taskId: string;
      body: string;
      notify: boolean;
    };
    return {
      comment: await createComment(services, store, {
        taskId: request.taskId,
        kind: "user",
        authorName: "You",
        presetName: null,
        threadId: null,
        body: request.body,
        notify: request.notify,
        awaitDelivery: false,
      }),
    };
  });

  render(
    <CommentComposer
      taskId={task.id}
      notificationTarget={{ kind: "ready", title: "Worker" }}
    />,
  );
  if (options?.body !== undefined) {
    fireEvent.change(screen.getByRole("textbox", { name: "Comment body" }), {
      target: { value: options.body },
    });
  }
  return { store, task, harness, releaseSend };
}

describe("CommentComposer", () => {
  it("single-flights rapid submit activation into one comment and send", async () => {
    const { store, task, harness, releaseSend } = await renderComposerWithTask({
      body: "Only once",
      holdSend: true,
    });
    try {
      const submit = screen.getByRole("button", { name: "Comment" });
      fireEvent.click(submit);
      fireEvent.click(submit);

      await waitFor(() => expect(createCommentCall).toHaveBeenCalledTimes(1));
      await waitFor(() =>
        expect(harness.sdk.callsTo("threads.send")).toHaveLength(1),
      );
      expect(
        store.tasks
          .listComments(task.id)
          .filter((entry) => entry.body === "Only once"),
      ).toHaveLength(1);

      releaseSend();
      await waitFor(() =>
        expect(
          store.tasks
            .listComments(task.id)
            .find((entry) => entry.body === "Only once")?.notifiedCount,
        ).toBe(1),
      );
    } finally {
      releaseSend();
      await harness.dispose();
    }
  });

  it("submits on Enter and single-flights rapid Enter presses", async () => {
    const { store, task, harness, releaseSend } = await renderComposerWithTask({
      body: "From keyboard",
      holdSend: true,
    });
    try {
      const body = screen.getByRole("textbox", { name: "Comment body" });
      fireEvent.keyDown(body, { key: "Enter" });
      fireEvent.keyDown(body, { key: "Enter" });

      await waitFor(() => expect(createCommentCall).toHaveBeenCalledTimes(1));
      expect(
        store.tasks
          .listComments(task.id)
          .filter((entry) => entry.body === "From keyboard"),
      ).toHaveLength(1);
      releaseSend();
    } finally {
      releaseSend();
      await harness.dispose();
    }
  });

  it("does not submit when the comment is empty", async () => {
    const { harness, releaseSend } = await renderComposerWithTask({ body: "" });
    try {
      fireEvent.keyDown(screen.getByRole("textbox", { name: "Comment body" }), {
        key: "Enter",
      });
      expect(createCommentCall).not.toHaveBeenCalled();
      expect(
        (screen.getByRole("button", { name: "Comment" }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);
    } finally {
      releaseSend();
      await harness.dispose();
    }
  });
});
