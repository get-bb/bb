// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  createRememberedPluginEntries,
  mergeRememberedPluginEntries,
} from "./remembered-plugin-entries";

const entrySchema = z.object({
  key: z.string(),
  pluginId: z.string(),
  label: z.string(),
});

afterEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe("remembered plugin entries", () => {
  it("writes a snapshot only when it differs from the stored one", () => {
    const remembered = createRememberedPluginEntries("write-once", entrySchema);
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const keysOf = () =>
      setItem.mock.calls.filter(([key]) =>
        key.startsWith("bb.remembered-plugin-entries.write-once"),
      );

    remembered.write([{ key: "a", pluginId: "p", label: "A" }]);
    remembered.write([{ key: "a", pluginId: "p", label: "A" }]);
    remembered.write([{ label: "A", pluginId: "p", key: "a" }]);
    expect(keysOf()).toHaveLength(1);

    remembered.write([{ key: "a", pluginId: "p", label: "B" }]);
    expect(keysOf()).toHaveLength(2);
    expect(remembered.read()).toEqual([
      { key: "a", pluginId: "p", label: "B" },
    ]);
  });

  it("marks remembered entries whose plugin has not registered them yet as pending", () => {
    const merged = mergeRememberedPluginEntries(
      [
        { key: "a", pluginId: "loading" },
        { key: "b", pluginId: "live" },
        { key: "c", pluginId: "settled" },
      ],
      [
        { key: "b", pluginId: "live" },
        { key: "d", pluginId: "live" },
      ],
      (pluginId) => pluginId !== "loading",
    );
    expect(merged.entries.map((entry) => entry.key)).toEqual(["a", "b", "d"]);
    expect([...merged.pendingKeys]).toEqual(["a"]);
  });

  it("reserves nothing on a first visit in a fresh browser, because only each plugin's own app code registers its rows", () => {
    const remembered = createRememberedPluginEntries("cold-visit", entrySchema);
    expect(remembered.read()).toEqual([]);
    const merged = mergeRememberedPluginEntries(
      remembered.read(),
      [],
      () => false,
    );
    expect(merged.entries).toEqual([]);
    expect(merged.pendingKeys.size).toBe(0);
  });
});
