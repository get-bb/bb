// @vitest-environment jsdom

import type { BbDesktopRenewServerSessionResult } from "@bb/desktop-contract";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { PairingScreen } from "./PairingScreen";

type RenewServerSession = () => Promise<BbDesktopRenewServerSessionResult>;

function installDesktopApp(renewServerSession?: RenewServerSession): void {
  Object.defineProperty(window, "bbDesktop", {
    configurable: true,
    value: renewServerSession === undefined ? {} : { renewServerSession },
  });
}

function stubLocation() {
  const replace = vi.fn();
  vi.spyOn(window, "location", "get").mockReturnValue({
    ...window.location,
    pathname: "/threads/thr_1",
    search: "",
    hash: "",
    replace,
  });
  return replace;
}

function renderPairingScreen(): void {
  const { wrapper } = createQueryClientTestHarness();
  render(<PairingScreen reason="unauthenticated" />, { wrapper });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, "bbDesktop");
  window.sessionStorage.clear();
});

describe("PairingScreen in the desktop app", () => {
  it("asks the desktop app to renew the window's session and reloads the same page", async () => {
    const replace = stubLocation();
    const renewServerSession = vi.fn<RenewServerSession>(async () => ({
      outcome: "renewed",
    }));
    installDesktopApp(renewServerSession);

    renderPairingScreen();

    expect(screen.getByText("Reconnecting to bb…")).toBeTruthy();
    expect(screen.queryByLabelText("Pairing code")).toBeNull();
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/threads/thr_1"));
    expect(renewServerSession).toHaveBeenCalledTimes(1);
  });

  it("shows the code form when this computer has no sign-in for the server", async () => {
    const replace = stubLocation();
    installDesktopApp(async () => ({ outcome: "signed-out" }));

    renderPairingScreen();

    expect(await screen.findByLabelText("Pairing code")).toBeTruthy();
    expect(replace).not.toHaveBeenCalled();
  });

  it("keeps reconnecting while the network comes back, then reloads", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const replace = stubLocation();
    const renewServerSession = vi
      .fn<RenewServerSession>()
      .mockResolvedValueOnce({ outcome: "failed" })
      .mockRejectedValueOnce(new Error("IPC channel closed"))
      .mockResolvedValue({ outcome: "renewed" });
    installDesktopApp(renewServerSession);

    renderPairingScreen();
    await act(async () => {});
    expect(screen.getByText("Reconnecting to bb…")).toBeTruthy();
    expect(screen.queryByLabelText("Pairing code")).toBeNull();
    expect(replace).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(renewServerSession).toHaveBeenCalledTimes(3);
    expect(replace).toHaveBeenCalledWith("/threads/thr_1");
    expect(screen.queryByLabelText("Pairing code")).toBeNull();
  });

  it("lets the person sign in with a code while it keeps trying", async () => {
    stubLocation();
    installDesktopApp(async () => ({ outcome: "failed" }));

    renderPairingScreen();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Sign in with a code instead",
      }),
    );

    expect(screen.getByLabelText("Pairing code")).toBeTruthy();
  });

  it("shows the code form in a desktop app that can't renew the window's session", () => {
    stubLocation();
    installDesktopApp();

    renderPairingScreen();

    expect(screen.getByLabelText("Pairing code")).toBeTruthy();
    expect(screen.queryByText("Reconnecting to bb…")).toBeNull();
  });

  it("stops reloading when the window is still signed out right after a renewal", async () => {
    const replace = stubLocation();
    installDesktopApp(async () => ({ outcome: "renewed" }));
    renderPairingScreen();
    await waitFor(() => expect(replace).toHaveBeenCalledTimes(1));
    cleanup();

    renderPairingScreen();

    expect(await screen.findByLabelText("Pairing code")).toBeTruthy();
    expect(replace).toHaveBeenCalledTimes(1);
  });
});
