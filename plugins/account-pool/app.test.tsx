// @vitest-environment jsdom
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { useProviders } from "@get-bb/plugin/experimental-ui";
import { fakeService, makeThreadResponse } from "@get-bb/plugin/testing";
import { loadPluginApp, renderSlot } from "@get-bb/plugin/testing/app";
import {
  UsageReports,
  type UsageSnapshot,
} from "bb-plugin-bb--provider-usage/contract";
import { AccountPool } from "./src/contract.js";
import {
  accountRenameInputSchema,
  accountSchema,
  type AccountPoolConfig,
  type AccountSummary,
  type LimitWindow,
  type PoolStatus,
} from "./src/contracts.js";
import {
  PoolThreads,
  type ThreadAccountMetadata,
  type ThreadAccountRoute,
} from "./src/thread-contract.js";
import { describeThreadAccount } from "./thread-accounts.js";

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

function poolServices(
  accounts: AccountSummary[],
  threads: Parameters<typeof fakeService<typeof PoolThreads>>[1] = {},
) {
  return [
    fakeService(AccountPool, { status: () => status(accounts) }),
    fakeService(PoolThreads, threads),
  ];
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

function directProvider(
  id: string,
  displayName: string,
): ReturnType<typeof useProviders>["providers"][number] {
  return {
    id,
    pluginId: "provider-acp",
    displayName,
    logoUrl: null,
    maintenance: { health: true, usage: true, installation: false },
    capabilities: {
      supportsThreadArchive: true,
      supportsThreadRename: false,
      supportsServiceTier: false,
      supportsNativeUserQuestion: false,
      supportsFork: false,
      supportsSessionRewind: false,
      permissionModes: ["auto"],
      modelCatalogScope: "host",
    },
    composerActions: [],
    completedTurnDisplay: "flat",
    available: true,
    strings: {
      signInHint: "Run `login` on the machine to sign in.",
      expiredHint: "Run `login` again.",
      installUrl: "https://example.test/install",
    },
  };
}

function usageMachine(
  id: string,
  labels: Record<string, string | null>,
  status: "connected" | "disconnected" = "connected",
): UsageSnapshot["machines"][number] {
  return {
    id,
    displayName: id,
    status,
    error: null,
    providers: Object.entries(labels).map(([providerId, accountLabel]) => ({
      id: `provider-acp:${id}:${providerId}`,
      providerId,
      accountLabel,
      displayName: providerId,
      logoUrl: null,
      icon: null,
      strings: { iconTint: null },
      signInHint: "Sign in.",
      expiredHint: "Sign in again.",
      usage: null,
    })),
  };
}

function providerState(
  providerId: string,
  status: "ready" | "unauthenticated" | "expired" | "unknown",
) {
  return {
    providers: [
      {
        providerId,
        displayName: providerId,
        status,
        statusMessage: null,
        accountEmail: null,
        planLabel: null,
        canInstall: false,
        canUpdate: false,
        installedVersion: null,
        minimumSupportedVersion: null,
        loginCommand: null,
        localLoginCommand: null,
        internal_DO_NOT_USE_guidedSignIn: false,
        internal_DO_NOT_USE_setupGuidePlanLabel: null,
      },
    ],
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

  it("renames an account from its menu and keeps the dialog open when the name is refused", async () => {
    const renames: unknown[] = [];
    let label = "person@example.com";
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        services: [
          fakeService(AccountPool, {
            status: () => status([account({ label })]),
            config: () => config(),
            renameAccount: (input: unknown) => {
              renames.push(input);
              const { name } = accountRenameInputSchema.parse(input);
              if (name === "Taken") throw new Error("Choose another name.");
              label = name;
              return { account: null };
            },
          }),
        ],
      },
    );
    fireEvent.pointerDown(
      await slot.findByRole("button", { name: "person@example.com actions" }),
      { button: 0, ctrlKey: false },
    );
    fireEvent.click(await slot.findByRole("menuitem", { name: "Rename…" }));
    const input = await slot.findByLabelText("Account name");
    expect((input as HTMLInputElement).value).toBe("person@example.com");
    await waitFor(() => expect(slot.queryByRole("menu")).toBeNull());
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "Taken" } });
    fireEvent.click(slot.getByRole("button", { name: "Save" }));
    expect((await slot.findByRole("alert")).textContent).toBe(
      "Choose another name.",
    );
    fireEvent.change(input, { target: { value: "  Claude Work " } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(slot.queryByLabelText("Account name")).toBeNull(),
    );
    expect(renames).toEqual([
      { accountId: account().id, name: "Taken" },
      { accountId: account().id, name: "Claude Work" },
    ]);
    expect(
      await slot.findByRole("button", { name: "Open Claude Work" }),
    ).toBeTruthy();
  });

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

