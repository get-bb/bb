// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ComposerSendMenu } from "./ComposerSendMenu";

vi.mock("@get-bb/plugin", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@get-bb/plugin")>();
  return {
    ...actual,
    ComposerView: {
      ...actual.ComposerView,
      useContributions: () => ({ sendMenuItems: [] }),
    },
  };
});

afterEach(cleanup);

function renderMenu() {
  render(
    <ComposerSendMenu
      isPointerCoarse={false}
      modifierKind="steer"
      hasInput
      canSubmit
      onSubmit={vi.fn()}
    >
      <button>Send</button>
    </ComposerSendMenu>,
  );
  return screen.getByRole("button", { name: "Send options" });
}

it("opens without locking scrolling or pointer input across the document", async () => {
  fireEvent.pointerDown(renderMenu(), { button: 0 });
  await screen.findByRole("menuitem", { name: "Steer" });

  expect(document.body.style.pointerEvents).toBe("");
  expect(document.body.hasAttribute("data-scroll-locked")).toBe(false);
});

it("returns keyboard focus to the trigger on Escape", async () => {
  const trigger = renderMenu();
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const item = await screen.findByRole("menuitem", { name: "Steer" });
  await waitFor(() => expect(document.activeElement).toBe(item));

  fireEvent.keyDown(item, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(screen.queryByRole("menu")).toBeNull();
});
