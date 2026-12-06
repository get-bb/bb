// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { makeTask } from "../../test-fixtures.js";
import { projectTasksChangedTags, taskChangedTags } from "../../shared/tags";

const app = await loadPluginApp(() => import("../../app"));

afterEach(cleanup);

const PROJECT_ID = "01HZZZZZZZZZZZZZZZZZZZZZP1";
const TASK_ID = "01HZZZZZZZZZZZZZZZZZZZZZT1";

const task = makeTask({
  id: TASK_ID,
  projectId: PROJECT_ID,
  number: 4,
  key: "TSK-4",
  title: "Ship task embeds",
  status: "in_progress",
  priority: "high",
  position: 100,
});

function directiveProps(attributes: Record<string, string>) {
  return {
    attributes,
    source: `::task{key="${attributes.key ?? ""}"}`,
    message: {
      id: "msg_1",
      threadId: "thr_1",
      turnId: "turn_1",
      projectId: null,
    },
    openWorkspaceFile: null,
  };
}

function taskDetailRpc(getTaskByKey: () => { task: typeof task }) {
  return {
    getTaskByKey,
    listProjects: () => ({ projects: [] }),
    getTask: () => ({ task: null }),
    listTasks: () => ({ tasks: [] }),
    listLabels: () => ({ labels: [] }),
    listAttachments: () => ({ attachments: [] }),
    listTaskThreads: () => ({ taskThreads: [] }),
    listPresets: () => ({ presets: [] }),
    listComments: () => ({ comments: [] }),
    searchThreads: () => ({ threads: [] }),
  };
}

describe("Task directive card", () => {
  it("rejects malformed keys without calling the backend", () => {
    const malformed: Record<string, string>[] = [
      {},
      { key: "  " },
      { key: "not a key" },
    ];
    for (const attributes of malformed) {
      const slot = renderSlot(
        app.messageDirectives[0]!,
        directiveProps(attributes),
        {
          rpc: {},
        },
      );
      slot.getByText("Invalid task link. Expected a task key like TSK-4.");
      expect(slot.rpcCalls).toHaveLength(0);
      cleanup();
    }
  });

  it("offers a retry that refetches after a transport error", async () => {
    let fail = true;
    const slot = renderSlot(
      app.messageDirectives[0]!,
      directiveProps({ key: "TSK-4" }),
      {
        rpc: {
          getTaskByKey: () => {
            if (fail) throw new Error("boom");
            return { task };
          },
        },
      },
    );
    const retry = await slot.findByRole("button", { name: "Retry" });
    fail = false;
    fireEvent.click(retry);
    await slot.findByText("Ship task embeds");
  });

  it("refetches on matching invalidations and ignores unrelated ones", async () => {
    const slot = renderSlot(
      app.messageDirectives[0]!,
      directiveProps({ key: "TSK-4" }),
      {
        rpc: { getTaskByKey: () => ({ task }) },
      },
    );
    await slot.findByText("Ship task embeds");
    const calls = () =>
      slot.rpcCalls.filter((call) => call.method === "getTaskByKey").length;
    const baseline = calls();

    await slot.behavior.experimental_invalidateRpc(
      taskChangedTags({
        id: "01HZZZZZZZZZZZZZZZZZZZZZT9",
        projectId: PROJECT_ID,
      }),
    );
    await slot.behavior.experimental_invalidateRpc(
      projectTasksChangedTags("01HZZZZZZZZZZZZZZZZZZZZZP9"),
    );
    expect(calls()).toBe(baseline);

    await slot.behavior.experimental_invalidateRpc(
      taskChangedTags({ id: TASK_ID, projectId: PROJECT_ID }),
    );
    await waitFor(() => expect(calls()).toBe(baseline + 1));

    await slot.behavior.experimental_invalidateRpc(
      projectTasksChangedTags(PROJECT_ID),
    );
    await waitFor(() => expect(calls()).toBe(baseline + 2));
  });

  it("refetches an unresolved card on any task change so new tasks appear", async () => {
    let created = false;
    const slot = renderSlot(
      app.messageDirectives[0]!,
      directiveProps({ key: "TSK-4" }),
      {
        rpc: { getTaskByKey: () => ({ task: created ? task : null }) },
      },
    );
    await slot.findByText("Task not found — deleted, or its key changed");
    created = true;
    await slot.behavior.experimental_invalidateRpc(
      taskChangedTags({ id: TASK_ID, projectId: PROJECT_ID }),
    );
    await slot.findByText("Ship task embeds");
  });
});

describe("Task embed panel", () => {
  it("keeps an aliased task in the side panel until the user opens Tasks", async () => {
    const slot = renderSlot(
      app.threadPanelActions[0]!,
      { threadId: "thr_1", environment: null, params: { taskKey: "OLD-4" } },
      { rpc: taskDetailRpc(() => ({ task })) },
    );
    await slot.findByRole("textbox", { name: "Task title" });
    expect(slot.navigateCalls).toEqual([]);
    fireEvent.click(slot.getByRole("button", { name: "Open OLD-4 in Tasks" }));
    expect(slot.navigateCalls).toEqual([
      {
        method: "toPluginPanel",
        path: "tasks",
        options: { subPath: "task/OLD-4" },
      },
    ]);
  });

  it("resyncs the embedded task detail after reconnect", async () => {
    let title = "Stale embedded detail";
    const slot = renderSlot(
      app.threadPanelActions[0]!,
      { threadId: "thr_1", environment: null, params: { taskKey: "TSK-4" } },
      {
        realtimeConnectionState: "connected",
        rpc: taskDetailRpc(() => ({ task: { ...task, title } })),
      },
    );
    await slot.findByText("Stale embedded detail");

    title = "Recovered embedded detail";
    await slot.behavior.setRealtimeConnectionState("reconnecting");
    expect(slot.queryByText("Recovered embedded detail")).toBeNull();
    await slot.behavior.setRealtimeConnectionState("connected");
    await slot.findByText("Recovered embedded detail");
  });
});
