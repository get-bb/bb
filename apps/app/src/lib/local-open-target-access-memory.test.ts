// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  type LocalOpenTargetAccess,
  useSettledLocalOpenTargetAccess,
} from "./local-open-target-access-memory";

afterEach(() => {
  window.localStorage.clear();
});

function settle(access: LocalOpenTargetAccess) {
  renderHook(() =>
    useSettledLocalOpenTargetAccess({ ...access, pending: false }),
  ).unmount();
}

function pendingAccess() {
  return renderHook(() =>
    useSettledLocalOpenTargetAccess({
      accessState: "unavailable",
      hasDaemon: false,
      pending: true,
    }),
  ).result.current;
}

describe("useSettledLocalOpenTargetAccess", () => {
  it("expects the pickers on a first visit from this computer", () => {
    expect(pendingAccess()).toEqual({
      accessState: "available",
      hasDaemon: true,
    });
  });

  it("holds the outcome this origin resolved to last time while access resolves", () => {
    settle({ accessState: "permission-required", hasDaemon: false });
    expect(pendingAccess()).toEqual({
      accessState: "permission-required",
      hasDaemon: false,
    });

    settle({ accessState: "unavailable", hasDaemon: false });
    expect(pendingAccess()).toEqual({
      accessState: "unavailable",
      hasDaemon: false,
    });
  });

  it("passes the live outcome through once it resolves", () => {
    settle({ accessState: "permission-required", hasDaemon: false });
    const { result } = renderHook(() =>
      useSettledLocalOpenTargetAccess({
        accessState: "available",
        hasDaemon: true,
        pending: false,
      }),
    );
    expect(result.current).toEqual({
      accessState: "available",
      hasDaemon: true,
    });
  });
});
