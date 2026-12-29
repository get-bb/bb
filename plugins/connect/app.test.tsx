// @vitest-environment jsdom
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin/bb-only/testing/app";
import type { ConnectStatus } from "@/src/types";

const app = await loadPluginApp(() => import("./app"), {
  pluginId: "connect",
});
const CONNECT = "svc.connect";
const ACCOUNT = "svc.bb-account.setup";

type Handlers = Record<string, (input: unknown) => unknown>;
function under(prefix: string, handlers: Handlers): Handlers {
  return Object.fromEntries(
    Object.entries(handlers).map(([name, handle]) => [
      `${prefix}.${name}`,
      handle,
    ]),
  );
}
const connectRpc = (handlers: Handlers) => under(CONNECT, handlers);

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function status(overrides: Partial<ConnectStatus> = {}): ConnectStatus {
  return {
    state: "disconnected",
    paired: false,
    enabled: true,
    handle: null,
    url: null,
    dashboardUrl: "https://getbb.app/dashboard",
    lastError: null,
    nextRetryAt: null,
    since: 1_700_000_000_000,
    remoteClients: 0,
    lastRemoteActivityAt: null,
    shares: [],
    ...overrides,
  };
}

function fakeAccount(handlers: Handlers) {
  const calls: Array<{ method: string; input: unknown }> = [];
  const recorded = Object.fromEntries(
    Object.entries(handlers).map(([method, handle]) => [
      method,
      (input: unknown) => {
        calls.push({ method, input });
        return handle(input);
      },
    ]),
  );
  return { calls, rpc: under(ACCOUNT, recorded) };
}

const signedInAccount = {
  state: "signed-in",
  revision: 2,
  account: {
    userId: "usr_1",
    githubLogin: "sawyerhood",
    name: "Sawyer Hood",
    avatarUrl: null,
    handle: "sawyer",
    serverId: "srv_1",
    serverLabel: "workstation",
    serverUrl: "https://workstation.getbb.app",
    baseUrl: "https://getbb.app",
  },
};

function pendingLogin(state = "pending", message: string | null = null) {
  return {
    id: "login-1",
    state,
    userCode: "K7QP-2M4X",
    verificationUrl: "https://getbb.app/link?code=K7QP-2M4X",
    expiresAt: Date.now() + 600_000,
    message,
  };
}

const connected = (overrides: Partial<ConnectStatus> = {}) =>
  status({
    state: "connected",
    paired: true,
    handle: "workstation",
    url: "https://workstation.getbb.app",
    since: 1_700_000_060_000,
    ...overrides,
  });

