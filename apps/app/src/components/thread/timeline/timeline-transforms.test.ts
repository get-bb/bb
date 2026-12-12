// @vitest-environment jsdom

import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginTimelineTransformRegistration } from "@get-bb/plugin-sdk";
import {
  buildTimelineViewRows,
  createTimelineView,
  type TimelineTransform,
} from "@bb/thread-view";
import {
  commandRow,
  conversationRow,
} from "@/test/fixtures/thread-timeline-rows";
import { makePluginRegistrationSet as registrationSet } from "@/test/fixtures/plugins";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import {
  resetAllCrashedPluginSlotsForTest,
  resetCrashedPluginSlots,
} from "@/components/plugin/PluginSlotMount";
import {
  reportTimelineTransformError,
  useTimelineTransforms,
} from "./timeline-transforms";

afterEach(() => {
  vi.restoreAllMocks();
  resetPluginSlotStoreForTest();
  resetAllCrashedPluginSlotsForTest();
});

function registeredTransforms(
  plugins: Record<string, PluginTimelineTransformRegistration[]>,
): readonly TimelineTransform[] {
  for (const [pluginId, timelineTransforms] of Object.entries(plugins)) {
    setPluginSlotRegistrations(
      pluginId,
      registrationSet({ timelineTransforms }),
    );
  }
  return renderHook(() => useTimelineTransforms()).result.current;
}

function buildRows(transforms: readonly TimelineTransform[]) {
  const view = createTimelineView({
    transforms,
    thread: { id: "thr_1", providerId: "codex" },
    activeTurnDisplay: "rows",
    onTransformError: reportTimelineTransformError,
  });
  return buildTimelineViewRows(
    view,
    [
      conversationRow({ id: "u1", role: "user", text: "go" }),
      commandRow({ id: "c1", command: "ls" }),
      commandRow({ id: "c2", command: "pnpm test" }),
      conversationRow({ id: "a1", text: "done" }),
    ],
    { scope: "top-level", running: false },
  );
}

describe("useTimelineTransforms", () => {
  it("runs bb's own folding first, then the plugins' in plugin-id order", () => {
    const transforms = registeredTransforms({
      "z-plugin": [{ id: "last", transform: () => undefined }],
      "a-plugin": [{ id: "first", transform: () => undefined }],
    });
    expect(
      transforms.map((transform) => `${transform.pluginId}/${transform.id}`),
    ).toEqual(["bb--core/fold-work", "a-plugin/first", "z-plugin/last"]);
  });

  it("skips a transform that crashed until its plugin reloads", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const transform = vi.fn(() => {
      throw new Error("boom");
    });
    const transforms = registeredTransforms({
      broken: [{ id: "broken", transform }],
    });

    expect(buildRows(transforms).map((row) => row.kind)).toEqual([
      "conversation",
      "step-summary",
      "conversation",
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("broken");
    expect(String(warn.mock.calls[0]?.[0])).toContain("boom");

    buildRows(transforms);
    expect(transform).toHaveBeenCalledTimes(1);

    resetCrashedPluginSlots("broken");
    buildRows(transforms);
    expect(transform).toHaveBeenCalledTimes(2);
  });
});
