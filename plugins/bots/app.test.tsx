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
import { Shell } from "@get-bb/plugin";
import { addedTo, loadPluginApp, renderSlot } from "@get-bb/plugin/testing/app";
import { ChatMessage } from "./src/chat.js";
import { AppearanceEditor } from "./src/appearance.js";
import { Preferences, ScheduledWork } from "./app.js";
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
  const [slot] = addedTo(app, Shell, "agentPresentation");
  expect(slot).toMatchObject({ providerId: "bb--bots", activity: "compact" });
  expect(slot.message).toBe(ChatMessage);
  renderSlot({ component: slot.threadHeader! }, { threadId: "saved" });
  expect(
    screen.queryByRole("button", { name: "Edit bot appearance" }),
  ).toBeNull();
});

it("groups nearby messages by speaker and reintroduces time after a pause or midnight", () => {
  const start = new Date(2026, 6, 1, 18, 0).getTime();
  const first = { id: "first", createdAt: start, role: "assistant" as const };
  const message = (
    createdAt: number,
    role: "user" | "assistant",
    previous = first,
  ) => (
    <ChatMessage
      message={{ id: "second", createdAt, role }}
      threadId="demo"
      previousMessage={previous}
      nextMessage={null}
      content="Body"
      actions={<button>Menu</button>}
    />
  );
  const { container, rerender } = render(message(start + 1000, "assistant"));
  expect(container.querySelector("[data-continued]")).toBeTruthy();
  expect(container.querySelector("time")).toBeNull();
  expect(screen.getByRole("button", { name: "Menu" })).toBeTruthy();
  rerender(message(start + 2000, "user"));
  expect(container.querySelector("[data-continued]")).toBeNull();
  expect(container.querySelector("time")).toBeNull();
  rerender(message(start + 1800000, "assistant"));
  expect(container.querySelector("time")?.dateTime).toBe(
    new Date(start + 1800000).toISOString(),
  );
  const midnight = new Date(2026, 6, 2, 0, 0).getTime();
  rerender(
    message(midnight, "assistant", { ...first, createdAt: midnight - 500 }),
  );
  expect(container.querySelector("time")?.dateTime).toBe(
    new Date(midnight).toISOString(),
  );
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
  expect(save).toHaveBeenLastCalledWith({ learned: "lemon" });
  fireEvent.click(screen.getByLabelText("Learn from conversations"));
  click("Clear learned notes");
  expect(save).toHaveBeenCalledTimes(1);
  click("Save");
  expect(save).toHaveBeenLastCalledWith({ autoMemory: false, learned: "" });
  expect(screen.getByLabelText("Memory")).toHaveProperty("value", "tea");
});

it("creates a follow-up in local time and opts out of quiet delivery without touching the recurring check", () => {
  const save = vi.fn();
  const value = {
    ...initial("bot"),
    schedule: { minutes: 10, prompt: "News" },
  };
  render(<Preferences value={value} onSave={save} onCancel={vi.fn()} />);
  expect(screen.queryByLabelText("One-time follow-up")).toBeNull();
  expect(screen.getByLabelText("Quiet check-ins")).toHaveProperty(
    "checked",
    true,
  );
  fireEvent.click(screen.getByLabelText("Quiet check-ins"));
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

it("shows pending work and can cancel only the follow-up or resume both timers", () => {
  const save = vi.fn();
  const value = {
    ...initial("bot"),
    goal: "Garden",
    paused: true,
    followUpBudget: 2,
    followUp: { at: 300000, prompt: "Check frost" },
    schedule: { minutes: 30, prompt: "Review news" },
  };
  render(<ScheduledWork value={value} onSave={save} />);
  expect(screen.getByText(/Check frost/)).toBeTruthy();
  expect(screen.getByText(/Review news/)).toBeTruthy();
  expect(screen.getByText(/Automatic follow-ups left: 2/)).toBeTruthy();
  expect(screen.getByText(/overdue follow-ups/)).toBeTruthy();
  click("Cancel follow-up");
  expect(save).toHaveBeenLastCalledWith({ followUp: null });
  click("Resume scheduled work");
  expect(save).toHaveBeenLastCalledWith({ paused: false });
});