describe("connect settings section", () => {
  it("signs in through bb account, shows the code, and waits for approval", async () => {
    let polls = 0;
    const account = fakeAccount({
      startLogin: () => pendingLogin(),
      pollLogin: () => {
        polls += 1;
        return {
          login: pendingLogin(polls > 1 ? "signed-in" : "pending"),
          status: signedInAccount,
        };
      },
    });
    let currentStatus = status();
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        openUrl: () => true,
        rpc: { ...account.rpc, ...connectRpc({ status: () => currentStatus }) },
      },
    );

    const signIn = await slot.findByRole("button", {
      name: "Sign in to your bb account",
    });
    vi.useFakeTimers();
    await act(async () => fireEvent.click(signIn));
    expect(slot.getByText("K7QP-2M4X")).toBeTruthy();
    expect(account.calls[0]).toEqual({
      method: "startLogin",
      input: { baseUrl: null },
    });
    expect(
      slot.navigateCalls.filter((call) => call.method === "openUrl"),
    ).toEqual([]);
    slot.getByText("Confirm this code on getbb.app:");
    expect(slot.getByLabelText("Sign-in code").textContent).toBe("K7QP-2M4X");
    const link = slot.getByRole("link", {
      name: /Open getbb\.app/,
    }) as HTMLAnchorElement;
    expect(link.href).toBe("https://getbb.app/link?code=K7QP-2M4X");
    expect(link.target).toBe("_blank");
    slot.getByRole("button", { name: "Cancel" });
    slot.getByText(
      "Waiting for you to approve it. You can approve from any device.",
    );

    await act(async () => vi.advanceTimersByTimeAsync(1_999));
    expect(polls).toBe(0);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(polls).toBe(1);
    expect(slot.getByText("K7QP-2M4X")).toBeTruthy();
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(polls).toBe(2);
    currentStatus = connected();
    await slot.emitRealtime(`${CONNECT}.changed`, currentStatus);
    expect(slot.getByText("Connected")).toBeTruthy();
  });

  it("backs off the sign-in poll while bb account can't be reached", async () => {
    const account = fakeAccount({
      startLogin: () => pendingLogin(),
      pollLogin: () => {
        throw new Error("tunnel offline");
      },
    });
    const polls = () =>
      account.calls.filter((call) => call.method === "pollLogin").length;
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        openUrl: () => true,
        rpc: { ...account.rpc, ...connectRpc({ status: () => status() }) },
      },
    );
    const signIn = await slot.findByRole("button", {
      name: "Sign in to your bb account",
    });
    vi.useFakeTimers();
    await act(async () => fireEvent.click(signIn));
    expect(slot.getByText("K7QP-2M4X")).toBeTruthy();
    await act(async () => vi.advanceTimersByTimeAsync(1_999));
    expect(polls()).toBe(0);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(polls()).toBe(1);
    await act(async () => vi.advanceTimersByTimeAsync(3_999));
    expect(polls()).toBe(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(polls()).toBe(2);
  });

  it("auto-submits a normalized 4-4 pairing code through bb account and applies live paired status", async () => {
    const account = fakeAccount({ redeemCode: () => signedInAccount });
    let currentStatus = status();
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        rpc: { ...account.rpc, ...connectRpc({ status: () => currentStatus }) },
      },
    );

    fireEvent.click(
      await slot.findByRole("button", { name: "Have a pairing code?" }),
    );
    fireEvent.change(slot.getByLabelText("Pairing code"), {
      target: { value: "  k7qp-2m4x  " },
    });

    await waitFor(() =>
      expect(account.calls).toContainEqual({
        method: "redeemCode",
        input: { code: "K7QP-2M4X", baseUrl: null },
      }),
    );
    expect(slot.queryByText("https://workstation.getbb.app")).toBeNull();

    currentStatus = connected();
    await slot.emitRealtime(`${CONNECT}.changed`, currentStatus);

    await slot.findByText("Connected");
    slot.getByText("https://workstation.getbb.app");
    slot.getByRole("button", { name: "Copy URL" });
  });

  it("does not auto-submit an incomplete code", async () => {
    const account = fakeAccount({ redeemCode: () => signedInAccount });
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      { rpc: { ...account.rpc, ...connectRpc({ status: () => status() }) } },
    );
    fireEvent.click(
      await slot.findByRole("button", { name: "Have a pairing code?" }),
    );
    fireEvent.change(slot.getByLabelText("Pairing code"), {
      target: { value: "K7QP-2M4" },
    });
    expect(
      (slot.getByRole("button", { name: "Pair" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(account.calls).toEqual([]);
  });

  it("groups shares by host and degrades an unreachable host's group", async () => {
    const reason = "sawyer-air is not connected right now.";
    const currentStatus = connected({
      shares: [
        {
          hostId: "host-air",
          hostName: "Sawyer Air",
          port: 5173,
          createdAt: 1,
          url: "",
          unavailableReason: reason,
        },
        {
          hostId: "host-server",
          hostName: "Workstation",
          port: 3000,
          createdAt: 2,
          url: "https://workstation--3000.getbb.app",
        },
        {
          hostId: "host-server",
          hostName: "Workstation",
          port: 8080,
          createdAt: 3,
          url: "https://workstation--8080.getbb.app",
        },
      ],
    });
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        rpc: connectRpc({
          status: () => currentStatus,
          unexpose: () => ({ removed: true, port: 5173 }),
        }),
      },
    );

    await slot.findByText("Sawyer Air");
    expect(slot.getAllByText("Workstation")).toHaveLength(1);

    expect(
      slot
        .getByText("workstation--3000.getbb.app")
        .closest("a")
        ?.getAttribute("href"),
    ).toBe("https://workstation--3000.getbb.app");
    slot.getByText(`Unavailable — ${reason}`);
    expect(
      slot.queryByRole("button", { name: "Copy share URL for port 5173" }),
    ).toBeNull();

    const machine = slot.getByRole("button", {
      name: "Workstation, 2 shared ports",
    });
    fireEvent.click(machine);
    expect(machine.getAttribute("aria-expanded")).toBe("false");
    expect(
      slot.queryByRole("link", { name: "workstation--3000.getbb.app" }),
    ).toBeNull();
    expect(slot.getAllByRole("button", { name: "Revoke" })).toHaveLength(1);
    fireEvent.click(machine);
    expect(machine.getAttribute("aria-expanded")).toBe("true");

    const revokeButtons = slot.getAllByRole("button", { name: "Revoke" });
    expect(revokeButtons).toHaveLength(3);
    fireEvent.click(revokeButtons[0]!);
    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({
        method: `${CONNECT}.unexpose`,
        input: { hostId: "host-air", port: 5173 },
      }),
    );

    const reachableRevoke = revokeButtons[1] as HTMLButtonElement;
    await waitFor(() => expect(reachableRevoke.disabled).toBe(false));
    fireEvent.click(reachableRevoke);
    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({
        method: `${CONNECT}.unexpose`,
        input: { hostId: "host-server", port: 3000 },
      }),
    );
    await waitFor(() => expect(reachableRevoke.disabled).toBe(false));

    fireEvent.click(machine);
    await slot.emitRealtime(`${CONNECT}.changed`, {
      ...currentStatus,
      shares: currentStatus.shares.filter((share) => share.port !== 8080),
    });
    const updatedMachine = slot.getByRole("button", {
      name: "Workstation, 1 shared ports",
    });
    expect(updatedMachine.getAttribute("aria-expanded")).toBe("false");
    expect(
      slot.getByRole("button", {
        name: "Revoke all (1) shared ports on Workstation",
      }).textContent,
    ).toBe("Revoke all (1)");
    expect(
      slot.queryByRole("link", { name: "workstation--3000.getbb.app" }),
    ).toBeNull();
    fireEvent.click(updatedMachine);
    slot.getByRole("link", { name: "workstation--3000.getbb.app" });
    expect(slot.queryByText(":8080")).toBeNull();
  });

  it("blocks duplicate revocations while pending and allows retry after bulk failure", async () => {
    let rejectRevoke: (error: Error) => void = () => {};
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        rpc: connectRpc({
          status: () =>
            connected({
              shares: [
                {
                  hostId: "host-server",
                  hostName: "Workstation",
                  port: 3000,
                  createdAt: 1,
                  url: "https://workstation--3000.getbb.app",
                },
              ],
            }),
          unexposeAll: () =>
            new Promise((_, reject) => {
              rejectRevoke = reject;
            }),
        }),
      },
    );
    const revokeAll = await slot.findByRole("button", {
      name: "Revoke all (1) shared ports on Workstation",
    });
    fireEvent.click(revokeAll);
    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({
        method: `${CONNECT}.unexposeAll`,
        input: { hostId: "host-server" },
      }),
    );
    expect(revokeAll.hasAttribute("disabled")).toBe(true);
    expect(
      slot.getByRole("button", { name: "Revoke" }).hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(revokeAll);
    expect(
      slot.rpcCalls.filter((call) => call.method === `${CONNECT}.unexposeAll`),
    ).toHaveLength(1);
    rejectRevoke(new Error("Could not save shared ports"));
    await slot.findByText("Could not save shared ports");
    expect(revokeAll.hasAttribute("disabled")).toBe(false);
    fireEvent.click(revokeAll);
    await waitFor(() =>
      expect(
        slot.rpcCalls.filter(
          (call) => call.method === `${CONNECT}.unexposeAll`,
        ),
      ).toHaveLength(2),
    );
    rejectRevoke(new Error("Could not save shared ports"));
    await slot.findByText("Could not save shared ports");
  });

  it("an expired mobile pairing code offers a fresh one", async () => {
    let minted = 0;
    const slot = renderSlot(
      app.settingsSections[1]!,
      {},
      {
        rpc: connectRpc({
          status: () => connected(),
          createMachineCode: () => {
            minted += 1;
            return {
              code: minted === 1 ? "AAAA-1111" : "BBBB-2222",
              expiresAt: Date.now() + (minted === 1 ? 1_200 : 600_000),
              serverUrl: "https://workstation.getbb.app",
            };
          },
        }),
      },
    );

    const addMobileDevice = await slot.findByRole("button", {
      name: "Add mobile device",
    });
    vi.useFakeTimers();
    await act(async () => fireEvent.click(addMobileDevice));
    expect(slot.getByText("AAAA-1111")).toBeTruthy();
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(slot.queryByText("Code expired")).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(slot.getByText("Code expired")).toBeTruthy();
    expect(
      slot.queryByRole("button", { name: "Copy pairing code" }),
    ).toBeNull();
    await act(async () => {
      fireEvent.click(
        slot.getByRole("button", { name: "Generate a new code" }),
      );
    });
    expect(slot.getByText("BBBB-2222")).toBeTruthy();
    expect(slot.queryByText("AAAA-1111")).toBeNull();
    slot.getByText(/Code expires in/);
  });

  it("starts sign-in again when a failed sign-in is retried", async () => {
    const account = fakeAccount({
      startLogin: () => pendingLogin(),
      pollLogin: () => ({
        login: pendingLogin("denied"),
        status: signedInAccount,
      }),
    });
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        openUrl: () => true,
        rpc: { ...account.rpc, ...connectRpc({ status: () => status() }) },
      },
    );
    const loginStarts = () =>
      account.calls.filter((call) => call.method === "startLogin").length;

    fireEvent.click(
      await slot.findByRole("button", { name: "Sign in to your bb account" }),
    );
    const retry = await slot.findByRole(
      "button",
      { name: "Try again" },
      { timeout: 4_000 },
    );
    expect(loginStarts()).toBe(1);
    fireEvent.click(retry);
    await waitFor(() => expect(loginStarts()).toBe(2));
  });
});

