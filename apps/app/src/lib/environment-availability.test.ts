import { describe, expect, it } from "vitest";
import { makeEnvironment, makeHost } from "@bb/test-helpers/domain-fixtures";
import { environmentUnavailableLabel } from "./environment-availability";

const READY = makeEnvironment({ status: "ready" });
const RUNNING = makeHost({ status: "connected" });

function hostIn(phase: "suspended" | "suspending" | "resuming" | "removing") {
  return makeHost({
    status: "disconnected",
    lifecycle: { ...RUNNING.lifecycle, phase, suspendedAt: 1 },
  });
}

describe("environmentUnavailableLabel", () => {
  it("is null only for a ready environment on a connected, running machine", () => {
    expect(environmentUnavailableLabel(READY, RUNNING)).toBeNull();
  });

  it.each([
    ["Offline", READY, makeHost({ status: "disconnected" })],
    ["Offline", READY, null],
    ["Paused", READY, hostIn("suspended")],
    ["Pausing", READY, hostIn("suspending")],
    ["Resuming", READY, hostIn("resuming")],
    ["Removing", READY, hostIn("removing")],
    ["Provisioning", makeEnvironment({ status: "provisioning" }), RUNNING],
    ["Provisioning", makeEnvironment({ status: "creating" }), RUNNING],
    ["Failed", makeEnvironment({ status: "error" }), RUNNING],
    ["Removed", makeEnvironment({ status: "destroyed" }), RUNNING],
    [
      "Machine removed",
      makeEnvironment({ status: "ready", hostLifecycle: "removed" }),
      null,
    ],
  ])("says %s", (label, environment, host) => {
    expect(environmentUnavailableLabel(environment, host)).toBe(label);
  });

  it("names the environment's own state before its machine's", () => {
    expect(
      environmentUnavailableLabel(
        makeEnvironment({ status: "provisioning" }),
        hostIn("suspended"),
      ),
    ).toBe("Provisioning");
  });
});
