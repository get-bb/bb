// @vitest-environment jsdom
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { makeTask, rpcInput } from "../../test-fixtures.js";
import { threadsChangedTags } from "../../shared/tags";

if (!window.matchMedia) {
  window.matchMedia = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  });
}

const app = await loadPluginApp(() => import("../../app"));

afterEach(cleanup);

const PROJECT_ID = "01HZZZZZZZZZZZZZZZZZZZZZP1";
const TASK_ID = "01HZZZZZZZZZZZZZZZZZZZZZT5";
const THREAD_ROW_ID = "01HZZZZZZZZZZZZZZZZZZZZZR1";

const task = makeTask({
  id: TASK_ID,
  projectId: PROJECT_ID,
  number: 5,
  key: "TSK-5",
  title: "Ship the PR pill",
  position: 1,
});

function taskThreadRow(id: string, threadId: string, title: string) {
  return {
    id,
    taskId: TASK_ID,
    threadId,
    presetName: "Attached",
    title,
    liveStatus: "working",
    attachedAt: "2026-07-15T00:00:00.000Z",
    updatedAt: "2026-07-15T00:00:00.000Z",
  };
}

function detailRpc(overrides: Record<string, unknown> = {}) {
  return {
    listProjects: () => ({
      projects: [
        {
          id: PROJECT_ID,
          name: "Tasks Plugin",
          prefix: "TSK",
          nextTaskNumber: 6,
          color: "blue",
          folderId: null,
          linkedBbProjectId: null,
          createdAt: "2026-07-15T00:00:00.000Z",
        },
      ],
    }),
    listFolders: () => ({ folders: [] }),
    listPresets: () => ({ presets: [] }),
    sidebarSummary: () => ({ projects: [] }),
    getTaskByKey: () => ({ task }),
    listTasks: (input: unknown) =>
      input !== null && rpcInput(input).parentTaskId
        ? { tasks: [] }
        : { tasks: [task] },
    listLabels: () => ({ labels: [] }),
    listAttachments: () => ({ attachments: [] }),
    listTaskThreads: () => ({
      taskThreads: [taskThreadRow(THREAD_ROW_ID, "thr_worker000", "Worker")],
    }),
    listTaskPullRequests: () => ({
      pullRequests: [],
      unavailableThreadIds: [],
    }),
    listComments: () => ({ comments: [] }),
    listBbProjects: () => ({ bbProjects: [] }),
    ...overrides,
  };
}

