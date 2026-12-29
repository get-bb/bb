// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Threads, type Client } from "@get-bb/plugin";
import { ThreadPage, type ThreadActivityProps } from "@get-bb/plugin/bb-only";
import {
  addedTo,
  fakeInApp,
  loadPluginApp,
  renderSlot,
} from "@get-bb/plugin/testing/app";
import { backgroundCommandRow, workflowRow } from "./test-rows";

const IDLE: ThreadActivityProps = {
  threadId: "thr_test",
  workflows: [],
  backgroundTasks: [],
  todos: null,
  plan: null,
};

async function renderActivity(
  props: Partial<ThreadActivityProps>,
  stop: Client<typeof Threads, "app">["tasks"]["stop"] = async () => ({
    ok: true,
    progress: "complete",
  }),
) {
  const tasks = { stop: vi.fn(stop), list: vi.fn() };
  const core = [fakeInApp(Threads, { tasks })];
  const app = await loadPluginApp(() => import("../../app"), { core });
  const [entry] = addedTo(app, ThreadPage, "activity");
  if (!entry) throw new Error("The plugin adds no activity");
  const view = renderSlot(entry, { ...IDLE, ...props });
  const { component: Activity } = entry;
  return {
    ...view,
    stop: tasks.stop,
    show: (next: Partial<ThreadActivityProps>) =>
      view.rerender(<Activity {...IDLE} {...next} />),
  };
}

const workflow = (id: string) => workflowRow({ id, workflowName: id });
const button = (name: string) => screen.getByRole("button", { name });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the cards of what a thread is doing", () => {
  it("shows nothing for a thread that does nothing", async () => {
    const { container } = await renderActivity({});
    expect(container.textContent).toBe("");
  });

  it("puts running workflows in a stack, and opens each on its own", async () => {
    await renderActivity({
      workflows: [workflow("newest"), workflow("older")],
    });

    const stack = button("2 workflows running. Show all");
    expect(stack.getAttribute("aria-expanded")).toBe("false");
    expect(stack.textContent).toContain("newest");
    expect(
      screen.queryByRole("button", { name: "Workflow: newest" }),
    ).toBeNull();

    fireEvent.click(stack);
    const collapse = button("Collapse 2 workflows");
    expect(document.activeElement).toBe(collapse);
    fireEvent.click(button("Workflow: older"));
    expect(button("Workflow: newest").getAttribute("aria-expanded")).toBe(
      "false",
    );
    expect(button("Workflow: older").getAttribute("aria-expanded")).toBe(
      "true",
    );

    fireEvent.click(collapse);
    expect(document.activeElement).toBe(
      button("2 workflows running. Show all"),
    );
  });

  it("closes the stack when fewer than two workflows run", async () => {
    const both = [workflow("a"), workflow("b")];
    const { show } = await renderActivity({ workflows: both });
    fireEvent.click(button("2 workflows running. Show all"));
    expect(button("Collapse 2 workflows")).toBeTruthy();

    show({ workflows: both.slice(0, 1) });
    show({ workflows: both });

    expect(button("2 workflows running. Show all")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Collapse 2 workflows" }),
    ).toBeNull();
  });

  it("stops a background command, and says when that fails", async () => {
    const { stop, errorToasts } = await renderActivity(
      {
        backgroundTasks: [
          backgroundCommandRow({
            itemId: "item_1",
            description: "npm test",
            status: "pending",
            taskStatus: "running",
            stoppable: true,
          }),
        ],
      },
      () => Promise.reject(new Error("It is gone")),
    );
    fireEvent.click(button("Stop background command: npm test"));
    expect(stop).toHaveBeenCalledExactlyOnceWith("thr_test", "item_1");
    await waitFor(() =>
      expect(errorToasts).toEqual([
        {
          error: new Error("It is gone"),
          fallbackMessage: "Failed to stop background task.",
        },
      ]),
    );
  });

  it("keeps what is open while a question hides the cards", async () => {
    const todos = {
      sourceSeq: 1,
      updatedAt: 1,
      items: [{ id: "1", text: "Write the test", status: "pending" as const }],
    };
    const { show } = await renderActivity({ todos });
    fireEvent.click(button("To-do list: 0 of 1 item complete"));
    show({});
    expect(screen.queryByRole("region", { name: "To-do list" })).toBeNull();
    show({ todos });
    expect(
      button("To-do list: 0 of 1 item complete").getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("shows the plan's prompt, and leaves plan mode", async () => {
    const exit = vi.fn(async () => {});
    await renderActivity({ plan: { prompt: " find the cause ", exit } });
    expect(screen.getByText("find the cause")).toBeTruthy();
    fireEvent.click(button("Exit plan mode"));
    expect(exit).toHaveBeenCalledOnce();
  });
});
