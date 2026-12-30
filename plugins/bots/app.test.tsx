// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AppearanceEditor } from "./src/appearance.js";
import { Preferences } from "./app.js";
import { initial, type Look } from "./src/contract.js";

afterEach(cleanup);
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const moss: Look = [0, 0, 0, 2];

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
  expect(screen.getAllByRole("checkbox", { checked: true })).toHaveLength(8);
  expect(screen.getByText(/approve each use/)).toBeTruthy();
  toggle("Web search");
  toggle("Files");
  toggle("Browser Automation");
  toggle("Subagents");
  toggle("Subagents");
  click("Save");
  expect(save).toHaveBeenCalledWith({
    capabilities: { webSearch: false, filesystem: false, browser: false },
  });
});

it("lets an existing bot enable all tools without saving until confirmed", () => {
  const save = vi.fn().mockResolvedValue(undefined);
  const value = initial("thr_moss");
  value.capabilities.shell = false;
  value.capabilities.machines = false;
  render(<Preferences value={value} onSave={save} onCancel={vi.fn()} />);
  expect(screen.getAllByRole("checkbox", { checked: true })).toHaveLength(6);
  click("Enable all");
  expect(save).not.toHaveBeenCalled();
  expect(screen.getAllByRole("checkbox", { checked: true })).toHaveLength(8);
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
