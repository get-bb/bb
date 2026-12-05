import { MessageId, ThreadId } from "@bb-box/agents-shared/types";
import { serializeAssistantCitation } from "@bb-box/agents-shared/assistantCitations";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  queue: null as unknown,
}));

vi.mock(import("../../state/threadViews"), async (importOriginal) => ({
  ...(await importOriginal()),
  useThreadQueue: (() => state.queue) as never,
}));

vi.mock(import("../../state/use-atom-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomCommand: (() => async () => undefined) as never,
}));

vi.mock(import("../../assets/assetUrls"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAssetUrls: ((resources: ReadonlyArray<{ attachmentId: string }>) =>
    resources.map(
      (resource) => `https://assets.test/${resource.attachmentId}`,
    )) as never,
}));

import { render as renderUi } from "../../../test/render";
import { QueuedRunsControl } from "./QueuedRunsControl";

const NOTHING_QUEUED = {
  activeRunId: "run:active",
  queued: [],
  heard: new Set(),
};

function setup() {
  state.queue = NOTHING_QUEUED;
}

const baseProps = {
  optimisticMessages: [],
  threadId: "thread:test" as never,
  editingRunId: null,
  onEditQueuedRun: () => undefined,
  onCancelEdit: () => undefined,
} satisfies ComponentProps<typeof QueuedRunsControl>;

async function renderQueue(
  props: Partial<ComponentProps<typeof QueuedRunsControl>> = {},
) {
  return renderUi(<QueuedRunsControl {...baseProps} {...props} />);
}

const labels = (container: HTMLElement) =>
  [...container.querySelectorAll("[aria-label]")].map((element) =>
    element.getAttribute("aria-label"),
  );

describe("QueuedRunsControl attachments and edit mode", () => {
  const queueWithAttachment = () => ({
    activeRunId: "run:active",
    heard: new Set(["message:queued"]),
    queued: [
      {
        runId: "run:queued",
        messageId: "message:queued",
        text: "Queued with a screenshot",
        attachments: [
          {
            type: "image",
            id: "attachment-1",
            name: "screenshot.png",
            mimeType: "image/png",
            sizeBytes: 128,
          },
        ],
      },
    ],
  });

  it("renders an attachment thumbnail on the queued row", async () => {
    setup();
    state.queue = queueWithAttachment();

    await using screen = await renderQueue();

    expect(screen.container.querySelector("img")?.getAttribute("src")).toBe(
      "https://assets.test/attachment-1",
    );
    expect(screen.container.textContent).toContain("Queued with a screenshot");
    expect(labels(screen.container)).toContain("Edit queued message");
    expect(labels(screen.container)).toContain(
      "Reorder queued message (drag, or press the arrow keys)",
    );
    expect(labels(screen.container)).not.toContain("Move queued message up");
  });

  it("drops the optimistic pending row once the thread has heard of its message", async () => {
    setup();
    state.queue = {
      ...NOTHING_QUEUED,
      heard: new Set(["message:acknowledged"]),
    };

    await using screen = await renderQueue({
      optimisticMessages: [
        {
          id: "message:acknowledged" as never,
          inputIntent: "queued_turn",
          text: "hello",
          attachments: [],
        },
      ],
    });

    expect(screen.container.childElementCount).toBe(0);
  });

  it("keeps the original queued message visible while editing", async () => {
    setup();
    state.queue = queueWithAttachment();

    await using screen = await renderQueue({
      editingRunId: "run:queued" as never,
    });

    expect(screen.container.textContent).toContain("Queued with a screenshot");
  });
});

it("previews assistant quotes as readable text and preserves the citation when editing", async () => {
  setup();
  const quotedText = "Cache the parsed config per worktree.";
  const quote = serializeAssistantCitation({
    version: 1,
    threadId: ThreadId.make("thread:test"),
    messageId: MessageId.make("message:assistant"),
    text: quotedText,
    start: 0,
    end: quotedText.length,
    prefix: "",
    suffix: "",
  });
  const quoteAndText = `${quote}\n\nWhy per worktree?`;
  state.queue = {
    ...NOTHING_QUEUED,
    queued: [
      {
        runId: "run:quote-only",
        messageId: "message:quote-only",
        text: quote,
        attachments: [],
      },
      {
        runId: "run:quote-and-text",
        messageId: "message:quote-and-text",
        text: quoteAndText,
        attachments: [],
      },
    ],
  };
  const onEditQueuedRun = vi.fn();
  await using _screen = await renderQueue({ onEditQueuedRun });

  await expect
    .element(page.getByText(quotedText, { exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByText(`${quotedText} Why per worktree?`, { exact: true }))
    .toBeVisible();

  await page
    .getByRole("button", { name: "Edit queued message", exact: true })
    .nth(1)
    .click();
  expect(onEditQueuedRun).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ text: quoteAndText }),
  );
});
