// @vitest-environment jsdom

import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { setMembership } from "@/lib/membership";
import {
  usePluginSettingsEntries,
  usePluginSettingsSections,
} from "./usePluginSettingsSections";

const mocks = vi.hoisted(() => {
  const section = (pluginId: string, fields: object = {}) => ({
    pluginId,
    id: "s",
    generation: 1,
    component: () => null,
    ...fields,
  });
  return {
    sections: [
      section("models"),
      section("push", { experimental_access: "everyone" }),
      section("share", {
        experimental_access: "everyone",
        experimental_page: "people",
      }),
    ],
  };
});
vi.mock("@/lib/plugin-slots", () => ({
  usePluginSlotKind: () => mocks.sections,
}));

const plugin = (id: string, hasSettings: boolean) => ({
  id,
  name: id,
  icon: null,
  enabled: true,
  status: "running" as const,
  hasSettings,
});

it("shows other people only the settings that a plugin opens to them", () => {
  const plugins = [
    plugin("models", false),
    plugin("push", true),
    plugin("share", false),
    plugin("github", true),
  ];
  const read = () => ({
    pages: renderHook(() =>
      usePluginSettingsEntries(plugins),
    ).result.current.map(({ id }) => id),
    sections: renderHook(() => usePluginSettingsSections()).result.current.map(
      ({ pluginId }) => pluginId,
    ),
  });
  expect(read()).toEqual({
    pages: ["github", "models", "push"],
    sections: ["models", "push", "share"],
  });
  setMembership(true);
  expect(read()).toEqual({ pages: ["push"], sections: ["push", "share"] });
});
