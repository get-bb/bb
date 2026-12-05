import { describe, expect, it, vi } from "vitest";
import type { AppCommandId } from "@bb/domain";
import type { AppShortcutPresentation } from "@/lib/app-keybindings";
import { buildAppCommandActions } from "./palette-app-commands";

function build(
  available: readonly AppCommandId[],
  shortcuts: ReadonlyMap<AppCommandId, AppShortcutPresentation> = new Map(),
) {
  const dispatch = vi.fn();
  const actions = buildAppCommandActions({
    target: null,
    isCommandAvailable: (command) => available.includes(command),
    dispatch,
    shortcuts,
  });
  return { actions, dispatch };
}

describe("buildAppCommandActions", () => {
  it("lists only commands that apply right now", () => {
    const { actions } = build(["thread.new", "panel.toggle"]);
    expect(actions.map((action) => action.title)).toEqual([
      "New thread",
      "Toggle panel",
    ]);
  });

  it("never lists a palette-hidden command even when it is available", () => {
    const { actions } = build(["thread.jump.1", "palette.open", "thread.new"]);
    expect(actions.map((action) => action.title)).toEqual(["New thread"]);
  });

  it("buckets non-thread commands as actions without replacing their metadata group", () => {
    const { actions } = build(["panel.toggle"]);
    expect(actions[0]).toMatchObject({
      id: "app:panel.toggle",
      bucket: "Actions",
      group: "Window and layout",
    });
  });

  it("dispatches with the element that was focused before the palette opened", () => {
    const target = { id: "composer" } as unknown as EventTarget;
    const dispatch = vi.fn();
    const actions = buildAppCommandActions({
      target,
      isCommandAvailable: () => true,
      dispatch,
      shortcuts: new Map(),
    });
    actions.find((action) => action.id === "app:thread.new")?.run();
    expect(dispatch).toHaveBeenCalledWith("thread.new", target);
  });
});