describe("Account-specific new-thread UI", () => {
  const personal = account({
    id: "11111111-1111-4111-8111-111111111111",
    provider: "codex",
    label: "Personal",
    email: "personal@example.com",
  });
  const work = account({
    id: "22222222-2222-4222-8222-222222222222",
    provider: "codex",
    label: "Work",
    email: "work@example.com",
  });

  it("distinguishes requested, confirmed, and unavailable routing truthfully, and names an ordinary chat's account only once it has served", () => {
    const ordinary = {
      threadId: "thr_pool",
      providerId: "codex",
      binding: null,
      route: "pool" as const,
      lastServed: null,
    };
    expect(describeThreadAccount(ordinary, [personal, work])).toMatchObject({
      title: "Codex",
      note: "Automatic account",
    });
    const served = {
      ...ordinary,
      lastServed: {
        provider: "codex" as const,
        hostId: "host-one",
        accountId: work.id,
        requestedAccountId: null,
        observedAt: 1_800_000_000_000,
        previousAccountId: null,
        switchedAt: null,
      },
    };
    expect(describeThreadAccount(served, [personal, work])).toMatchObject({
      title: "Codex Work",
      note: "Automatic",
    });
    expect(
      describeThreadAccount({ ...served, route: "direct" }, [personal, work]),
    ).toMatchObject({ title: "Codex", note: "Machine login" });

    const unconfirmed = describeThreadAccount(
      {
        threadId: "thr_req",
        providerId: "codex",
        binding: { provider: "codex", accountId: work.id },
        route: "pool",
        lastServed: null,
      },
      [personal, work],
    );
    expect(unconfirmed).toEqual({
      title: "Codex Work",
      note: null,
      detail: "Routing not yet confirmed. No automatic failover.",
      warning: false,
    });

    expect(
      describeThreadAccount(
        {
          threadId: "thr_req",
          providerId: "codex",
          binding: { provider: "codex", accountId: work.id },
          route: "unavailable",
          lastServed: null,
        },
        [personal],
      ).title,
    ).toBe(`Codex account ${work.id.slice(0, 8)}`);

    const confirmed = describeThreadAccount(
      {
        threadId: "thr_req",
        providerId: "codex",
        binding: { provider: "codex", accountId: work.id },
        route: "pool",
        lastServed: {
          provider: "codex",
          hostId: "host-one",
          accountId: work.id,
          requestedAccountId: work.id,
          observedAt: 1_800_000_000_000,
          previousAccountId: null,
          switchedAt: null,
        },
      },
      [personal, work],
    );
    expect(confirmed).toMatchObject({
      title: "Codex Work",
      note: null,
      warning: false,
    });
    expect(confirmed.detail).toContain("Confirmed routing at ");

    const unavailable = describeThreadAccount(
      {
        threadId: "thr_req",
        providerId: "codex",
        binding: { provider: "codex", accountId: work.id },
        route: "unavailable",
        lastServed: null,
      },
      [personal, work],
    );
    expect(unavailable).toEqual({
      title: "Codex Work",
      note: "Routing unavailable",
      detail: "Routing unavailable. No automatic failover.",
      warning: true,
    });
  });

  it("shows the exact account name in the picker and names the provider for screen readers", async () => {
    const slot = renderSlot(
      app.homepageSections[0]!,
      { projectId: null },
      { services: poolServices([personal, work]) },
    );
    const button = await slot.findByRole("button", { name: "Codex Work" });
    expect(button.textContent).toBe("Work");
    expect(button.querySelector('[data-provider-id="codex"]')).not.toBeNull();
  });

  it("switches an ordinary or chosen-account chat in place, shows a refusal, and continues in a new chat for the other provider", async () => {
    const claude = account({
      id: "44444444-4444-4444-8444-444444444444",
      label: "Claude Work",
    });
    const off = account({
      id: "33333333-3333-4333-8333-333333333333",
      provider: "codex",
      label: "Turned off",
      enabled: false,
    });
    const switches: unknown[] = [];
    let accountId: string | null = null;
    let refuse = false;
    const route = (): ThreadAccountRoute => ({
      threadId: "thr_1",
      providerId: "codex",
      binding: accountId === null ? null : { provider: "codex", accountId },
      route: "pool",
      lastServed: null,
    });
    const slot = renderSlot(
      app.threadHeaderRows[0]!,
      { threadId: "thr_1", projectId: "proj_1", environment: { id: "env_1" } },
      {
        services: poolServices([personal, work, claude, off], {
          route: () => route(),
          switchAccount: (input) => {
            switches.push(input);
            if (refuse) throw new Error("Wait for this reply to finish.");
            accountId = work.id;
            return route();
          },
        }),
      },
    );
    const choose = async (name: string, role = "menuitemradio") => {
      const trigger = await slot.findByRole("button", {
        name: "Switch account",
      });
      await waitFor(() =>
        expect((trigger as HTMLButtonElement).disabled).toBe(false),
      );
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
      expect(await slot.findByText("Keep this chat")).toBeTruthy();
      expect(slot.queryByText("Turned off")).toBeNull();
      fireEvent.click(await slot.findByRole(role, { name }));
    };

    expect(await slot.findByText("Automatic account")).toBeTruthy();
    await choose("Codex Work");
    await waitFor(() =>
      expect(switches).toEqual([{ threadId: "thr_1", accountId: work.id }]),
    );
    const header = slot.getByLabelText("Thread account routing");
    await waitFor(() =>
      expect(header.textContent).toBe("Codex WorkSwitch account"),
    );

    refuse = true;
    await choose("Codex Personal");
    expect((await slot.findByRole("alert")).textContent).toBe(
      "Wait for this reply to finish.",
    );
    expect(slot.getByText("Codex Work")).toBeTruthy();

    await choose("Claude Work", "menuitem");
    expect(switches).toHaveLength(2);
    expect(slot.navigateCalls).toEqual([
      {
        method: "toPluginPanel",
        path: "account-thread",
        options: {
          subPath: claude.id,
          experimental_search:
            "projectId=proj_1&continueFrom=thr_1&environmentId=env_1",
        },
      },
    ]);
  });

  it("seeds a chat continued on the other provider with the previous chat and its environment", async () => {
    const slot = renderSlot(
      app.navPanels[0]!,
      {
        subPath: work.id,
        experimental_search:
          "?projectId=proj_1&continueFrom=thr_1&environmentId=env_1",
      },
      { services: poolServices([personal, work]) },
    );
    const composer = await slot.findByTestId("bb-new-thread-composer");
    expect(composer.getAttribute("data-draft-key")).toBe(
      `account-pool/new-thread/${work.id}/thr_1`,
    );
    expect(composer.getAttribute("data-model-scope")).toBe(work.id);
    expect(composer.getAttribute("data-default-environment")).toBe(
      JSON.stringify({ type: "reuse", environmentId: "env_1" }),
    );
    expect(
      (slot.getByTestId("bb-new-thread-composer-input") as HTMLTextAreaElement)
        .value,
    ).toBe("Continue from @thread:thr_1 ");
  });

  it("offers Antigravity and Grok Build beside the accounts under the names bb lists, and no other unpooled provider", async () => {
    const slot = renderSlot(
      app.homepageSections[0]!,
      { projectId: "proj_1" },
      {
        services: poolServices([personal, work]),
        providers: {
          providers: [
            directProvider("codex", "Codex"),
            directProvider("pi", "Pi"),
            directProvider("acp-grok", "Grok Build"),
            directProvider("acp-antigravity", "Antigravity Home"),
          ],
        },
      },
    );
    await slot.findByRole("button", { name: "Codex Work" });
    expect(
      slot.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["Personal", "Work", "Grok Build", "Antigravity Home"]);
    fireEvent.click(slot.getByRole("button", { name: "Antigravity Home" }));
    expect(slot.navigateCalls).toEqual([
      {
        method: "toPluginPanel",
        path: "account-thread",
        options: {
          subPath: "acp-antigravity",
          experimental_search: "projectId=proj_1",
        },
      },
    ]);
  });

  it.each([
    {
      name: "a name set on the connected machine",
      machines: [
        usageMachine("mac", { "acp-grok": "Side project" }),
        usageMachine("source:pool", { "acp-antigravity": "Pooled" }),
        usageMachine("old", { "acp-grok": "Retired" }, "disconnected"),
      ],
      shown: ["Work", "Side project", "Antigravity"],
      accessibleName: "Side project (Grok Build)",
    },
    {
      name: "no name where connected machines disagree",
      machines: [
        usageMachine("mac", {
          "acp-grok": "Side project",
          "acp-antigravity": "Studio",
        }),
        usageMachine("laptop", {
          "acp-grok": null,
          "acp-antigravity": "Studio",
        }),
      ],
      shown: ["Work", "Grok Build", "Studio"],
      accessibleName: "Studio (Antigravity)",
    },
  ])(
    "shows on the provider buttons $name in the Usage panel",
    async ({ machines, shown, accessibleName }) => {
      const slot = renderSlot(
        app.homepageSections[0]!,
        { projectId: null },
        {
          services: [
            ...poolServices([work]),
            fakeService(UsageReports, { getUsage: () => ({ machines }) }),
          ],
          providers: {
            providers: [
              directProvider("acp-grok", "Grok Build"),
              directProvider("acp-antigravity", "Antigravity"),
            ],
          },
        },
      );
      await slot.findByRole("button", { name: accessibleName });
      expect(
        slot.getAllByRole("button").map((button) => button.textContent),
      ).toEqual(shown);
    },
  );

  it("keeps the provider names while the Usage plugin is off", async () => {
    const slot = renderSlot(
      app.homepageSections[0]!,
      { projectId: null },
      {
        services: [
          ...poolServices([work]),
          fakeService(UsageReports, {
            getUsage: () => Promise.reject(new Error("not running")),
          }),
        ],
        providers: { providers: [directProvider("acp-grok", "Grok Build")] },
      },
    );
    await slot.findByRole("button", { name: "Codex Work" });
    await waitFor(() => expect(slot.rpcCalls).toHaveLength(2));
    expect(slot.getByRole("button", { name: "Grok Build" })).toBeTruthy();
    expect(slot.queryByRole("alert")).toBeNull();
  });

  it("leaves out a provider bb does not list or cannot run", async () => {
    const slot = renderSlot(
      app.homepageSections[0]!,
      { projectId: null },
      {
        services: poolServices([work]),
        providers: {
          providers: [
            { ...directProvider("acp-grok", "Grok Build"), available: false },
          ],
        },
      },
    );
    await slot.findByRole("button", { name: "Codex Work" });
    expect(slot.getAllByRole("button")).toHaveLength(1);
  });

  it("starts an Antigravity thread without an account binding or any pool call", async () => {
    const spawned: unknown[] = [];
    const slot = renderSlot(
      app.navPanels[0]!,
      { subPath: "acp-antigravity", experimental_search: "?projectId=proj_1" },
      {
        providers: {
          providers: [directProvider("acp-antigravity", "Antigravity")],
        },
        sdk: {
          system: {
            providerStates: async () =>
              providerState("acp-antigravity", "ready"),
          },
          threads: {
            spawn: async (request: unknown) => {
              spawned.push(request);
              return makeThreadResponse({ id: "thr_direct" });
            },
          },
        },
      },
    );
    const composer = await slot.findByTestId("bb-new-thread-composer");
    expect(composer.getAttribute("data-default-provider-id")).toBe(
      "acp-antigravity",
    );
    expect(composer.getAttribute("data-default-project-id")).toBe("proj_1");
    expect(composer.getAttribute("data-draft-key")).toBe(
      "account-pool/new-thread/acp-antigravity",
    );
    expect(slot.queryByRole("status")).toBeNull();
    fireEvent.click(slot.getByTestId("bb-new-thread-composer-submit"));
    await waitFor(() => expect(spawned).toHaveLength(1));
    expect(spawned[0]).toMatchObject({
      providerId: "acp-antigravity",
      projectId: "proj_1",
    });
    expect(spawned[0]).not.toHaveProperty("pluginMetadata");
    expect(
      slot.rpcCalls.filter(({ method }) =>
        method.startsWith("svc.account-pool"),
      ),
    ).toEqual([]);
    await waitFor(() =>
      expect(slot.navigateCalls).toMatchObject([
        { method: "toThread", threadId: "thr_direct" },
      ]),
    );
  });

  it.each([
    ["unauthenticated", true],
    ["expired", true],
    ["unknown", false],
  ] as const)(
    "shows the Grok Build sign-in step only when bb reports it: %s",
    async (reported, shown) => {
      let checked = 0;
      const slot = renderSlot(
        app.navPanels[0]!,
        { subPath: "acp-grok", experimental_search: "" },
        {
          providers: { providers: [directProvider("acp-grok", "Grok Build")] },
          sdk: {
            system: {
              providerStates: async () => {
                checked += 1;
                return providerState("acp-grok", reported);
              },
            },
          },
        },
      );
      await slot.findByTestId("bb-new-thread-composer");
      await waitFor(() => expect(checked).toBe(1));
      if (shown)
        expect((await slot.findByRole("status")).textContent).toBe(
          "Sign-in needed. Run `login` on the machine to sign in.",
        );
      else expect(slot.queryByRole("status")).toBeNull();
    },
  );

  it("gives separate account compose pages isolated draft keys and seeds pluginMetadata before spawning", async () => {
    const navPanel = app.navPanels.find(
      (panel) => panel.id === "account-thread",
    );
    expect(navPanel).toBeDefined();
    const preparedMetadata: ThreadAccountMetadata = {
      accountBinding: { provider: "codex", accountId: work.id },
      "bb.requiredProviderRoute": {
        providerId: "codex",
        marker: {
          name: "BB_ACCOUNT_POOL_REQUIRED_ACCOUNT_ID",
          value: work.id,
        },
        requiredEnv: ["CODEX_OPENAI_BASE_URL", "CODEX_POOL_AUTH_TOKEN"],
      },
    };
    const spawned: unknown[] = [];
    const slot = renderSlot(
      navPanel!,
      { subPath: work.id, experimental_search: "?projectId=proj_1" },
      {
        services: poolServices([personal, work], {
          prepare: () => preparedMetadata,
        }),
        sdk: {
          threads: {
            spawn: async (request: unknown) => {
              spawned.push(request);
              return makeThreadResponse({ id: "thr_work_1" });
            },
          },
        },
      },
    );
    const composer = await slot.findByTestId("bb-new-thread-composer");
    expect(composer.getAttribute("data-draft-key")).toBe(
      `account-pool/new-thread/${work.id}`,
    );
    expect(composer.getAttribute("data-default-provider-id")).toBe("codex");
    expect(composer.getAttribute("data-default-project-id")).toBe("proj_1");

    fireEvent.click(slot.getByTestId("bb-new-thread-composer-submit"));
    await waitFor(() => expect(spawned).toHaveLength(1));
    expect(spawned[0]).toMatchObject({
      providerId: "codex",
      projectId: "proj_1",
      pluginMetadata: preparedMetadata,
    });
  });
});
