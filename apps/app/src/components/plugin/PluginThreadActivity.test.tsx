// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  threadActivity,
  type ThreadActivityProps,
} from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { PluginThreadActivity } from "./PluginThreadActivity";

const PROPS: ThreadActivityProps = {
  threadId: "thr_1",
  workflows: [],
  backgroundTasks: [],
  todos: null,
  plan: null,
};

beforeEach(resetPluginSlotStoreForTest);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function add(component: (props: object) => React.ReactNode, target: string) {
  setPluginSlotRegistrations(
    "cards",
    makePluginRegistrationSet({
      appSlots: [
        { kind: "contribution", target, id: "card", order: 0, component },
      ],
    }),
  );
}

it("draws what a plugin adds for this place, and nothing without one", () => {
  const view = render(<PluginThreadActivity {...PROPS} />);
  expect(view.container.textContent).toBe("");
  view.unmount();

  add((props) => <p>{JSON.stringify(props)}</p>, threadActivity);
  render(<PluginThreadActivity {...PROPS} />);
  expect(screen.getByText(/thr_1/)).toBeTruthy();
});

it("leaves out what is for another place", () => {
  add(() => <p>elsewhere</p>, "tasks:header");
  render(<PluginThreadActivity {...PROPS} />);
  expect(screen.queryByText("elsewhere")).toBeNull();
});

it("shows nothing in place of a card that crashes", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  add(() => {
    throw new Error("broken card");
  }, threadActivity);
  const view = render(<PluginThreadActivity {...PROPS} />);
  expect(view.container.textContent).toBe("");
});
