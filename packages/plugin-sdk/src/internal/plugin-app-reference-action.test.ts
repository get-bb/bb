import { describe, expect, it } from "vitest";
import type { ExperimentalReferenceActionRegistration } from "../app-contract.js";
import { collectPluginAppRegistrations } from "./plugin-app-collector.js";
import { loadPluginApp } from "../testing/app.js";
import {
  definePluginApp,
  experimental_REFERENCE_ACTION_GROUPS,
} from "../app.js";

function collect(...registrations: ExperimentalReferenceActionRegistration[]) {
  return collectPluginAppRegistrations({
    __bbPluginApp: true,
    setup(app) {
      for (const registration of registrations) {
        app.slots.experimental_referenceAction(registration);
      }
    },
  }).referenceActions;
}

const item = () => null;

describe("experimental_referenceAction", () => {
  it("keeps the fields it was given and leaves unset ones out", () => {
    expect(
      collect(
        {
          id: "save",
          title: "Save",
          icon: "Pin",
          group: "3_save",
          order: 5,
          item,
        },
        { id: "plain", title: "Plain", item },
      ),
    ).toEqual([
      {
        id: "save",
        title: "Save",
        icon: "Pin",
        group: "3_save",
        order: 5,
        item,
      },
      { id: "plain", title: "Plain", item },
    ]);
  });

  it("rejects a missing item, a bad order, an empty title or group, and a repeated id", () => {
    const register =
      (
        fields: Partial<
          Record<keyof ExperimentalReferenceActionRegistration, unknown>
        >,
      ) =>
      () =>
        collect({
          id: "action",
          title: "Action",
          item,
          ...(fields as Partial<ExperimentalReferenceActionRegistration>),
        });
    expect(register({ item: undefined })).toThrow(/"item" must be a function/);
    expect(register({ order: Number.NaN })).toThrow(/"order".*finite number/);
    expect(register({ title: "" })).toThrow(/title/);
    expect(register({ group: "" })).toThrow(/group/);
    expect(register({ id: "Not An Id" })).toThrow(/id/);
    expect(() =>
      collect(
        { id: "same", title: "A", item },
        { id: "same", title: "B", item },
      ),
    ).toThrow(/same/);
  });

  it("is captured by loadPluginApp with bb's groups", async () => {
    const app = await loadPluginApp(
      definePluginApp((app) => {
        app.slots.experimental_referenceAction({
          id: "pin",
          title: "Pin",
          group: experimental_REFERENCE_ACTION_GROUPS.save,
          item: ({ reference }) =>
            reference.kind === "file"
              ? { label: `Pin ${reference.path}`, run() {} }
              : null,
        });
      }),
    );
    expect(experimental_REFERENCE_ACTION_GROUPS).toEqual({
      open: "1_open",
      copy: "2_copy",
      save: "3_save",
    });
    const [registration] = app.referenceActions;
    expect(registration).toMatchObject({ id: "pin", group: "3_save" });
  });
});
