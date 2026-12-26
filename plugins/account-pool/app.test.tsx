// @vitest-environment jsdom
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeService } from "@get-bb/plugin/testing";
import { loadPluginApp, renderSlot } from "@get-bb/plugin/testing/app";
import { AccountPool } from "./src/contract.js";
import { accountSchema } from "./src/contracts.js";
import type {
  AccountPoolConfig,
  AccountSummary,
  LimitWindow,
  PoolStatus,
} from "./src/contracts.js";

const app = await loadPluginApp(() => import("./app"), {
  pluginId: "account-pool",
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const STATUS_CACHE_KEY = "account-pool:status";

function claudeWindow(
  slot: LimitWindow["slot"],
  utilization: number,
  overrides: Partial<LimitWindow> = {},
): LimitWindow {
  return {
    slot,
    windowMinutes: slot === "primary" ? 300 : 10_080,
    utilization,
    resetAt: null,
    status: null,
    observedAt: 1,
    source: "usage",
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((next, fail) => {
    resolve = next;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function measureAccountRows() {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const handle = this.querySelector(
        'button[aria-roledescription="sortable"]',
      );
      const rows = Array.from(this.parentElement?.children ?? []);
      return new DOMRect(0, handle ? rows.indexOf(this) * 60 : 0, 600, 60);
    },
  );
}

async function keyboardMove(handle: HTMLElement, code = "ArrowDown") {
  handle.focus();
  fireEvent.keyDown(handle, { code: "Space" });
  await waitFor(() => expect(handle.getAttribute("aria-pressed")).toBe("true"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  fireEvent.keyDown(document, { code });
}

function account(overrides: Partial<AccountSummary> = {}): AccountSummary {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    provider: "claude",
    kind: "oauth",
    label: "person@example.com",
    email: "person@example.com",
    accountUuid: null,
    subscriptionType: "Max",
    rateLimitTier: "default_claude_max_5x",
    enabled: true,
    priority: 100,
    createdAt: 1,
    lastUsedAt: 2,
    lastUsedHostId: "host-one",
    lastUsedHostName: "bee",
    representativeClaim: null,
    familyWeekly: {
      fable: null,
      sonnet: null,
      opus: null,
      haiku: null,
      other: null,
    },
    limitWindows: [claudeWindow("primary", 0.21)],
    extraUsage: null,
    usageRestriction: null,
    observedAt: 1,
    heldUntil: null,
    error: null,
    inFlight: 0,
    active: false,
    status: "ready",
    ...overrides,
  };
}

function status(accounts: AccountSummary[] = [account()]): PoolStatus {
  return {
    route: "/api/v1/plugins/account-pool/http",
    enabledAccountCount: accounts.filter((item) => item.enabled).length,
    inFlight: 2,
    accepting: true,
    hosts: [
      { hostId: "host-one", hostName: "bee", mintedAt: 1, lastUsedAt: 2 },
    ],
    accounts,
    routing: { claude: true, codex: true },
    parent: null,
  };
}

function config(overrides: Partial<AccountPoolConfig> = {}): AccountPoolConfig {
  return {
    anthropicUpstreamBaseUrl: "https://api.anthropic.com",
    codexUpstreamBaseUrl: "https://chatgpt.com/backend-api/codex",
    switchThreshold: 0.98,
    accountSelection: "stay",
    parentMode: "proxy",
    ...overrides,
  };
}

function render(
  accounts = [account()],
  extraRpc: Record<string, () => object | null | Promise<object | null>> = {},
  copyToClipboard?: () => Promise<boolean>,
) {
  return renderSlot(
    app.settingsSections[0]!,
    {},
    {
      services: [
        fakeService(AccountPool, {
          status: () => status(accounts),
          config: () => config(),
          ...extraRpc,
        }),
      ],
      openUrl: () => true,
      experimental_copyToClipboard: copyToClipboard,
    },
  );
}

describe("Account Pool settings", () => {
  it("renders cached accounts as refreshing until live status arrives, then caches it", async () => {
    window.localStorage.setItem(
      STATUS_CACHE_KEY,
      JSON.stringify(
        status([account({ limitWindows: [claudeWindow("primary", 0.21)] })]),
      ),
    );
    const live = deferred<PoolStatus>();
    const slot = render([], { status: () => live.promise });
    expect(slot.getByText("person@example.com")).toBeTruthy();
    expect(slot.getByText("21%")).toBeTruthy();
    expect(slot.getByText("refreshing usage…")).toBeTruthy();
    expect(slot.getByText(/· refreshing…$/)).toBeTruthy();
    expect(slot.queryByText("Loading…")).toBeNull();
    expect(slot.queryByText("No accounts in the pool")).toBeNull();
    live.resolve(
      status([account({ limitWindows: [claudeWindow("primary", 0.6)] })]),
    );
    expect(await slot.findByText("60%")).toBeTruthy();
    expect(slot.queryByText("refreshing usage…")).toBeNull();
    expect(slot.queryByText(/· refreshing…$/)).toBeNull();
    const cached = JSON.parse(
      window.localStorage.getItem(STATUS_CACHE_KEY) ?? "null",
    ) as PoolStatus;
    expect(cached.accounts[0]?.limitWindows[0]?.utilization).toBe(0.6);
  });

  it("reads accounts and settings again when the server says they changed", async () => {
    let used = 0.2;
    let threshold = 0.98;
    const slot = render([], {
      status: () =>
        status([account({ limitWindows: [claudeWindow("primary", used)] })]),
      config: () => config({ switchThreshold: threshold }),
    });
    expect(await slot.findByText("20%")).toBeTruthy();
    used = 0.7;
    await slot.emitRealtime("svc.account-pool.accountsChanged", {});
    expect(await slot.findByText("70%")).toBeTruthy();
    threshold = 0.8;
    await slot.emitRealtime("svc.account-pool.configChanged", {});
    fireEvent.click(slot.getByRole("button", { name: "Advanced" }));
    const field = await slot.findByLabelText("Quota switch threshold");
    await waitFor(() => expect(field).toHaveProperty("value", "80"));
  });

  it("ignores a malformed status cache and shows the loading state", async () => {
    window.localStorage.setItem(STATUS_CACHE_KEY, '{"accounts":"nope"}');
    const live = deferred<PoolStatus>();
    const slot = render([], { status: () => live.promise });
    expect(slot.getAllByText("Loading…")).toHaveLength(2);
    live.resolve(status());
    expect(await slot.findByText("person@example.com")).toBeTruthy();
  });

  it("dates an exhausted account by its refused window, not one past the threshold", async () => {
    const slot = render([
      account({
        status: "exhausted",
        limitWindows: [
          claudeWindow("primary", 1, {
            status: "rejected",
            resetAt: Date.now() + 2 * 60 * 60 * 1_000,
          }),
          claudeWindow("secondary", 0.99, {
            status: "allowed",
            resetAt: Date.now() + 6 * 24 * 60 * 60 * 1_000,
          }),
        ],
      }),
    ]);
    expect(await slot.findByText("Exhausted · resets in 2h 0m")).toBeTruthy();
  });

  it("replaces retained usage with inline recovery when refresh confirms Claude expiry", async () => {
    const original = account({
      label: "Reserve",
      status: "exhausted",
      limitWindows: [
        claudeWindow("secondary", 1, {
          status: "rejected",
          resetAt: Date.now() - 60_000,
        }),
      ],
      extraUsage: { status: "allowed", observedAt: 1, source: "usage" },
    });
    const rows = [original];
    const slot = render(rows, {
      "account.refreshUsage": () => {
        const expired = account({
          ...original,
          status: "error",
          error:
            "OAuth refresh failed with HTTP 400. invalid_grant: Refresh token expired.",
        });
        rows[0] = expired;
        return { account: expired };
      },
      "login.start": () => ({
        sessionId: "22222222-2222-4222-8222-222222222222",
        authorizeUrl: "https://claude.ai/oauth/authorize?state=state",
      }),
    });
    expect(await slot.findByText("100%")).toBeTruthy();
    fireEvent.pointerDown(
      slot.getByRole("button", { name: "Reserve actions" }),
    );
    fireEvent.click(await slot.findByText("Refresh usage"));
    await waitFor(() => expect(slot.queryByText("Exhausted")).toBeNull());
    expect(slot.queryByText("100%")).toBeNull();
    expect(slot.queryByText("Extra usage available")).toBeNull();
    expect(slot.getByText("Claude sign-in expired")).toBeTruthy();
    fireEvent.click(slot.getByRole("button", { name: "Sign in again" }));
    expect(
      await slot.findByRole("dialog", { name: "Sign in again to Reserve" }),
    ).toBeTruthy();
    expect(slot.rpcCalls).toContainEqual({
      method: "login.start",
      input: { kind: "relogin", accountId: original.id },
    });
  });

  it("hides retained weekly and family quotas in the expired account dialog", async () => {
    const row = account({
      label: "Reserve",
      status: "error",
      error: "OAuth refresh failed with HTTP 401. refresh_token_expired.",
      limitWindows: [claudeWindow("secondary", 1)],
    });
    row.familyWeekly.fable = claudeWindow("secondary", 0.86);
    const slot = render([row]);
    fireEvent.click(await slot.findByRole("button", { name: "Open Reserve" }));
    const dialog = await slot.findByRole("dialog", { name: "Reserve" });
    expect(dialog.textContent).toContain("Claude sign-in expired");
    expect(dialog.textContent).not.toMatch(/100%|86%/);
  });

  it("does not infer expiry from an unspecified grant rejection", async () => {
    const slot = render([
      account({
        status: "error",
        error: "OAuth refresh failed with HTTP 400. invalid_grant.",
      }),
    ]);
    expect(await slot.findByText("Error")).toBeTruthy();
    expect(slot.queryByRole("button", { name: "Sign in again" })).toBeNull();
  });

  it("confirms Remove before dispatching its RPC contract", async () => {
    const slot = render([account()], {
      removeAccount: () => ({ removed: true }),
    });
    fireEvent.pointerDown(
      await slot.findByRole("button", { name: "person@example.com actions" }),
    );
    fireEvent.click(await slot.findByText("Remove"));
    expect(await slot.findByText("Remove person@example.com?")).toBeTruthy();
    expect(
      slot.rpcCalls.some(
        (call) => call.method === "svc.account-pool.removeAccount",
      ),
    ).toBe(false);
    fireEvent.click(slot.getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({
        method: "svc.account-pool.removeAccount",
        input: { id: account().id },
      }),
    );
  });

  it("signs an existing account in again in place and completes into it", async () => {
    const slot = render([account({ label: "Reserve", enabled: false })], {
      startLogin: () => ({
        sessionId: "22222222-2222-4222-8222-222222222222",
        authorizeUrl: "https://claude.ai/oauth/authorize?state=state",
      }),
      completeLogin: () =>
        accountSchema
          .strip()
          .parse(account({ label: "Reserve", enabled: false })),
    });
    fireEvent.pointerDown(
      await slot.findByRole("button", { name: "Reserve actions" }),
    );
    fireEvent.click(await slot.findByText("Sign in again…"));
    expect(
      await slot.findByRole("dialog", { name: "Sign in again to Reserve" }),
    ).toBeTruthy();
    expect(slot.rpcCalls).toContainEqual({
      method: "svc.account-pool.startLogin",
      input: { kind: "relogin", accountId: account().id },
    });
    fireEvent.change(slot.getByLabelText("Claude authorization code"), {
      target: { value: "code#state" },
    });
    fireEvent.click(slot.getByRole("button", { name: "Complete" }));
    expect(await slot.findByText("Signed in again to Reserve")).toBeTruthy();
    expect(slot.queryByRole("button", { name: "Add another" })).toBeNull();
  });

  it("shows a refused Claude re-login inside the sign-in dialog", async () => {
    const refusal =
      "This login is for spouse@example.com, not person@example.com.";
    const slot = render([account()], {
      startLogin: () => ({
        sessionId: "22222222-2222-4222-8222-222222222222",
        authorizeUrl: "https://claude.ai/oauth/authorize?state=state",
      }),
      completeLogin: () => {
        throw new Error(refusal);
      },
    });
    fireEvent.pointerDown(
      await slot.findByRole("button", { name: "person@example.com actions" }),
    );
    fireEvent.click(await slot.findByText("Sign in again…"));
    fireEvent.change(await slot.findByLabelText("Claude authorization code"), {
      target: { value: "code#state" },
    });
    fireEvent.click(slot.getByRole("button", { name: "Complete" }));
    const dialog = await slot.findByRole("dialog", {
      name: "Sign in again to person@example.com",
    });
    await waitFor(() => expect(dialog.textContent).toContain(refusal));
    expect(
      slot.getByRole("button", { name: "Complete" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(slot.getByRole("button", { name: "Start again" })).toBeTruthy();
  });

  it("edits the switch threshold as a percentage and saves it as a fraction", async () => {
    const slot = render([account()], {
      setConfig: () => config({ switchThreshold: 0.9 }),
    });
    fireEvent.click(await slot.findByRole("button", { name: "Advanced" }));
    const threshold = await slot.findByLabelText("Quota switch threshold");
    if (!(threshold instanceof HTMLInputElement)) {
      throw new Error("Expected the threshold config field to be an input.");
    }
    await waitFor(() => expect(threshold.value).toBe("98"));

    fireEvent.change(threshold, { target: { value: "150" } });
    fireEvent.blur(threshold);
    expect(
      await slot.findByText("Must be above 0% and at most 100%."),
    ).toBeTruthy();
    expect(
      slot.rpcCalls.some(
        (call) => call.method === "svc.account-pool.setConfig",
      ),
    ).toBe(false);

    fireEvent.change(threshold, { target: { value: "90" } });
    fireEvent.blur(threshold);
    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({
        method: "svc.account-pool.setConfig",
        input: { switchThreshold: 0.9 },
      }),
    );
    await waitFor(() => expect(threshold.value).toBe("90"));
  });

  it("rotates the token of the machine whose row was clicked", async () => {
    const slot = render([account()], {
      status: () => ({
        ...status(),
        hosts: [
          { hostId: "host-one", hostName: "bee", mintedAt: 1, lastUsedAt: 2 },
          { hostId: "host-two", hostName: null, mintedAt: 1, lastUsedAt: null },
        ],
      }),
      rotateToken: () => ({
        hostId: "host-two",
        hostName: null,
        mintedAt: 3,
        lastUsedAt: null,
      }),
    });
    fireEvent.click(await slot.findByRole("button", { name: "Advanced" }));
    fireEvent.click(
      await slot.findByRole("button", {
        name: "Rotate the token for host-two",
      }),
    );
    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({
        method: "svc.account-pool.rotateToken",
        input: { machine: "host-two" },
      }),
    );
  });

  function codexLoginStart() {
    return {
      sessionId: "33333333-3333-4333-8333-333333333333",
      verificationUri: "https://auth.openai.com/codex/device",
      userCode: "ABCD-1234",
      expiresAt: Date.now() + 600_000,
      intervalMs: 60_000,
    };
  }

  function mockCompactViewport(matches: boolean) {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(max-width: 767px)" && matches,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));
  }

  it.each([false, true])(
    "cancels the pending sign-in from the header close with compact viewport %s",
    async (compact) => {
      mockCompactViewport(compact);
      const slot = render([], {
        startCodexLogin: codexLoginStart,
        pollCodexLogin: () => ({ status: "pending" }),
        cancelCodexLogin: () => ({ cancelled: true }),
      });
      fireEvent.click(
        await slot.findByRole("button", { name: "Sign in to Codex" }),
      );
      await slot.findByRole("dialog", { name: "Sign in to Codex" });
      fireEvent.click(slot.getByRole("button", { name: "Close" }));
      await waitFor(() =>
        expect(slot.rpcCalls).toContainEqual({
          method: "svc.account-pool.cancelCodexLogin",
          input: { sessionId: codexLoginStart().sessionId },
        }),
      );
      await waitFor(() =>
        expect(slot.queryByRole("dialog", { name: "Sign in to Codex" })).toBe(
          null,
        ),
      );
      const polls = () =>
        slot.rpcCalls.filter(
          (call) => call.method === "svc.account-pool.pollCodexLogin",
        ).length;
      const settled = polls();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(polls()).toBe(settled);
    },
  );

  it("does not claim success when copying the device code fails", async () => {
    const copy = deferred<boolean>();
    const slot = render(
      [],
      { startCodexLogin: codexLoginStart },
      () => copy.promise,
    );
    fireEvent.click(
      await slot.findByRole("button", { name: "Sign in to Codex" }),
    );
    const button = await slot.findByRole("button", {
      name: "Copy Codex sign-in code",
    });
    fireEvent.click(button);
    expect(slot.inspection.experimental_clipboardWrites).toEqual([
      { text: "ABCD-1234" },
    ]);
    await act(async () => copy.resolve(false));
    expect(window.getSelection()?.toString()).toBe("ABCD-1234");
    expect(slot.queryByText("Sign-in code copied")).toBeNull();
    expect(button.querySelector('[data-icon="Check"]')).toBeNull();
  });

  it("does not claim success when copying the authorization URL fails", async () => {
    const copy = deferred<boolean>();
    const slot = render(
      [],
      { startCodexLogin: codexLoginStart },
      () => copy.promise,
    );
    fireEvent.click(
      await slot.findByRole("button", { name: "Sign in to Codex" }),
    );
    const button = await slot.findByRole("button", {
      name: "Copy Codex authorization URL",
    });
    fireEvent.click(button);
    expect(slot.inspection.experimental_clipboardWrites).toEqual([
      { text: "https://auth.openai.com/codex/device" },
    ]);
    await act(async () => copy.resolve(false));
    const input = slot.getByRole("textbox", {
      name: "Codex authorization URL",
    }) as HTMLInputElement;
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(input.value.length);
    expect(button.textContent).not.toContain("Copied");
    expect(slot.queryByText("Authorization URL copied")).toBeNull();
  });

  it("keeps polling and the close action working after copying the code", async () => {
    const copy = deferred<boolean>();
    const slot = render(
      [],
      {
        startCodexLogin: codexLoginStart,
        pollCodexLogin: () => ({ status: "pending" }),
        cancelCodexLogin: () => ({ cancelled: true }),
      },
      () => copy.promise,
    );
    fireEvent.click(
      await slot.findByRole("button", { name: "Sign in to Codex" }),
    );
    fireEvent.click(
      await slot.findByRole("button", { name: "Copy Codex sign-in code" }),
    );
    expect(slot.inspection.experimental_clipboardWrites).toEqual([
      { text: "ABCD-1234" },
    ]);
    await act(async () => copy.resolve(true));
    expect(
      (await slot.findByRole("dialog", { name: "Sign in to Codex" }))
        .textContent,
    ).toContain("Waiting for you to authorize");
    fireEvent.click(slot.getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(slot.rpcCalls).toContainEqual({
        method: "svc.account-pool.cancelCodexLogin",
        input: { sessionId: codexLoginStart().sessionId },
      }),
    );
  });

  it("offers a fresh Codex login after device-code polling fails", async () => {
    let starts = 0;
    const slot = render([], {
      startCodexLogin: () => {
        starts += 1;
        return {
          sessionId: "33333333-3333-4333-8333-333333333333",
          verificationUri: "https://auth.openai.com/codex/device",
          userCode: "ABCD-1234",
          expiresAt: Date.now() + 600_000,
          intervalMs: 1,
        };
      },
      pollCodexLogin: () => ({ status: "error", message: "Code expired." }),
    });
    fireEvent.click(
      await slot.findByRole("button", { name: "Sign in to Codex" }),
    );
    fireEvent.click(await slot.findByRole("button", { name: "Start again" }));
    await waitFor(() => expect(starts).toBe(2));
  });
  it.each(["claude", "codex"] as const)(
    "reorders %s accounts with the keyboard and persists the displayed order",
    async (provider) => {
      measureAccountRows();
      const first = account({ label: "First", provider });
      const second = account({
        id: "22222222-2222-4222-8222-222222222222",
        label: "Second",
        provider,
      });
      const other = account({
        id: "33333333-3333-4333-8333-333333333333",
        provider: provider === "claude" ? "codex" : "claude",
        label: "Other",
      });
      const accounts = [first, second, other];
      let finishSave = () => {};
      const slot = render(accounts, {
        reorderAccounts: () =>
          new Promise<null>((resolve) => {
            finishSave = () => {
              accounts.splice(0, 2, second, first);
              resolve(null);
            };
          }),
      });
      const handle = await slot.findByRole("button", { name: "Reorder First" });
      await keyboardMove(handle);
      fireEvent.keyDown(document, { code: "Space" });
      await waitFor(() =>
        expect(slot.rpcCalls).toContainEqual({
          method: "svc.account-pool.reorderAccounts",
          input: { provider, accountIds: [second.id, first.id] },
        }),
      );
      const providerOrder = () =>
        slot
          .getAllByRole("button", { name: /Reorder (First|Second)/ })
          .map((button) => button.getAttribute("aria-label"));
      expect(providerOrder()).toEqual(["Reorder Second", "Reorder First"]);
      expect(handle.hasAttribute("disabled")).toBe(true);
      finishSave();
      await waitFor(() => expect(handle.hasAttribute("disabled")).toBe(false));
      expect(providerOrder()).toEqual(["Reorder Second", "Reorder First"]);
      expect(
        slot
          .getByRole("button", { name: "Reorder Other" })
          .hasAttribute("disabled"),
      ).toBe(true);
    },
  );

  it("restores the displayed order and reports a rejected reorder", async () => {
    measureAccountRows();
    const slot = render(
      [
        account({ label: "First" }),
        account({
          id: "22222222-2222-4222-8222-222222222222",
          label: "Second",
        }),
      ],
      {
        reorderAccounts: () => {
          throw new Error("Refresh the account list and try again.");
        },
      },
    );
    const handle = await slot.findByRole("button", { name: "Reorder First" });
    await keyboardMove(handle);
    fireEvent.keyDown(document, { code: "Space" });
    expect(
      await slot.findByText("Refresh the account list and try again."),
    ).toBeTruthy();
    expect(
      slot
        .getAllByRole("button", { name: /Reorder/ })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Reorder First", "Reorder Second"]);
    expect(handle.hasAttribute("disabled")).toBe(false);
  });

  it.each(["cancel", "unchanged"])(
    "does not save a %s drag",
    async (action) => {
      measureAccountRows();
      const slot = render([
        account({ label: "First" }),
        account({
          id: "22222222-2222-4222-8222-222222222222",
          label: "Second",
        }),
      ]);
      const handle = await slot.findByRole("button", { name: "Reorder First" });
      await keyboardMove(handle, action === "cancel" ? "ArrowDown" : "ArrowUp");
      fireEvent.keyDown(document, {
        code: action === "cancel" ? "Escape" : "Space",
      });
      await waitFor(() =>
        expect(handle.getAttribute("aria-pressed")).toBeNull(),
      );
      expect(
        slot.rpcCalls.filter(
          (call) => call.method === "svc.account-pool.reorderAccounts",
        ),
      ).toEqual([]);
      expect(
        slot
          .getAllByRole("button", { name: /Reorder/ })
          .map((button) => button.getAttribute("aria-label")),
      ).toEqual(["Reorder First", "Reorder Second"]);
    },
  );
});
