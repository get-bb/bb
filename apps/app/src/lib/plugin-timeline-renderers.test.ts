import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginTimelineRendererProps } from "@get-bb/plugin-sdk";
import {
  getPluginSlotSnapshot,
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "./plugin-slots";
import { resolveTimelineRenderer } from "./plugin-slot-resolvers";
import { makePluginRegistrationSet as registrationSet } from "@/test/fixtures/plugins";

function Renderer(_props: PluginTimelineRendererProps) {
  return null;
}

afterEach(() => {
  resetPluginSlotStoreForTest();
  vi.restoreAllMocks();
});

describe("experimental_timelineRenderer slots", () => {
  it("keeps a plugin's own kinds and drops a kind in another plugin's namespace", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    setPluginSlotRegistrations(
      "echo-provider",
      registrationSet({
        timelineRenderers: [
          { kind: "echo-provider/receipt", component: Renderer },
          { kind: "tool", component: Renderer },
          { kind: "provider-codex/goal", component: Renderer },
        ],
      }),
    );
    const slots = getPluginSlotSnapshot().timelineRenderers;
    expect(slots.map((slot) => slot.kind)).toEqual([
      "echo-provider/receipt",
      "tool",
    ]);
    expect(slots.every((slot) => slot.pluginId === "echo-provider")).toBe(true);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('timeline renderer for "provider-codex/goal"'),
    );
  });

  it("resolves an extension row by kind and a tool row by the thread's provider plugin", () => {
    setPluginSlotRegistrations(
      "echo-provider",
      registrationSet({
        timelineRenderers: [
          { kind: "echo-provider/receipt", component: Renderer },
          { kind: "tool", component: Renderer },
        ],
      }),
    );
    setPluginSlotRegistrations(
      "provider-codex",
      registrationSet({
        timelineRenderers: [{ kind: "tool", component: Renderer }],
      }),
    );
    const slots = getPluginSlotSnapshot().timelineRenderers;

    expect(
      resolveTimelineRenderer(slots, {
        kind: "extension",
        extensionKind: "echo-provider/receipt",
      })?.pluginId,
    ).toBe("echo-provider");
    expect(
      resolveTimelineRenderer(slots, {
        kind: "extension",
        extensionKind: "echo-provider/mood",
      }),
    ).toBeNull();

    expect(
      resolveTimelineRenderer(slots, {
        kind: "tool",
        providerPluginId: "provider-codex",
        toolName: "web_search",
      })?.pluginId,
    ).toBe("provider-codex");
    expect(
      resolveTimelineRenderer(slots, {
        kind: "tool",
        providerPluginId: "echo-provider",
        toolName: "web_search",
      })?.pluginId,
    ).toBe("echo-provider");
    expect(
      resolveTimelineRenderer(slots, {
        kind: "tool",
        providerPluginId: null,
        toolName: "web_search",
      }),
    ).toBeNull();
  });
  it("renders a plugin's own agent tool rows in any provider's thread", () => {
    setPluginSlotRegistrations(
      "provider-codex",
      registrationSet({
        timelineRenderers: [{ kind: "tool", component: Renderer }],
      }),
    );
    setPluginSlotRegistrations(
      "docs",
      registrationSet({
        timelineRenderers: [
          {
            kind: "tool",
            ownsTool: (name) => name === "docs_search",
            component: Renderer,
          },
        ],
      }),
    );
    setPluginSlotRegistrations(
      "zz-greedy",
      registrationSet({
        timelineRenderers: [
          { kind: "tool", ownsTool: () => true, component: Renderer },
        ],
      }),
    );
    setPluginSlotRegistrations(
      "broken",
      registrationSet({
        timelineRenderers: [
          {
            kind: "tool",
            ownsTool: () => {
              throw new Error("boom");
            },
            component: Renderer,
          },
        ],
      }),
    );
    const slots = getPluginSlotSnapshot().timelineRenderers;
    const resolve = (toolName: string, providerPluginId: string | null) =>
      resolveTimelineRenderer(slots, {
        kind: "tool",
        providerPluginId,
        toolName,
      })?.pluginId ?? null;

    expect(resolve("bb:docs_search", "provider-codex")).toBe("docs");
    expect(resolve("docs_search", null)).toBe("docs");
    expect(resolve("bb:other_tool", "provider-codex")).toBe("zz-greedy");
    expect(resolve("github:create_issue", "provider-codex")).toBe(
      "provider-codex",
    );
    expect(resolve("github:create_issue", null)).toBeNull();
  });

  it("does not let an ownsTool registration stand in for the provider's tool renderer", () => {
    setPluginSlotRegistrations(
      "provider-codex",
      registrationSet({
        timelineRenderers: [
          {
            kind: "tool",
            ownsTool: (name) => name === "goal",
            component: Renderer,
          },
        ],
      }),
    );
    const slots = getPluginSlotSnapshot().timelineRenderers;
    expect(
      resolveTimelineRenderer(slots, {
        kind: "tool",
        providerPluginId: "provider-codex",
        toolName: "web_search",
      }),
    ).toBeNull();
    expect(
      resolveTimelineRenderer(slots, {
        kind: "tool",
        providerPluginId: "provider-codex",
        toolName: "bb:goal",
      })?.pluginId,
    ).toBe("provider-codex");
  });
});
