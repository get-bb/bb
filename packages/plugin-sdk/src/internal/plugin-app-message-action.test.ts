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
