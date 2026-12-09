import { describe, expect, it } from "vitest";
import type { PluginProviderOptionsContext } from "@get-bb/plugin-sdk";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import codexPlugin from "../server.js";

function loadCodexPlugin() {
  const host = createFakePluginHost({
    pluginId: "provider-codex",
    experimental_declaredIconNames: ["ultrafast"],
  });
  codexPlugin(host.bb);
  const declaration = host.harness.registrations.providerRegistrations.find(
    (entry) => entry.id === "codex",
  );
  if (declaration === undefined) {
    throw new Error("expected Codex to be registered");
  }
  return { declaration, host };
}

function providerOptions(
  declaration: ReturnType<typeof loadCodexPlugin>["declaration"],
  settings: PluginProviderOptionsContext["settings"],
) {
  const deriveProviderOptions = declaration.deriveProviderOptions;
  if (deriveProviderOptions === undefined) {
    throw new Error("expected Codex provider options");
  }
  return deriveProviderOptions({
    threadId: "thread-1",
    projectId: "project-1",
    model: "gpt-5",
    permissionMode: "accept-edits",
    settings,
  });
}

describe("the Codex provider settings", () => {
  it("leaves memoryEnabled unset unless explicitly configured", () => {
    const { declaration, host } = loadCodexPlugin();

    expect(
      host.harness.registrations.settingsDescriptors.memoryEnabled,
    ).toMatchObject({ type: "boolean" });
    expect(
      host.harness.registrations.settingsDescriptors.memoryEnabled,
    ).not.toHaveProperty("default");
    expect(providerOptions(declaration, {})).not.toHaveProperty(
      "memoryEnabled",
    );
    expect(
      providerOptions(declaration, { memoryEnabled: false }).memoryEnabled,
    ).toBe(false);
    expect(
      providerOptions(declaration, { memoryEnabled: true }).memoryEnabled,
    ).toBe(true);
  });
});
