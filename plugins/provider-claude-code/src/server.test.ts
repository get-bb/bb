import { describe, expect, it } from "vitest";
import type { ProviderOptionsContext } from "@get-bb/plugin/server";
import {
  createFakePluginHost,
  fakeService,
  makeHostResponse,
  startPlugin,
} from "@get-bb/plugin/testing";
import { UsageSources } from "@get-bb/plugins/provider-usage";
import { experimental_createHostEntryHarness } from "@get-bb/plugin/testing/host";
import claudeCodePlugin from "../server.js";
import hostEntry from "./host.js";

async function loadClaudeCodePlugin() {
  const host = createFakePluginHost({ pluginId: "provider-claude-code" });
  await startPlugin(claudeCodePlugin, { bb: host.bb });
  const declaration = host.harness.registrations.providerRegistrations.find(
    (entry) => entry.id === "claude-code",
  );
  if (declaration === undefined) {
    throw new Error("expected Claude Code to be registered");
  }
  return { declaration, host };
}

function providerOptions(
  declaration: Awaited<ReturnType<typeof loadClaudeCodePlugin>>["declaration"],
  settings: ProviderOptionsContext["settings"],
) {
  const deriveProviderOptions = declaration.deriveProviderOptions;
  if (deriveProviderOptions === undefined) {
    throw new Error("expected Claude Code provider options");
  }
  return deriveProviderOptions({
    threadId: "thread-1",
    projectId: "project-1",
    model: "claude-sonnet-5",
    permissionMode: "accept-edits",
    settings,
  });
}

describe("the Claude Code provider settings", () => {
  it("keeps the Claude Code sandbox on by default and derives an explicit opt-out", async () => {
    const { declaration, host } = await loadClaudeCodePlugin();

    expect(
      host.harness.registrations.settingsDescriptors.sandboxEnabled,
    ).toMatchObject({ type: "boolean", default: true });
    expect(providerOptions(declaration, {}).sandboxEnabled).toBe(true);
    expect(
      providerOptions(declaration, { sandboxEnabled: false }).sandboxEnabled,
    ).toBe(false);
  });
});

describe("the Claude Code host entry", () => {
  it("answers the native-roots method the daemon calls by name", async () => {
    const harness = experimental_createHostEntryHarness(hostEntry);
    try {
      await expect(
        harness.experimental_call("resolveNativeRoots", {
          providerId: "claude-code",
          cwd: null,
        }),
      ).resolves.toMatchObject({
        skills: expect.arrayContaining([
          expect.objectContaining({ origin: "user", shape: "skills" }),
        ]),
      });
    } finally {
      await harness.experimental_dispose();
    }
  });
});

it("tells Provider Usage about its accounts when that plugin is on", async () => {
  const usage = fakeService(UsageSources);
  const { bb } = createFakePluginHost({
    pluginId: "provider-claude-code",
    sdk: {
      hosts: {
        list: async () => [
          makeHostResponse({ id: "host", status: "connected" }),
        ],
        get: async () => makeHostResponse({ id: "host", status: "connected" }),
      },
      providers: {
        list: async () => [
          {
            id: "claude-code",
            displayName: "Custom",
            pluginId: "provider-claude-code",
          },
        ],
      },
      system: {
        usageLimits: async () => ({
          "claude-code": {
            status: "ok",
            accountEmail: null,
            planLabel: "Custom",
            windows: [],
          },
        }),
      },
    },
  });
  await startPlugin(claudeCodePlugin, { bb, services: [usage] });
  const [list] = usage.listeners("list");
  const listed = await list!({});
  expect(listed.resources).toMatchObject([{ providerId: "claude-code" }]);
  const [read] = usage.listeners("read");
  await expect(
    read!({ resourceId: listed.resources[0]!.id, refresh: false }),
  ).resolves.toMatchObject({ usage: { status: "ok", planLabel: "Custom" } });
});
