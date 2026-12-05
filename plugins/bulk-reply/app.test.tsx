// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { experimental_makeActionContext } from "@get-bb/plugin-sdk/testing";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import type {
  PluginSidebarThread,
  PluginThreadActionTarget,
} from "@get-bb/plugin-sdk/app";
import { openReply } from "./app";

const app = await loadPluginApp(() => import("./app"));
const Overlay = app.appOverlays[0]!.component;
const action = app.threadActions.find((entry) => entry.id === "reply")!;

afterEach(() => {
  act(() => openReply([]));
  cleanup();
  localStorage.clear();
});

function sidebarThread(id: string): PluginSidebarThread {
  return {
    id,
    projectId: "project-one",
    title: `Thread ${id}`,
    titleFallback: null,
    displayTitle: `Thread ${id}`,
    parentThreadId: null,
    parentNotifications: "auto",
    lifecycleOwnerThreadId: null,
    sourceThreadId: null,
    sectionId: null,
    originKind: null,
    originPluginId: null,
    providerId: "codex",
    status: "idle",
    runtimeStatus: "idle",
    queuedWork: "none",
    hasPendingInteraction: false,
    activity: {
      workflows: 0,
      backgroundAgents: 0,
      backgroundCommands: 0,
      planMode: 0,
    },
    indicator: "none",
    indicatorLabel: null,
    isUnread: false,
    isPinned: false,
    pinnedAt: null,
    pinSortKey: null,
    isArchived: false,
    archivedAt: null,
    href: `/projects/project-one/threads/${id}`,
    isHidden: false,
    environment: null,
    host: {
      id: "host-one",
      name: "Laptop",
      experimental_icon: "machine:unknown",
    },
    createdAt: 1,
    updatedAt: 1,
    lastReadAt: 1,
    latestAttentionAt: 1,
    experimental_statusChangedAt: 0,
  };
}

const MODELS: Record<string, string> = { a: "gpt-sol", b: "gpt-astra" };

function mountReply(send: (args: { threadId: string }) => Promise<unknown>) {
  const rendered = renderSlot(
    { component: Overlay },
    {},
    {
      sidebarThreads: { threads: [sidebarThread("a"), sidebarThread("b")] },
      sdk: {
        threads: {
          send: async (args) => {
            await send(args);
            return { ok: true, delivery: "sent", messageSequence: 1 };
          },
          defaultExecutionOptions: async ({ threadId }) => ({
            model: MODELS[threadId] ?? "gpt-sol",
            reasoningLevel: "medium",
            serviceTier: "default",
            permissionMode: "auto",
            source: "client/thread/start",
          }),
        },
      },
    },
  );
  act(() => openReply(["a", "b"]));
  return rendered;
}

async function typeAndSend(text: string): Promise<void> {
  fireEvent.change(await screen.findByTestId("bb-follow-up-composer-input"), {
    target: { value: text },
  });
  await waitFor(() =>
    expect(screen.getByTestId("bb-provider-model-picker").dataset.mixed).toBe(
      "true",
    ),
  );
  fireEvent.click(screen.getByTestId("bb-follow-up-composer-submit"));
}

function sendCalls(rendered: ReturnType<typeof mountReply>) {
  return rendered.inspection.sdkCalls
    .filter((call) => call.method === "threads.send")
    .map((call) => call.args[0]);
}

describe("reply to several threads", () => {
  it("sends to every thread and keeps each thread's own model until one is picked", async () => {
    const rendered = mountReply(async () => {});
    await typeAndSend("Check CI");

    await waitFor(() => expect(sendCalls(rendered)).toHaveLength(2));
    expect(sendCalls(rendered)).toEqual([
      {
        threadId: "a",
        input: [{ type: "text", text: "Check CI", mentions: [] }],
        mode: "queue-if-active",
      },
      {
        threadId: "b",
        input: [{ type: "text", text: "Check CI", mentions: [] }],
        mode: "queue-if-active",
      },
    ]);
    await waitFor(() =>
      expect(screen.queryByTestId("bb-follow-up-composer")).toBeNull(),
    );
  });

  it("sends a picked model to every thread", async () => {
    const rendered = mountReply(async () => {});
    fireEvent.change(await screen.findByTestId("bb-follow-up-composer-input"), {
      target: { value: "Use one model" },
    });
    await waitFor(() =>
      expect(screen.getByTestId("bb-provider-model-picker").dataset.mixed).toBe(
        "true",
      ),
    );
    fireEvent.change(screen.getByLabelText("Model"), {
      target: { value: "gpt-astra" },
    });
    fireEvent.click(screen.getByText("Apply execution selection"));
    expect(screen.getByTestId("bb-provider-model-picker").dataset.mixed).toBe(
      "false",
    );
    fireEvent.click(screen.getByTestId("bb-follow-up-composer-submit"));

    await waitFor(() => expect(sendCalls(rendered)).toHaveLength(2));
    for (const call of sendCalls(rendered)) {
      expect(call).toMatchObject({
        model: "gpt-astra",
        reasoningLevel: "medium",
      });
    }
  });

  it("keeps the message and only the threads that failed after a partial failure", async () => {
    mountReply(async ({ threadId }) => {
      if (threadId === "b") throw new Error("Thread is archived");
    });
    await typeAndSend("Check CI");

    await waitFor(() =>
      expect(
        screen.getByTestId("bb-follow-up-composer").dataset.threadIds,
      ).toBe("b"),
    );
    expect(
      (screen.getByTestId("bb-follow-up-composer-input") as HTMLTextAreaElement)
        .value,
    ).toBe("Check CI");
  });
});

describe("the selection menu entry", () => {
  const targets = [
    { id: "a", archivedAt: null },
    { id: "b", archivedAt: null },
    { id: "c", archivedAt: 5 },
  ] as unknown as PluginThreadActionTarget[];

  it("is hidden while the experiment is off", () => {
    expect(
      action.experimental_bulkItem?.({
        ...experimental_makeActionContext(),
        threads: targets,
        data: false,
      }),
    ).toBeNull();
  });

  it("opens the reply for the selection's unarchived threads", async () => {
    mountReply(async () => {});
    act(() => openReply([]));
    const item = action.experimental_bulkItem?.({
      ...experimental_makeActionContext(),
      threads: targets,
      data: true,
    });
    expect(item?.label).toBe("Reply to 2 threads");
    void item?.run({ requestRename: () => {} });
    await waitFor(() =>
      expect(
        screen.getByTestId("bb-follow-up-composer").dataset.threadIds,
      ).toBe("a,b"),
    );
  });
});
