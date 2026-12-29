import { SERVER_MOVE_STEP_IDS } from "@bb/domain";
import type { ServerMoveStatus } from "@bb/server-contract";
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import { describe, expect, it } from "vitest";
import { canMoveServerHere } from "./server-move";

function move(overrides: Partial<ServerMoveStatus> = {}): ServerMoveStatus {
  return {
    moveId: "move_1",
    state: "preparing",
    mode: "connect",
    targetHostId: "host_desk",
    targetHostName: "desk",
    serverUrl: "https://sawyer.getbb.app",
    destinationStatusUrl: null,
    startedAt: 1,
    finishedAt: null,
    error: null,
    steps: SERVER_MOVE_STEP_IDS.map((id) => ({
      id,
      status: "pending",
      message: null,
    })),
    cancellable: true,
    ...overrides,
  };
}

describe("canMoveServerHere", () => {
  const eligible = makeHost({ id: "host_desk" });

  it("accepts a connected, active, persistent machine that is not the server", () => {
    expect(
      canMoveServerHere({
        host: eligible,
        primaryHostId: "host_laptop",
        move: null,
        serverMoveEnabled: true,
      }),
    ).toBe(true);
  });

  it("refuses every machine while the serverMove experiment is off", () => {
    expect(
      canMoveServerHere({
        host: eligible,
        primaryHostId: "host_laptop",
        move: null,
        serverMoveEnabled: false,
      }),
    ).toBe(false);
  });

  it.each([
    ["the server machine", { host: eligible, primaryHostId: "host_desk" }],
    [
      "an offline machine",
      {
        host: makeHost({ id: "host_desk", status: "disconnected" }),
        primaryHostId: "host_laptop",
      },
    ],
    [
      "an ephemeral sandbox",
      {
        host: makeHost({ id: "host_desk", type: "ephemeral" }),
        primaryHostId: "host_laptop",
      },
    ],
    [
      "a suspended machine",
      {
        host: makeHost({
          id: "host_desk",
          lifecycle: {
            phase: "suspended",
            suspendedAt: 1,
            message: null,
            pendingLog: "",
            teardown: null,
          },
        }),
        primaryHostId: "host_laptop",
      },
    ],
  ])("refuses %s", (_label, args) => {
    expect(
      canMoveServerHere({ ...args, move: null, serverMoveEnabled: true }),
    ).toBe(false);
  });

  it.each([
    "preparing",
    "switching",
    "recovery_required",
    "completed",
  ] as const)("refuses while a move is %s", (state) => {
    expect(
      canMoveServerHere({
        host: eligible,
        primaryHostId: "host_laptop",
        move: move({ state }),
        serverMoveEnabled: true,
      }),
    ).toBe(false);
  });

  it("allows a new move after the previous one failed", () => {
    expect(
      canMoveServerHere({
        host: eligible,
        primaryHostId: "host_laptop",
        move: move({ state: "failed" }),
        serverMoveEnabled: true,
      }),
    ).toBe(true);
  });
});
