// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TaskLine } from "./src/activity.js";
import { Shell, ThreadsView } from "@get-bb/plugin";
import { fakeService } from "@get-bb/plugin/testing";
import { addedTo, loadPluginApp, renderSlot } from "@get-bb/plugin/testing/app";
import { AgentChat } from "bb-plugin-bb--agent-chat/contract";
import { parts } from "../agent-chat/src/parts.js";
import { ChatMessage, Thinking } from "./src/chat.js";
import { AppearanceEditor } from "./src/appearance.js";
import { Preferences } from "./app.js";
import { initial, type Look } from "./src/contract.js";

afterEach(cleanup);
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const enabledTools = () =>
  within(screen.getByRole("group", { name: "Tool access" })).getAllByRole(
    "checkbox",
    { checked: true },
  );
const moss: Look = [0, 0, 0, 2];

it("does not offer an appearance editor on a saved thread while Bots is off", async () => {
  const app = await loadPluginApp(() => import("./app.js"), {
    pluginId: "bb--bots",
  });
  expect(addedTo(app, ThreadsView, "contextItem")).toMatchObject([
    { id: "activity" },
  ]);
  expect(addedTo(app, ThreadsView, "infoSection").map((x) => x.id)).toEqual([
    "activity",
    "settings",
  ]);
  const [slot] = addedTo(app, Shell, "agentPresentation");
  expect(slot).toMatchObject({ providerId: "bb--bots", activity: "hidden" });
  expect(slot.message).toBe(ChatMessage);
  expect(slot.timelineFooter).toEqual(expect.any(Function));
  renderSlot({ component: slot.threadHeader! }, { threadId: "saved" });
  expect(
    screen.queryByRole("button", { name: "Edit bot appearance" }),
  ).toBeNull();
});

it("draws messages with Agent Chat and stays silent during scheduled wakes", async () => {
  const options = {
    appContext: await loadPluginApp(() => import("./app.js"), {
      pluginId: "bb--bots",
    }),
    services: [fakeService(AgentChat, parts)],
  };
  const task = {
    id: "scheduled",
    revision: 1,
    title: "Morning news",
    description: "Check the news",
    status: "active" as const,
    nextAt: 1000,
    history: [],
  };
  const status = (
    tasks: Parameters<typeof Thinking>[0]["tasks"],
    action?: string,
  ) => {
    cleanup();
    renderSlot(
      {
        component: () => (
          <Thinking tasks={tasks} portrait="face" action={action} />
        ),
      },
      {},
      options,
    );
    return screen.queryByRole("status")?.textContent;
  };
  expect(status(undefined)).toBeUndefined();
  expect(status([{ ...task, run: { startedAt: 1000 } }])).toBeUndefined();
  expect(status([{ ...task, run: null }])).toBe("faceThinking");
  expect(status([{ ...task, run: null }], "Checking your calendar")).toBe(
    "faceChecking your calendar",
  );
  expect(
    status([{ ...task, run: { startedAt: 1000 } }], "Checking the news"),
  ).toBeUndefined();
  renderSlot(
    { component: ChatMessage },
    {
      messageSeq: 2,
      Original: () => null,
      message: { id: "mine", createdAt: 1, role: "user" as const },
      threadId: "demo",
      previousMessage: null,
      nextMessage: null,
      content: "My message",
      actions: <button>Menu</button>,
    },
    options,
  );
  expect(screen.getByText("My message").hasAttribute("data-mine")).toBe(true);
  expect(screen.getByRole("button", { name: "Menu" })).toBeTruthy();
});

it("previews a new character without mutating the saved look on cancel", () => {
  const close = vi.fn();
  const save = vi.fn();
  render(
    <AppearanceEditor
      threadId="thr_moss"
      title="Moss"
      look={moss}
      onClose={close}
      onSave={save}
    />,
  );
  expect(screen.queryByRole("group", { name: "Style" })).toBeNull();
  expect(screen.queryByRole("group", { name: "Accessory" })).toBeNull();
  click("Mittens");
  click("Shuffle look");
  click("Cancel");
  expect(close).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
  expect(moss).toEqual([0, 0, 0, 2]);
});

it("keeps the draft on a failed save and commits exactly the chosen appearance on retry", async () => {
  const close = vi.fn();
  const save = vi
    .fn()
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValue(undefined);
  render(
    <AppearanceEditor
      threadId="thr_pip"
      title="Pip"
      look={moss}
      onClose={close}
      onSave={save}
    />,
  );
  for (const name of ["Mittens", "Tangerine", "Happy", "Hop", "Save"])
    click(name);
  await screen.findByRole("alert");
  expect(close).not.toHaveBeenCalled();
  click("Save");
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(save).toHaveBeenLastCalledWith([1, 3, 1, 3]);
});

