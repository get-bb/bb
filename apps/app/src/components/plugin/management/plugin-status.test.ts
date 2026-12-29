import { describe, expect, it } from "vitest";
import {
  EMPTY_PLUGIN_UPDATE_STATE,
  type PluginListItem,
  type PluginUpdateState,
} from "@/hooks/queries/plugin-settings-queries";
import { pluginRowSignals } from "./plugin-status";
import { makePluginListItem } from "@/test/fixtures/plugins";

function plugin(
  updateState: Partial<PluginUpdateState> = {},
  overrides: Partial<PluginListItem> = {},
): PluginListItem {
  return makePluginListItem({
    id: "linear",
    source: "npm:@example/linear@^1.6.0",
    rootDir: "/plugins/linear",
    version: "1.6.2",
    name: null,
    provenance: "catalog",
    catalogEntryId: "linear",
    publisherLabel: "BB Community",
    sourceDisplay: "npm · @bb-plugins/linear · tracks compatible",
    updateState: { ...EMPTY_PLUGIN_UPDATE_STATE, ...updateState },
    ...overrides,
  });
}

describe("pluginRowSignals", () => {
  it("badges an available compatible update", () => {
    expect(
      pluginRowSignals(
        plugin({ availableVersion: "1.7.0", availableLabel: "1.7.0" }),
      ),
    ).toEqual({ status: null, update: { kind: "update", version: "1.7.0" } });
  });

  it("never badges a newer-but-incompatible release", () => {
    expect(
      pluginRowSignals(
        plugin({
          blockedVersion: "1.9.0",
          blockedLabel: "1.9.0",
          blockedReasons: ["requires bb >= 0.15"],
        }),
      ),
    ).toEqual({ status: null, update: null });
  });

  it("surfaces an update-source security refusal", () => {
    expect(
      pluginRowSignals(
        plugin({
          outcome: "unavailable",
          detail:
            "The cached checkout does not prove that this ref was a branch.",
        }),
      ),
    ).toEqual({
      status: {
        kind: "status",
        icon: "AlertTriangle",
        label: "Needs attention",
        tone: "warning",
        detail:
          "The cached checkout does not prove that this ref was a branch.",
      },
      update: null,
    });
  });

  it("names a rolled-back update and lets it outrank an available update", () => {
    expect(
      pluginRowSignals(
        plugin({
          availableVersion: "1.7.0",
          availableLabel: "1.7.0",
          lastFailure: {
            version: "1.7.0",
            label: "1.7.0",
            at: 1,
            detail: "boom",
          },
        }),
      ),
    ).toEqual({
      status: {
        kind: "status",
        icon: "RotateCcw",
        label: "Update failed",
        tone: "error",
        detail: "boom",
      },
      update: null,
    });
  });

  it("badges a reviewable release outside the range next to an earlier failure", () => {
    expect(
      pluginRowSignals(
        plugin({
          lastFailure: { version: "2.0.0", label: "2.0.0", at: 1, detail: "" },
          rangeUpgrade: {
            currentRange: "^1.6.0",
            range: "^2.0.0",
            basis: "catalog",
            candidate: { version: "2.1.0", label: "2.1.0", display: "2.1.0" },
            breaking: true,
            reasons: [],
          },
        }),
      ),
    ).toMatchObject({
      status: { kind: "status", label: "Update failed" },
      update: { kind: "update", version: "2.1.0" },
    });
  });

  it.each([
    ["standby", "Standby", "muted"],
    ["waiting", "Waiting", "warning"],
    ["active", "Degraded", "warning"],
  ] as const)("shows a plugin that is %s as %s", (state, label, tone) => {
    const detail = "Waiting for setting token";
    expect(
      pluginRowSignals(
        plugin(
          {},
          {
            status: "degraded",
            statusDetail: detail,
            context: { state, provides: [], requires: [], missing: [] },
          },
        ),
      ).status,
    ).toMatchObject({ label, tone, detail });
  });
});
