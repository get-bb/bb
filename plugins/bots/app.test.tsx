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
import { addedTo, loadPluginApp, renderSlot } from "@get-bb/plugin/testing/app";
import { ChatMessage } from "./src/chat.js";
import { AppearanceEditor } from "./src/appearance.js";
import { Preferences, FollowUps } from "./app.js";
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
  expect(slot).toMatchObject({ providerId: "bb--bots", activity: "compact" });
  expect(slot.message).toBe(ChatMessage);
  renderSlot({ component: slot.threadHeader! }, { threadId: "saved" });
  expect(
    screen.queryByRole("button", { name: "Edit bot appearance" }),
  ).toBeNull();
});

it("keeps actions beside each reply and adds space only at the end of a run", () => {
  const start = new Date(2026, 6, 1, 18, 0).getTime();
  const message = (
    createdAt: number,
    next: number,
    role: "assistant" | "user" = "assistant",
  ) => (
    <ChatMessage
      message={{ id: "first", createdAt, role: "assistant" }}
      threadId="demo"
      previousMessage={null}
      nextMessage={{ id: "next", createdAt: next, role }}
      content="Body"
      actions={<button>Menu</button>}
    />
  );
  const { rerender } = render(message(start, start + 1000));
  const bubble = screen.getByText("Body");
  const continues = () => bubble.parentElement?.hasAttribute("data-continues");
  expect(continues()).toBe(true);
  expect(
    bubble.nextElementSibling?.contains(
      screen.getByRole("button", { name: "Menu" }),
    ),
  ).toBe(true);
  rerender(message(start, start + 1000, "user"));
  expect(continues()).toBe(false);
  rerender(message(start, start + 1800000));
  expect(continues()).toBe(false);
  const midnight = new Date(2026, 6, 2, 0, 0).getTime();
  rerender(message(midnight - 500, midnight));
  expect(continues()).toBe(false);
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

it("offers one-time follow-ups in local time without any recurring controls", () => {
  const save = vi.fn();
  const value = initial("bot");
  render(<Preferences value={value} onSave={save} onCancel={vi.fn()} />);
  expect(screen.queryByLabelText("Recurring check-in")).toBeNull();
  expect(screen.queryByLabelText("One-time follow-up")).toBeNull();
  expect(screen.getByLabelText("Quiet follow-ups")).toHaveProperty(
    "checked",
    true,
  );
  fireEvent.click(screen.getByLabelText("Quiet follow-ups"));
  fireEvent.change(screen.getByLabelText("Ongoing goal"), {
    target: { value: " Watch for frost " },
  });
  fireEvent.click(screen.getByLabelText("One-time follow-up"));
  fireEvent.change(screen.getByLabelText("Follow up at (local time)"), {
    target: { value: "2027-01-02T09:30" },
  });
  fireEvent.change(screen.getByLabelText("Follow-up prompt"), {
    target: { value: "Check forecast" },
  });
  click("Save");
  expect(save).toHaveBeenCalledWith({
    quiet: false,
    goal: "Watch for frost",
    followUp: {
      at: new Date(2027, 0, 2, 9, 30).getTime(),
      prompt: "Check forecast",
    },
  });
});

it("preserves precise times and pause state, edits the prompt and cancels a pending follow-up", () => {
  const save = vi.fn();
  const followUp = {
    at: new Date(2027, 0, 2, 9, 30, 12, 123).getTime(),
    prompt: "Check frost",
  };
  const value = { ...initial("bot"), paused: true, goal: "Garden", followUp };
  render(<Preferences value={value} onSave={save} onCancel={vi.fn()} />);
  click("Save");
  expect(save).toHaveBeenLastCalledWith({});
  fireEvent.change(screen.getByLabelText("Follow-up prompt"), {
    target: { value: "Check rain" },
  });
  click("Save");
  expect(save).toHaveBeenLastCalledWith({
    followUp: { ...followUp, prompt: "Check rain" },
  });
  fireEvent.click(screen.getByLabelText("One-time follow-up"));
  click("Save");
  expect(save).toHaveBeenLastCalledWith({ followUp: null });
  fireEvent.change(screen.getByLabelText("Ongoing goal"), {
    target: { value: "" },
  });
  click("Save");
  expect(save).toHaveBeenLastCalledWith({ goal: "", followUp: null });
});

it("shows the pending follow-up and lets the owner cancel or resume it", () => {
  const save = vi.fn();
  const value = {
    ...initial("bot"),
    goal: "Garden",
    paused: true,
    followUpBudget: 2,
    followUp: { at: 300000, prompt: "Check frost" },
  };
  render(<FollowUps value={value} onSave={save} />);
  expect(screen.getByText(/Check frost/)).toBeTruthy();
  expect(screen.getByText(/Automatic follow-ups left: 2/)).toBeTruthy();
  expect(screen.getByText(/overdue follow-ups/)).toBeTruthy();
  click("Cancel follow-up");
  expect(save).toHaveBeenLastCalledWith({ followUp: null });
  click("Resume follow-ups");
  expect(save).toHaveBeenLastCalledWith({ paused: false });
});

it("shows just the task name and next time or status until expanded", () => {
  const item = {
    id: "one",
    revision: 4,
    title: "Brief",
    instructions: "Send a launch brief",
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
  view.rerender(<TaskLine now={1000} item={{ ...item, status: "paused" }} />);
  expect(summary.textContent).toBe("BriefPaused");
  fireEvent.click(summary);
  expect(summary.closest("details")?.open).toBe(true);
  expect(screen.getByText("Daily")).toBeTruthy();
  expect(screen.getByText(item.instructions)).toBeTruthy();
  expect(screen.getByText(/Last check/).parentElement?.textContent).toContain(
    "No blockers",
  );
  fireEvent.click(screen.getByText("History"));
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
