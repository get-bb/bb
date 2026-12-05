import { DEFAULT_APP_SETTINGS } from "@bb-box/agents-protocol";
import { describe, expect, it } from "vite-plus/test";

import { settingInheritanceLayers } from "./SettingInheritance";

describe("settingInheritanceLayers", () => {
  it("marks the built-in default effective when nothing is set", () => {
    const layers = settingInheritanceLayers(
      "Laptop",
      DEFAULT_APP_SETTINGS,
      "compactIdleThreads",
    );
    expect(
      layers.map((layer) => [layer.label, layer.value, layer.effective]),
    ).toEqual([
      ["Laptop", "Inherits", false],
      ["Default", "Off", true],
    ]);
  });

  it("marks the environment's value effective over the built-in default", () => {
    const settings = { ...DEFAULT_APP_SETTINGS, compactIdleThreads: true };
    const layers = settingInheritanceLayers(
      "Laptop",
      settings,
      "compactIdleThreads",
    );
    expect(
      layers.map((layer) => [layer.label, layer.value, layer.effective]),
    ).toEqual([
      ["Laptop", "On", true],
      ["Default", "Off", false],
    ]);
  });

  it("names a new thread's model, or Automatic", () => {
    const settings = {
      ...DEFAULT_APP_SETTINGS,
      newThreadModel: { model: "anthropic/opus" },
    };
    const layers = settingInheritanceLayers(
      "Laptop",
      settings,
      "newThreadModel",
    );
    expect(layers.map((layer) => [layer.value, layer.effective])).toEqual([
      ["anthropic/opus", true],
      ["Automatic", false],
    ]);
  });
});
