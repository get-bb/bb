import { describe, expect, it } from "vitest";
import {
  DEFAULT_WORKFLOW_SETTINGS,
  WORKFLOW_SETTING_DESCRIPTORS,
  parseStoredWorkflowSettings,
  type WorkflowSettings,
} from "./settings.js";

function rawSettings(overrides: Partial<WorkflowSettings> = {}) {
  return {
    maxActiveRuns: 4,
    maxConcurrentAgents: 8,
    maxAgentCalls: 100,
    totalRunTimeoutMs: 86_400_000,
    retentionDays: 30,
    maxNotificationBytes: 16_384,
    ...overrides,
  };
}

describe("workflow settings policy", () => {
  it("keeps descriptor defaults and immutable internal defaults aligned", () => {
    const descriptorDefaults = {
      maxActiveRuns: WORKFLOW_SETTING_DESCRIPTORS.maxActiveRuns.default,
      maxConcurrentAgents:
        WORKFLOW_SETTING_DESCRIPTORS.maxConcurrentAgents.default,
      maxAgentCalls: WORKFLOW_SETTING_DESCRIPTORS.maxAgentCalls.default,
      totalRunTimeoutMs: WORKFLOW_SETTING_DESCRIPTORS.totalRunTimeoutMs.default,
      retentionDays: WORKFLOW_SETTING_DESCRIPTORS.retentionDays.default,
      maxNotificationBytes:
        WORKFLOW_SETTING_DESCRIPTORS.maxNotificationBytes.default,
    };

    expect(parseStoredWorkflowSettings(descriptorDefaults)).toEqual(
      DEFAULT_WORKFLOW_SETTINGS,
    );
    expect(Object.isFrozen(DEFAULT_WORKFLOW_SETTINGS)).toBe(true);
  });

  it.each([
    ["fractional", 4.5],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
  ])("rejects a %s numeric value", (_category, value) => {
    expect(() =>
      parseStoredWorkflowSettings(rawSettings({ maxActiveRuns: value })),
    ).toThrow();
  });

  it.each([
    ["maxActiveRuns", 0, 33, "Maximum active runs"],
    ["maxConcurrentAgents", 0, 65, "Per-run agent concurrency"],
    ["maxAgentCalls", 0, 1001, "Maximum agent calls"],
    ["totalRunTimeoutMs", 59_999, 604_800_001, "Total run timeout"],
    ["retentionDays", 0, 3651, "Retention days"],
    ["maxNotificationBytes", 1023, 262_145, "Maximum notification bytes"],
  ] as const)(
    "enforces lower and upper bounds for %s",
    (key, below, above, label) => {
      expect(() =>
        parseStoredWorkflowSettings(rawSettings({ [key]: below })),
      ).toThrow(new RegExp(label));
      expect(() =>
        parseStoredWorkflowSettings(rawSettings({ [key]: above })),
      ).toThrow(new RegExp(label));
    },
  );

  it("round-trips current snapshots and tolerates the removed stall timeout", () => {
    expect(parseStoredWorkflowSettings(DEFAULT_WORKFLOW_SETTINGS)).toEqual(
      DEFAULT_WORKFLOW_SETTINGS,
    );
    expect(
      parseStoredWorkflowSettings({
        ...DEFAULT_WORKFLOW_SETTINGS,
        workerStallTimeoutMs: 1_800_000,
      }),
    ).toEqual(DEFAULT_WORKFLOW_SETTINGS);
    expect(() => parseStoredWorkflowSettings({ maxActiveRuns: 4 })).toThrow(
      "unexpected fields",
    );
    expect(() =>
      parseStoredWorkflowSettings({
        ...DEFAULT_WORKFLOW_SETTINGS,
        unknownPolicy: 1,
      }),
    ).toThrow("unexpected fields");
  });
});