describe("Connect settings realtime recovery", () => {
  it("refreshes missed status changes after each realtime reconnect", async () => {
    let currentStatus = connected({ state: "reconnecting" });
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        rpc: connectRpc({ status: () => currentStatus }),
      },
    );
    await slot.findByText("Reconnecting…");
    expect(
      slot.inspection.rpcCalls.filter(
        (call) => call.method === `${CONNECT}.status`,
      ),
    ).toHaveLength(1);

    await slot.behavior.setRealtimeConnectionState("reconnecting");
    currentStatus = connected();
    expect(
      slot.inspection.rpcCalls.filter(
        (call) => call.method === `${CONNECT}.status`,
      ),
    ).toHaveLength(1);
    await slot.behavior.setRealtimeConnectionState("connected");

    await slot.findByText("Connected");
    expect(slot.queryByText("Reconnecting…")).toBeNull();
    expect(
      slot.inspection.rpcCalls.filter(
        (call) => call.method === `${CONNECT}.status`,
      ),
    ).toHaveLength(2);

    await slot.behavior.setRealtimeConnectionState("reconnecting");
    currentStatus = connected({ state: "reconnecting" });
    await slot.behavior.setRealtimeConnectionState("connected");
    await slot.findByText("Reconnecting…");
    expect(
      slot.inspection.rpcCalls.filter(
        (call) => call.method === `${CONNECT}.status`,
      ),
    ).toHaveLength(3);
  });

  it("retries an initial failed status load when realtime connects", async () => {
    let reachable = false;
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        realtimeConnectionState: "connecting",
        rpc: connectRpc({
          status: () => {
            if (!reachable) throw new Error("offline");
            return connected();
          },
        }),
      },
    );
    await slot.findByText("Failed to load remote-access status: offline");

    reachable = true;
    await slot.behavior.setRealtimeConnectionState("connected");

    await slot.findByText("Connected");
    expect(slot.queryByText(/Failed to load/)).toBeNull();
  });

  it("keeps the reconnect status when the earlier load settles late", async () => {
    let failFirstLoad: (error: Error) => void = () => {};
    const firstLoad = new Promise<ConnectStatus>((_, reject) => {
      failFirstLoad = reject;
    });
    let calls = 0;
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        realtimeConnectionState: "connecting",
        rpc: connectRpc({
          status: () => (++calls === 1 ? firstLoad : connected()),
        }),
      },
    );

    await slot.behavior.setRealtimeConnectionState("connected");
    await slot.findByText("Connected");
    await act(async () => failFirstLoad(new Error("tunnel dropped")));

    expect(slot.queryByText(/Failed to load/)).toBeNull();
    expect(slot.getByText("Connected")).toBeTruthy();
  });
});