it("saves only toggled tools so unrelated edits cannot restore revoked access", () => {
  const save = vi.fn().mockResolvedValue(undefined);
  const value = initial("thr_moss");
  render(<Preferences value={value} onSave={save} onCancel={vi.fn()} />);

  const toggle = (name: string) =>
    fireEvent.click(screen.getByRole("checkbox", { name }));
  expect(enabledTools()).toHaveLength(9);
  expect(screen.getByText(/enabled tools can run without asking/)).toBeTruthy();
  toggle("Web search");
  toggle("bb SDK");
  toggle("Files");
  toggle("Browser Automation");
  toggle("Subagents");
  toggle("Subagents");
  click("Save");
  expect(save).toHaveBeenCalledWith({
    capabilities: {
      bbSdk: false,
      webSearch: false,
      filesystem: false,
      browser: false,
    },
  });
});

it("lets an existing bot enable all tools without saving until confirmed", () => {
  const save = vi.fn().mockResolvedValue(undefined);
  const value = initial("thr_moss");
  value.capabilities.shell = false;
  value.capabilities.machines = false;
  render(<Preferences value={value} onSave={save} onCancel={vi.fn()} />);
  expect(enabledTools()).toHaveLength(7);
  click("Enable all");
  expect(save).not.toHaveBeenCalled();
  expect(enabledTools()).toHaveLength(9);
  click("Save");
  expect(save).toHaveBeenCalledWith({
    capabilities: { shell: true, machines: true },
  });
});

it("omits tool access when only instructions change", () => {
  const save = vi.fn().mockResolvedValue(undefined);
  render(
    <Preferences value={initial("thr_pip")} onSave={save} onCancel={vi.fn()} />,
  );
  fireEvent.change(screen.getByLabelText("Instructions"), {
    target: { value: "Be brief" },
  });
  click("Save");
  expect(save).toHaveBeenCalledWith({ persona: "Be brief" });
});

it("lets the owner edit, disable and clear automatic notes independently of memory", () => {
  const save = vi.fn();
  const value = { ...initial("bot"), memory: "tea", learned: "milk" };
  render(<Preferences value={value} onSave={save} onCancel={vi.fn()} />);
  expect(screen.getByLabelText("Learn from conversations")).toHaveProperty(
    "checked",
    true,
  );
  fireEvent.change(screen.getByLabelText("Learned notes"), {
    target: { value: "lemon" },
  });
  click("Save");
  expect(save).toHaveBeenLastCalledWith({
    learned: "lemon",
    expectedLearned: "milk",
  });
  fireEvent.click(screen.getByLabelText("Learn from conversations"));
  click("Clear learned notes");
  expect(save).toHaveBeenCalledTimes(1);
  click("Save");
  expect(save).toHaveBeenLastCalledWith({
    autoMemory: false,
    learned: "",
    expectedLearned: "milk",
  });
  expect(screen.getByLabelText("Memory")).toHaveProperty("value", "tea");
});

it("shows just the task name and next time or status until expanded", () => {
  const item = {
    id: "one",
    revision: 4,
    title: "Brief",
    description: "Send a launch brief",
    everyMinutes: 1440,
    run: null,
    nextAt: 10000,
    history: [
      { at: 300, text: "Paused" },
      { at: 200, text: "No blockers", result: true as const },
    ],
  };
  const view = render(
    <TaskLine now={1000} item={{ ...item, status: "active" }} />,
  );
  const summary = screen.getByText("Brief").closest("summary")!;
  expect(summary.textContent).toBe(
    "Brief" +
      new Date(item.nextAt).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      }),
  );
  expect(summary.closest("details")?.open).toBe(false);
  const indicator = summary.querySelector("[data-status]")!;
  expect(indicator.getAttribute("data-status")).toBe("active");
  view.rerender(<TaskLine now={1000} item={{ ...item, status: "blocked" }} />);
  expect(indicator.getAttribute("data-status")).toBe("blocked");
  expect(summary.textContent).toBe("BriefNeeds you");
  view.rerender(<TaskLine now={1000} item={{ ...item, status: "paused" }} />);
  expect(indicator.getAttribute("data-status")).toBe("paused");
  expect(summary.textContent).toBe("BriefPaused");
  fireEvent.click(summary);
  expect(summary.closest("details")?.open).toBe(true);
  expect(screen.getByText("Daily")).toBeTruthy();
  expect(screen.getByText(item.description)).toBeTruthy();
  expect(screen.getByText(/Last check/).parentElement?.textContent).toContain(
    "No blockers",
  );
  fireEvent.click(screen.getByText("History"));
  expect(screen.queryByText("Program")).toBeNull();
  expect(view.container.querySelector("pre,code")).toBeNull();
  expect(screen.getByText("History").closest("details")?.open).toBe(true);
  expect(
    view.container.querySelector("button,input,select,textarea,form"),
  ).toBeNull();
  view.rerender(<TaskLine now={1000} item={{ ...item, status: "active" }} />);
  expect(screen.getByRole("list").children).toHaveLength(2);
  expect(
    view.container.querySelector("button,input,select,textarea,form"),
  ).toBeNull();
});
