import { describe, expect, it } from "vitest";
import type { PluginMessageActionRegistration } from "../app-contract.js";
import { collectPluginAppRegistrations } from "./plugin-app-collector.js";

function collect(registration: PluginMessageActionRegistration<unknown>) {
  return collectPluginAppRegistrations({
    __bbPluginApp: true,
    setup(app) {
      app.slots.messageAction(registration);
    },
  }).messageActions;
}

const run = () => {};

describe("messageAction surfaces", () => {
  it("shows an action on every surface unless it names some", () => {
    expect(
      collect({ id: "everywhere", title: "Everywhere", run })[0]
        ?.experimental_surfaces,
    ).toEqual(["thread-view", "embedded-chat"]);
    expect(
      collect({
        id: "thread-only",
        title: "Thread only",
        experimental_surfaces: ["thread-view"],
        run,
      })[0]?.experimental_surfaces,
    ).toEqual(["thread-view"]);
  });

  it("rejects an empty or unknown surface list", () => {
    const register = (experimental_surfaces: unknown) => () =>
      collect({
        id: "action",
        title: "Action",
        experimental_surfaces:
          experimental_surfaces as PluginMessageActionRegistration["experimental_surfaces"],
        run,
      });
    expect(register([])).toThrow(/experimental_surfaces/);
    expect(register(["sidebar"])).toThrow(/experimental_surfaces/);
    expect(register("thread-view")).toThrow(/experimental_surfaces/);
  });
});

describe("messageAction forms", () => {
  const item = () => null;

  it("places a run-only action inline, where it showed before items", () => {
    const plain = collect({ id: "plain", title: "Plain", run })[0];
    expect(plain).toMatchObject({ experimental_placement: "inline", run });
    expect(plain).not.toHaveProperty("experimental_group");
    expect(plain).not.toHaveProperty("experimental_order");
  });

  it("keeps the item form's functions, placement, group and order", () => {
    const useData = () => 1;
    const selectionItem = () => null;
    expect(
      collect({
        id: "narrow",
        title: "Narrow",
        experimental_placement: "menu",
        experimental_group: "3_compose",
        experimental_order: -5,
        experimental_useData: useData,
        experimental_item: item,
        experimental_selectionItem: selectionItem,
      })[0],
    ).toMatchObject({
      experimental_placement: "menu",
      experimental_group: "3_compose",
      experimental_order: -5,
      experimental_useData: useData,
      experimental_item: item,
      experimental_selectionItem: selectionItem,
    });
  });

  it("rejects a registration that mixes or lacks the two forms", () => {
    const register =
      (
        fields: Partial<Record<keyof PluginMessageActionRegistration, unknown>>,
      ) =>
      () =>
        collect({
          id: "action",
          title: "Action",
          ...(fields as Partial<PluginMessageActionRegistration>),
        });
    expect(register({})).toThrow(/or "run" alone/);
    expect(register({ run, experimental_item: item })).toThrow(
      /or "run" alone/,
    );
    expect(register({ run, experimental_useData: () => 1 })).toThrow(
      /experimental_useData/,
    );
    expect(
      register({
        experimental_placement: "menu",
        experimental_selectionItem: item,
      }),
    ).toThrow(/experimental_placement/);
  });

  it("rejects invalid placement, group, order and functions", () => {
    const register =
      (
        fields: Partial<Record<keyof PluginMessageActionRegistration, unknown>>,
      ) =>
      () =>
        collect({
          id: "action",
          title: "Action",
          experimental_item: item,
          ...(fields as Partial<PluginMessageActionRegistration>),
        });
    expect(register({ experimental_placement: "selection" })).toThrow(
      /experimental_placement/,
    );
    expect(register({ experimental_group: "" })).toThrow(/experimental_group/);
    expect(register({ experimental_group: 2 })).toThrow(/experimental_group/);
    expect(register({ experimental_order: Number.NaN })).toThrow(
      /experimental_order/,
    );
    expect(register({ experimental_item: "hidden" })).toThrow(
      /experimental_item/,
    );
    expect(register({ experimental_useData: {} })).toThrow(
      /experimental_useData/,
    );
  });
});
