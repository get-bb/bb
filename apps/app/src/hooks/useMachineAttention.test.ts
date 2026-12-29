import { describe, expect, it } from "vitest";
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import { machineAttentionIssue } from "@bb/shared-ui/machine-status";

function offlineHost(warnWhenOffline: boolean) {
  return makeHost({
    id: "host_laptop",
    name: "MacBook Air",
    status: "disconnected",
    lastSeenAt: 1_000,
    kind: "laptop",
    warnWhenOffline,
  });
}

describe("machineAttentionIssue", () => {
  it("warns about an offline machine that warns when offline", () => {
    expect(machineAttentionIssue(offlineHost(true))).toEqual({
      key: JSON.stringify(["host_laptop", "offline", 1_000]),
      label: "MacBook Air is offline",
      offline: true,
    });
  });

  it("stays quiet about an offline machine that does not warn when offline", () => {
    expect(machineAttentionIssue(offlineHost(false))).toBeNull();
  });

  it("still reports failed cleanup for a machine that does not warn when offline", () => {
    const host = makeHost({
      ...offlineHost(false),
      lifecycle: {
        phase: "removing",
        suspendedAt: null,
        message: "rm failed",
        pendingLog: "",
        teardown: {
          status: "failed",
          attempt: 2,
          needsRecovery: true,
          blockedByEnvironmentId: null,
        },
      },
    });
    expect(machineAttentionIssue(host)).toMatchObject({
      label: "MacBook Air cleanup failed",
      offline: false,
    });
  });
});