describe("task detail pull request pills", () => {
  it("detaches a thread from its card after confirmation and refreshes when the server invalidates", async () => {
    let detached = false;
    const slot = renderSlot(
      app.navPanels[0]!,
      { subPath: "task/TSK-5" },
      {
        rpc: detailRpc({
          listTaskThreads: () => ({
            taskThreads: detached
              ? []
              : [taskThreadRow(THREAD_ROW_ID, "thr_worker000", "Worker")],
          }),
          taskThreadsDetach: (input: unknown) => {
            detached = true;
            return { threadId: rpcInput(input).threadId };
          },
        }),
      },
    );

    fireEvent.click(await slot.findByRole("button", { name: "Detach Worker" }));
    fireEvent.click(await slot.findByRole("button", { name: "Detach" }));

    await waitFor(() => {
      expect(slot.rpcCalls).toContainEqual({
        method: "taskThreadsDetach",
        input: { taskId: TASK_ID, threadId: "thr_worker000" },
      });
    });
    await slot.behavior.experimental_invalidateRpc(threadsChangedTags(TASK_ID));
    await waitFor(() => expect(slot.queryByText("Worker")).toBeNull());
  });

  it("revalidates PR state on window focus without a task-thread mutation", async () => {
    const basePullRequest = {
      url: "https://github.com/acme/bb/pull/12",
      number: 12,
      title: "Ship the PR pill",
      updatedAt: "2026-07-16T10:00:00.000Z",
      threadIds: ["thr_worker000"],
    };
    let lookupCount = 0;
    const slot = renderSlot(
      app.navPanels[0]!,
      { subPath: "task/TSK-5" },
      {
        rpc: detailRpc({
          listTaskPullRequests: () => {
            lookupCount += 1;
            return {
              pullRequests: [
                {
                  ...basePullRequest,
                  state: lookupCount === 1 ? "open" : "merged",
                },
              ],
              unavailableThreadIds: [],
            };
          },
        }),
      },
    );

    await slot.findByRole("link", {
      name: "Pull request #12: Ship the PR pill (Open)",
    });

    window.dispatchEvent(new Event("focus"));

    await waitFor(() => {
      expect(
        slot.getByRole("link", {
          name: "Pull request #12: Ship the PR pill (Merged)",
        }),
      ).toBeTruthy();
    });
  });

  it("coalesces same-turn reentry and reuses attemptId across failed retries until success", async () => {
    let rejectPending: ((reason: Error) => void) | undefined;
    let callIndex = 0;

    const slot = renderSlot(
      app.navPanels[0]!,
      { subPath: "task/TSK-5" },
      {
        rpc: detailRpc({
          listPresets: () => ({
            presets: [
              {
                id: "01HZZZZZZZZZZZZZZZZZZZZZPR",
                name: "Worker preset",
                providerId: "claude-code",
                modelId: "claude-sonnet-5",
                reasoningLevel: "high",
                serviceTier: null,
                permissionMode: "full",
                environmentKind: "project-default",
                baseBranch: null,
                machineId: null,
                instructions: "",
                builtin: false,
                createdAt: "2026-07-15T00:00:00.000Z",
              },
            ],
          }),
          delegate: () => {
            callIndex += 1;
            if (callIndex === 1) {
              return new Promise<{ threadId: string }>((_resolve, reject) => {
                rejectPending = reject;
              });
            }
            if (callIndex === 2) {
              return Promise.resolve({ threadId: "thr_replayed" });
            }
            return Promise.resolve({ threadId: "thr_second" });
          },
        }),
      },
    );

    const [dispatchButton] = await slot.findAllByRole("button", {
      name: "Worker preset",
    });

    await act(async () => {
      fireEvent.click(dispatchButton!);
      fireEvent.click(dispatchButton!);
    });

    const firstDelegateCalls = slot.rpcCalls.filter(
      (call) => call.method === "delegate",
    );
    expect(firstDelegateCalls).toHaveLength(1);
    const firstAttemptId = rpcInput(firstDelegateCalls[0]!.input).attemptId;
    expect(typeof firstAttemptId).toBe("string");

    await act(async () => {
      rejectPending?.(new Error("RPC transport lost"));
    });

    await waitFor(() => {
      expect(
        slot
          .getAllByRole("button", { name: "Worker preset" })[0]!
          .hasAttribute("disabled"),
      ).toBe(false);
    });

    fireEvent.click(slot.getAllByRole("button", { name: "Worker preset" })[0]!);

    await waitFor(() => {
      expect(
        slot.rpcCalls.filter((call) => call.method === "delegate"),
      ).toHaveLength(2);
    });
    const retryInput = rpcInput(
      slot.rpcCalls.filter((call) => call.method === "delegate")[1]!.input,
    );
    expect(retryInput.attemptId).toBe(firstAttemptId);

    fireEvent.click(slot.getAllByRole("button", { name: "Worker preset" })[0]!);

    await waitFor(() => {
      expect(
        slot.rpcCalls.filter((call) => call.method === "delegate"),
      ).toHaveLength(3);
    });
    const nextInput = rpcInput(
      slot.rpcCalls.filter((call) => call.method === "delegate")[2]!.input,
    );
    expect(typeof nextInput.attemptId).toBe("string");
    expect(nextInput.attemptId).not.toBe(firstAttemptId);
  });
});
