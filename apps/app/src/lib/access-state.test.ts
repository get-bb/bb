// @vitest-environment jsdom

import type { AccessSessionResponse } from "@bb/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getAccessState,
  onSignedOut,
  readAccessStateFromAppShell,
  reportAccessError,
  resetAccessStateForTest,
  showPairingScreen,
  watchSessionOnSocketLoss,
} from "./access-state";
import { HttpError } from "./api";

afterEach(() => {
  resetAccessStateForTest();
});

function socketLossSource() {
  const listeners = new Set<() => void>();
  return {
    onSocketLost(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    loseSocket() {
      for (const listener of listeners) listener();
    },
  };
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe("readAccessStateFromAppShell", () => {
  it.each([
    ['{"authenticated":false}', "unauthenticated"],
    ['{"authenticated":false,"problem":"sharing_off"}', "sharing_off"],
    ['{"authenticated":false,"problem":"something_new"}', "unauthenticated"],
  ])("reads %s as %s", (written, reason) => {
    document.body.innerHTML = `<script type="application/json" id="bb-access">${written}</script>`;
    expect(readAccessStateFromAppShell(document)).toBe("signed-out");
    expect(getAccessState()).toEqual({ signedIn: false, reason });
  });
});

describe("watchSessionOnSocketLoss", () => {
  it("checks the session after each lost socket and shows the pairing screen only once the server says this device is signed out", async () => {
    const socket = socketLossSource();
    const signedOut = deferred<AccessSessionResponse>();
    const readSession = vi
      .fn<() => Promise<AccessSessionResponse>>()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({
        authenticated: true,
        via: "credential",
        credentialId: "acc_1",
        problem: null,
        requireSignIn: true,
      })
      .mockReturnValueOnce(signedOut.promise);
    watchSessionOnSocketLoss({
      onSocketLost: socket.onSocketLost,
      readSession,
    });

    socket.loseSocket();
    await vi.waitFor(() => expect(readSession).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(getAccessState()).toEqual({ signedIn: true });

    socket.loseSocket();
    await vi.waitFor(() => expect(readSession).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(getAccessState()).toEqual({ signedIn: true });

    await vi.waitFor(() => {
      socket.loseSocket();
      expect(readSession).toHaveBeenCalledTimes(3);
    });
    socket.loseSocket();
    socket.loseSocket();
    expect(readSession).toHaveBeenCalledTimes(3);
    expect(getAccessState()).toEqual({ signedIn: true });

    signedOut.resolve({
      authenticated: false,
      via: null,
      credentialId: null,
      problem: null,
      requireSignIn: true,
    });
    await vi.waitFor(() =>
      expect(getAccessState()).toEqual({
        signedIn: false,
        reason: "unauthenticated",
      }),
    );

    socket.loseSocket();
    expect(readSession).toHaveBeenCalledTimes(3);
  });
});

describe("onSignedOut", () => {
  it("runs once when this device goes from signed in to signed out, whichever path reports it", () => {
    const signedOut = vi.fn();
    const stop = onSignedOut(signedOut);

    reportAccessError(new Error("network down"));
    expect(signedOut).not.toHaveBeenCalled();

    showPairingScreen();
    showPairingScreen();
    expect(signedOut).toHaveBeenCalledTimes(1);

    resetAccessStateForTest();
    reportAccessError(
      new HttpError({
        status: 401,
        code: "unauthenticated",
        message: "Sign in",
      }),
    );
    expect(signedOut).toHaveBeenCalledTimes(2);

    stop();
    resetAccessStateForTest();
    showPairingScreen();
    expect(signedOut).toHaveBeenCalledTimes(2);
  });
});