describe("connect setup guide section", () => {
  const section = () => app.setupGuideSections[0]!;
  const readySetupButton = async (slot: ReturnType<typeof renderSlot>) => {
    const button = await slot.findByRole("button", { name: "Set up" });
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
    return button;
  };
  const openPairingStep = async (slot: {
    findByRole: (
      role: string,
      options: { name: string },
    ) => Promise<HTMLElement>;
  }) =>
    fireEvent.click(
      await slot.findByRole("button", { name: "I have the app" }),
    );

  it("allows retry after the initial status request fails", async () => {
    const loadStatus = vi
      .fn()
      .mockRejectedValueOnce(new Error("connection unavailable"))
      .mockResolvedValue(status());
    const slot = renderSlot(
      section(),
      { onPhone: false, onSetupStarted: () => {}, onSetupFailed: () => {} },
      { rpc: connectRpc({ status: loadStatus }) },
    );

    await slot.findByText(/Couldn't load bb connect: connection unavailable/);
    const retry = slot.getByRole("button", { name: "Set up" });
    expect(retry).toHaveProperty("disabled", false);
    fireEvent.click(retry);
    await waitFor(() => {
      expect(loadStatus).toHaveBeenCalledTimes(2);
      expect(slot.queryByText(/Couldn't load bb connect/)).toBeNull();
    });
    expect(retry).toHaveProperty("disabled", false);
  });

  it("pairs with a code while sign-in is pending, cancels that sign-in, and shows bb connect is on", async () => {
    const onSetupStarted = vi.fn();
    const account = fakeAccount({
      startLogin: () => pendingLogin(),
      pollLogin: () => ({ login: pendingLogin(), status: signedInAccount }),
      cancelLogin: () => ({
        login: pendingLogin("cancelled", "Sign-in was cancelled."),
      }),
      redeemCode: () => signedInAccount,
    });
    let currentStatus = status();
    const slot = renderSlot(
      section(),
      { onPhone: false, onSetupStarted, onSetupFailed: () => {} },
      {
        openUrl: () => true,
        rpc: { ...account.rpc, ...connectRpc({ status: () => currentStatus }) },
      },
    );

    fireEvent.click(await readySetupButton(slot));
    const toggle = await slot.findByRole("button", {
      name: "Have a pairing code?",
    });
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    currentStatus = connected();
    fireEvent.change(slot.getByLabelText("Pairing code"), {
      target: { value: "k7qp-2m4x" },
    });

    await waitFor(() =>
      expect(account.calls).toContainEqual({
        method: "redeemCode",
        input: { code: "K7QP-2M4X", baseUrl: null },
      }),
    );
    expect(onSetupStarted).toHaveBeenCalledTimes(2);
    await slot.findByText("bb connect is on");
    expect(account.calls).toContainEqual({
      method: "cancelLogin",
      input: { loginId: "login-1" },
    });
    expect(
      slot.queryByRole("button", { name: "Have a pairing code?" }),
    ).toBeNull();
  });

  it("turns bb connect on after pairing with a code when it was off, without showing Set up in between", async () => {
    const account = fakeAccount({
      startLogin: () => pendingLogin(),
      pollLogin: () => ({ login: pendingLogin(), status: signedInAccount }),
      cancelLogin: () => ({
        login: pendingLogin("cancelled", "Sign-in was cancelled."),
      }),
      redeemCode: () => signedInAccount,
    });
    let statusAfterPairing: ((value: ConnectStatus) => void) | null = null;
    let currentStatus: () => ConnectStatus | Promise<ConnectStatus> = () =>
      status();
    const slot = renderSlot(
      section(),
      { onPhone: false, onSetupStarted: () => {}, onSetupFailed: () => {} },
      {
        openUrl: () => true,
        rpc: {
          ...account.rpc,
          ...connectRpc({
            status: () => currentStatus(),
            setRemoteAccess: (input: unknown) => {
              expect(input).toEqual({ enabled: true });
              currentStatus = () => connected();
              return connected();
            },
          }),
        },
      },
    );

    fireEvent.click(await readySetupButton(slot));
    fireEvent.click(
      await slot.findByRole("button", { name: "Have a pairing code?" }),
    );
    currentStatus = () =>
      new Promise<ConnectStatus>((resolve) => {
        statusAfterPairing = resolve;
      });
    fireEvent.change(slot.getByLabelText("Pairing code"), {
      target: { value: "k7qp-2m4x" },
    });

    await slot.findByText("Signed in. Turning on bb connect…");
    expect(slot.queryByRole("button", { name: "Set up" })).toBeNull();
    expect(slot.queryByText(/Finish signing in on/u)).toBeNull();
    expect(slot.queryByText(/cancelled/u)).toBeNull();
    expect(
      slot.queryByRole("button", { name: "Have a pairing code?" }),
    ).toBeNull();

    await waitFor(() => expect(statusAfterPairing).not.toBeNull());
    await act(async () => {
      statusAfterPairing?.(status({ paired: true, enabled: false }));
    });
    await slot.findByText("bb connect is on");
    expect(
      slot.rpcCalls.filter(
        (call) => call.method === `${CONNECT}.setRemoteAccess`,
      ),
    ).toHaveLength(1);
    expect(slot.queryByRole("button", { name: "Set up" })).toBeNull();
  });

  it("reports a rejected pairing code as a pairing failure and keeps the pending sign-in", async () => {
    const onSetupStarted = vi.fn();
    const onSetupFailed = vi.fn();
    const account = fakeAccount({
      startLogin: () => pendingLogin(),
      pollLogin: () => ({ login: pendingLogin(), status: signedInAccount }),
      redeemCode: () => {
        throw new Error("HTTP 500: expired_code");
      },
    });
    const slot = renderSlot(
      section(),
      { onPhone: false, onSetupStarted, onSetupFailed },
      {
        openUrl: () => true,
        rpc: { ...account.rpc, ...connectRpc({ status: () => status() }) },
      },
    );

    fireEvent.click(await readySetupButton(slot));
    fireEvent.click(
      await slot.findByRole("button", { name: "Have a pairing code?" }),
    );
    fireEvent.change(slot.getByLabelText("Pairing code"), {
      target: { value: "k7qp-2m4x" },
    });

    await waitFor(() =>
      expect(onSetupFailed).toHaveBeenCalledExactlyOnceWith(
        "pairing",
        "expired_code",
      ),
    );
    expect(onSetupStarted).toHaveBeenCalledTimes(2);
    await slot.findByText(/That code has expired\./u);
    slot.getByText(/Finish signing in on/u);
    expect(
      slot.getByLabelText("Pairing code").getAttribute("aria-invalid"),
    ).toBe("true");
    expect(account.calls.map((call) => call.method)).not.toContain(
      "cancelLogin",
    );
  });

  it("turns bb connect on after signing in when it was turned off before", async () => {
    let signedIn = false;
    let currentStatus = status({ paired: false, enabled: false });
    const account = fakeAccount({
      startLogin: () => pendingLogin(),
      pollLogin: () => {
        signedIn = true;
        currentStatus = status({ paired: true, enabled: false });
        return { login: pendingLogin("signed-in"), status: signedInAccount };
      },
    });
    const slot = renderSlot(
      section(),
      { onPhone: false, onSetupStarted: () => {}, onSetupFailed: () => {} },
      {
        openUrl: () => true,
        rpc: {
          ...account.rpc,
          ...connectRpc({
            status: () => currentStatus,
            setRemoteAccess: (input: unknown) => {
              expect(signedIn).toBe(true);
              expect(input).toEqual({ enabled: true });
              currentStatus = connected();
              return currentStatus;
            },
          }),
        },
      },
    );

    const setUp = await readySetupButton(slot);
    await waitFor(() =>
      expect(slot.rpcCalls.map((call) => call.method)).toContain(
        `${CONNECT}.status`,
      ),
    );
    await act(async () => {});
    vi.useFakeTimers();
    await act(async () => fireEvent.click(setUp));
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(slot.getByText("bb connect is on")).toBeTruthy();
    expect(
      slot.rpcCalls.filter(
        (call) => call.method === `${CONNECT}.setRemoteAccess`,
      ),
    ).toHaveLength(1);
  });

  it("shows why bb connect couldn't turn on after signing in", async () => {
    const onSetupFailed = vi.fn();
    let currentStatus = status({ paired: false, enabled: false });
    const account = fakeAccount({
      startLogin: () => pendingLogin(),
      pollLogin: () => {
        currentStatus = status({ paired: true, enabled: false });
        return { login: pendingLogin("signed-in"), status: signedInAccount };
      },
    });
    const slot = renderSlot(
      section(),
      { onPhone: false, onSetupStarted: () => {}, onSetupFailed },
      {
        openUrl: () => true,
        rpc: {
          ...account.rpc,
          ...connectRpc({
            status: () => currentStatus,
            setRemoteAccess: () => {
              throw new Error("Remote access is unavailable right now.");
            },
          }),
        },
      },
    );

    const setUp = await readySetupButton(slot);
    await waitFor(() =>
      expect(slot.rpcCalls.map((call) => call.method)).toContain(
        `${CONNECT}.status`,
      ),
    );
    await act(async () => {});
    vi.useFakeTimers();
    await act(async () => fireEvent.click(setUp));
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(
      slot.getByText(/Remote access is unavailable right now/u),
    ).toBeTruthy();
    expect(slot.queryByText(/Turning on bb connect/u)).toBeNull();
    slot.getByRole("button", { name: "Set up" });
    expect(onSetupFailed).toHaveBeenCalledExactlyOnceWith("turn_on");
  });

  it("reports a sign-in that could not start or was denied as a sign-in failure", async () => {
    const onSetupFailed = vi.fn();
    let resolveStatus: (value: ConnectStatus) => void = () => {};
    const initialStatus = new Promise<ConnectStatus>((resolve) => {
      resolveStatus = resolve;
    });
    let startFails = true;
    const account = fakeAccount({
      startLogin: () => {
        if (startFails) throw new Error("HTTP 500: profile_unavailable");
        return pendingLogin();
      },
      pollLogin: () => ({
        login: pendingLogin("denied"),
        status: signedInAccount,
      }),
    });
    const slot = renderSlot(
      section(),
      { onPhone: false, onSetupStarted: () => {}, onSetupFailed },
      {
        openUrl: () => true,
        rpc: { ...account.rpc, ...connectRpc({ status: () => initialStatus }) },
      },
    );

    await act(async () => resolveStatus(status()));
    vi.useFakeTimers();
    await act(async () =>
      fireEvent.click(slot.getByRole("button", { name: "Set up" })),
    );
    expect(onSetupFailed).toHaveBeenCalledExactlyOnceWith("sign_in", "other");
    startFails = false;
    await act(async () =>
      fireEvent.click(slot.getByRole("button", { name: "Set up" })),
    );
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(onSetupFailed).toHaveBeenCalledTimes(2);
    expect(onSetupFailed).toHaveBeenLastCalledWith("sign_in", "denied");
  });

  it("turns remote access back on when this bb is already signed in", async () => {
    let currentStatus = status({ paired: true, enabled: false });
    const slot = renderSlot(
      section(),
      { onPhone: false, onSetupStarted: () => {}, onSetupFailed: () => {} },
      {
        rpc: connectRpc({
          status: () => currentStatus,
          setRemoteAccess: (input: unknown) => {
            currentStatus = connected();
            expect(input).toEqual({ enabled: true });
            return currentStatus;
          },
        }),
      },
    );

    const setUp = await readySetupButton(slot);
    await waitFor(() =>
      expect(slot.rpcCalls.map((call) => call.method)).toContain(
        `${CONNECT}.status`,
      ),
    );
    await act(async () => {});
    fireEvent.click(setUp);
    await slot.findByText("bb connect is on");
    slot.getByText("https://workstation.getbb.app");
  });

  it("uses the mobile settings QR size for both install links and pairing", async () => {
    const slot = renderSlot(
      section(),
      { onPhone: false, onSetupStarted: () => {}, onSetupFailed: () => {} },
      {
        rpc: connectRpc({
          status: () => connected(),
          createMachineCode: () => ({
            code: "PAIR-CODE",
            expiresAt: Date.now() + 600_000,
            serverUrl: "https://workstation.getbb.app",
          }),
        }),
      },
    );

    for (const platform of ["iPhone", "Android"]) {
      fireEvent.click(await slot.findByRole("button", { name: platform }));
      const install = await slot.findByRole("img", {
        name: `QR code to install bb on ${platform}`,
      });
      expect.soft(install.classList).toContain("size-40");
    }
    await openPairingStep(slot);
    const pairing = await slot.findByRole("img", {
      name: "QR code to pair the bb mobile app",
    });
    expect(pairing.classList).toContain("size-40");
  });

  it("starts on the install step with no QR, pairs on the next step, then shows only Phone paired", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let consumed = false;
    const slot = renderSlot(
      section(),
      { onPhone: false, onSetupStarted: () => {}, onSetupFailed: () => {} },
      {
        rpc: connectRpc({
          status: () => connected(),
          createMachineCode: () => ({
            code: "PAIR-CODE",
            expiresAt: Date.now() + 600_000,
            serverUrl: "https://workstation.getbb.app",
          }),
          lookupMachineCode: () => ({
            consumed,
            machineId: consumed ? "machine-1" : null,
          }),
        }),
      },
    );

    await slot.findByText("Install the bb app on your phone:");
    expect(slot.queryByText("Open the bb app and scan this code:")).toBeNull();
    expect(slot.queryByRole("img")).toBeNull();
    expect(slot.queryByRole("button", { name: "Set up" })).toBeNull();
    expect(slot.rpcCalls.map((call) => call.method)).not.toContain(
      `${CONNECT}.createMachineCode`,
    );
    await openPairingStep(slot);
    await slot.findByText("PAIR-CODE");
    slot.getByText("Open the bb app and scan this code:");
    expect(slot.queryByText("Install the bb app on your phone:")).toBeNull();
    await slot.findByRole("img", { name: "QR code to pair the bb mobile app" });

    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    expect(slot.rpcCalls).toContainEqual({
      method: `${CONNECT}.lookupMachineCode`,
      input: { code: "PAIR-CODE" },
    });
    expect(slot.getByText("PAIR-CODE")).toBeTruthy();

    consumed = true;
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    expect(slot.getByText("Phone paired")).toBeTruthy();
    expect(slot.queryByText("PAIR-CODE")).toBeNull();
    expect(slot.queryByText("Install the bb app on your phone:")).toBeNull();
    expect(slot.queryByText("Open the bb app and scan this code:")).toBeNull();
  });

  it("re-mints the pairing code before it expires", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let minted = 0;
    const slot = renderSlot(
      section(),
      { onPhone: false, onSetupStarted: () => {}, onSetupFailed: () => {} },
      {
        rpc: connectRpc({
          status: () => connected(),
          createMachineCode: () => {
            minted += 1;
            return {
              code: minted === 1 ? "AAAA-1111" : "BBBB-2222",
              expiresAt: Date.now() + 60_000,
              serverUrl: "https://workstation.getbb.app",
            };
          },
          lookupMachineCode: () => ({ consumed: false, machineId: null }),
        }),
      },
    );

    await openPairingStep(slot);
    await slot.findByText("AAAA-1111");
    await act(async () => vi.advanceTimersByTimeAsync(46_000));
    expect(slot.getByText("BBBB-2222")).toBeTruthy();
    expect(slot.queryByText(/expire/i)).toBeNull();
  });

  it("waits between re-mints when the host's clock says the code already expired", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let minted = 0;
    const slot = renderSlot(
      section(),
      { onPhone: false, onSetupStarted: () => {}, onSetupFailed: () => {} },
      {
        rpc: connectRpc({
          status: () => connected(),
          createMachineCode: () => {
            minted += 1;
            return {
              code: `CODE-000${minted}`,
              expiresAt: Date.now() - 60_000,
              serverUrl: "https://workstation.getbb.app",
            };
          },
          lookupMachineCode: () => ({ consumed: false, machineId: null }),
        }),
      },
    );

    await openPairingStep(slot);
    await slot.findByText("CODE-0001");
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(minted).toBe(1);
  });
});
