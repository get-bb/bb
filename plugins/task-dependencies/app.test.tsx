// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { fakeService } from "@get-bb/plugin/testing";
import { addedTo, loadPluginApp, renderSlot } from "@get-bb/plugin/testing/app";
import { Tasks, TasksView } from "bb-plugin-tasks/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TaskDependencies, type LinkedTask } from "./contract.js";
import { makeTask } from "./test-task.js";

const [schema, release] = [makeTask(1), makeTask(2)].map(
  ({ id, key, title, status }): LinkedTask => ({ id, key, title, status }),
) as [LinkedTask, LinkedTask];

afterEach(cleanup);

async function open(
  slot: "detailSection" | "rowBadge",
  { blockedBy = [] as LinkedTask[], blocks = [] as LinkedTask[] } = {},
) {
  const links = { blockedBy, blocks };
  const add = vi.fn((_id: string, { blockerId }: { blockerId: string }) => {
    if (blockerId === release.id) throw new Error("ABC-2 already waits for it");
    links.blockedBy = [schema];
    dependencies.refresh("links");
    return null;
  });
  const remove = vi.fn(async (): Promise<null> => {
    throw new Error("The server is offline");
  });
  const dependencies = fakeService(TaskDependencies, {
    links: () => links,
    blocked: (): Record<string, string[]> =>
      links.blockedBy.length ? { [release.id]: ["ABC-1"] } : {},
    add,
    remove,
  });
  const tasks = fakeService(Tasks, {
    byKey: (key: string) =>
      [makeTask(1), makeTask(2)].find((task) => task.key === key) ?? null,
  });
  const openTask = vi.fn();
  const app = await loadPluginApp(() => import("./app.js"), {
    pluginId: "bb--task-dependencies",
  });
  const [item] = addedTo(app, TasksView, slot);
  renderSlot(
    item!,
    { taskId: release.id },
    {
      pluginId: "bb--task-dependencies",
      services: [dependencies, tasks, fakeService(TasksView, { openTask })],
    },
  );
  return { add, openTask, remove };
}

describe("dependencies on a task", () => {
  it("adds a blocker by its key and opens it", async () => {
    const { add, openTask } = await open("detailSection");
    const input = screen.getByLabelText("Blocked by task");
    fireEvent.change(input, { target: { value: "abc-1" } });
    fireEvent.submit(input);
    fireEvent.click(await screen.findByText("ABC-1"));
    expect(add.mock.calls[0]).toEqual([
      release.id,
      { blockerId: schema.id },
      expect.anything(),
    ]);
    expect(openTask).toHaveBeenCalledWith("ABC-1");
    expect(input).toHaveProperty("value", "");
  });

  it("says why a blocker was not added, and keeps the key", async () => {
    await open("detailSection");
    const input = screen.getByLabelText("Blocked by task");
    fireEvent.change(input, { target: { value: "abc-9" } });
    fireEvent.submit(input);
    await screen.findByText("There is no task abc-9");
    fireEvent.change(input, { target: { value: "abc-2" } });
    fireEvent.submit(input);
    await screen.findByText(/ABC-2 already waits for it/);
    expect(input).toHaveProperty("value", "abc-2");
  });

  it("puts a blocker back when it could not be removed", async () => {
    await open("detailSection", { blockedBy: [schema] });
    fireEvent.click(await screen.findByLabelText("Remove link to ABC-1"));
    await waitFor(() => expect(screen.queryByText("ABC-1")).toBeNull());
    await screen.findByText(/The server is offline/);
    expect(screen.getByText("ABC-1")).toBeTruthy();
  });

  it("marks only a task that is blocked", async () => {
    await open("rowBadge", { blockedBy: [schema] });
    expect((await screen.findByText("Blocked")).title).toBe("Blocked by ABC-1");
    cleanup();
    await open("rowBadge");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText("Blocked")).toBeNull();
  });
});
