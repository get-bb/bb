// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UsageProvider } from "./usage-schema.js";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import {
  loadPluginApp,
  mountPluginContentScripts,
  renderSlot,
} from "@get-bb/plugin-sdk/testing/app";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("identifies visible percentages as quota used across provider tabs and windows", async () => {
  const { ProviderUsageStatusContent } = await import("./app.js");
  const providers: UsageProvider[] = ["Codex", "Claude Code"].map(
    (displayName) => ({
      id: displayName,
      providerId: displayName,
      displayName,
      accountLabel: null,
      logoUrl: null,
      icon: null,
      strings: { iconTint: null },
      signInHint: "Sign in.",
      expiredHint: "Sign in again.",
      usage: {
        status: "ok",
        accountEmail: null,
        planLabel: null,
        windows: [
          {
            label: "Five-hour limit",
            usedPercent: 100,
            resetsAt: new Date(Date.now() + 3 * 3600_000).toISOString(),
            cost: null,
          },
          {
            label: "Weekly limit",
            usedPercent: 25,
            resetsAt: null,
            cost: null,
          },
        ],
      },
    }),
  );
  const slot = renderSlot(
    { component: ProviderUsageStatusContent },
    {
      pluginId: "bb--provider-usage",
      dismiss: () => {},
      threadMachineId: null,
      refreshEnabled: false,
      snapshot: {
        data: {
          machines: [
            {
              id: "quota-direction-machine",
              displayName: "Test machine",
              status: "connected",
              error: null,
              providers,
            },
          ],
        },
        error: null,
        isRefreshing: false,
      },
    },
  );

  for (const name of ["All accounts", "Codex", "Claude Code"]) {
    fireEvent.click(slot.getByRole("tab", { name }));
    const label = slot.getByText("Quota used");
    expect(label.closest('[hidden], [aria-hidden="true"]')).toBeNull();
    const rowCount = name === "All accounts" ? 2 : 1;
    expect(slot.getAllByText("100%")).toHaveLength(rowCount);
    expect(slot.getAllByText("25%")).toHaveLength(rowCount);
    expect(
      slot.getAllByRole("button", {
        name: /Five-hour limit: 100% used\. Resets /,
      }),
    ).toHaveLength(rowCount);
    const weeklyWindows = slot.getAllByRole("button", {
      name: "Weekly limit: 25% used. Reset time not reported",
    });
    expect(weeklyWindows).toHaveLength(rowCount);
    expect(slot.getAllByText("3h")).toHaveLength(rowCount);
    fireEvent.click(weeklyWindows[0]!);
    expect(
      slot.getAllByText("Reset time not reported.").length,
    ).toBeGreaterThan(0);
  }
});

function threadOnMachine(
  hostId: string,
  hostName: string,
): PluginSidebarThread {
  return {
    id: "thread-active",
    projectId: "project-one",
    title: "Active thread",
    titleFallback: null,
    displayTitle: "Active thread",
    parentThreadId: null,
    parentNotifications: "auto",
    lifecycleOwnerThreadId: null,
    sourceThreadId: null,
    sectionId: null,
    originKind: null,
    originPluginId: null,
    providerId: "codex",
    status: "idle",
    runtimeStatus: "idle",
    queuedWork: "none",
    hasPendingInteraction: false,
    activity: {
      workflows: 0,
      backgroundAgents: 0,
      backgroundCommands: 0,
      planMode: 0,
    },
    indicator: "none",
    indicatorLabel: null,
    isUnread: false,
    isPinned: false,
    pinnedAt: null,
    pinSortKey: null,
    isArchived: false,
    archivedAt: null,
    href: "/projects/project-one/threads/thread-active",
    isHidden: false,
    environment: null,
    host: { id: hostId, name: hostName, experimental_icon: "machine:unknown" },
    createdAt: 1,
    updatedAt: 1,
    lastReadAt: 1,
    latestAttentionAt: 1,
    experimental_statusChangedAt: 0,
  };
}

describe("provider usage footer disclosure", () => {
  it("aggregates every machine and keeps machine and provider selection local to the card", async () => {
    const pooledAccounts: UsageProvider[] = (
      [
        ["codex", "Codex", "team@example.com", 46],
        ["codex", "Codex", "personal@example.com", 82],
        ["claude-code", "Claude Code", "claude-team@example.com", 97],
      ] as const
    ).map(([providerId, displayName, email, usedPercent]) => ({
      id: email,
      providerId: providerId,
      accountLabel: email,
      displayName: displayName,
      logoUrl: `/api/v1/system/providers/${providerId}/logo`,
      icon: null,
      strings: { iconTint: null },
      signInHint: "Sign in.",
      expiredHint: "Sign in again.",
      usage: {
        status: "ok",
        accountEmail: email,
        planLabel: "Pro",
        windows: [
          {
            label: "Weekly limit",
            usedPercent: usedPercent,
            resetsAt:
              email === "personal@example.com"
                ? new Date(Date.now() + 51 * 60 * 60_000).toISOString()
                : null,
            cost: null,
          },
        ],
      },
    }));
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(
          JSON.stringify({
            ok: true,
            result: {
              machines: [
                {
                  id: "host-m4",
                  displayName: "M4",
                  status: "connected",
                  error: null,
                  providers: [
                    {
                      id: "claude-code",
                      providerId: "claude-code",
                      accountLabel: null,
                      displayName: "Claude Code",
                      logoUrl:
                        "/api/v1/system/providers/claude-code/logo?h=claude",
                      icon: null,
                      strings: {
                        iconTint: { light: "#D97757", dark: "#E38A6E" },
                      },
                      signInHint: "Sign in to Claude Code.",
                      expiredHint: "Sign in to Claude Code again.",
                      usage: {
                        status: "ok",
                        accountEmail: "claude@example.com",
                        planLabel: "Max",
                        windows: [
                          {
                            label: "Five-hour limit",
                            usedPercent: 82,
                            resetsAt: "2099-09-02T18:42:00.000Z",
                            cost: null,
                          },
                        ],
                      },
                    },
                    {
                      id: "codex",
                      providerId: "codex",
                      accountLabel: null,
                      displayName: "Codex",
                      logoUrl: "/api/v1/system/providers/codex/logo?h=codex",
                      icon: null,
                      strings: { iconTint: null },
                      signInHint: "Sign in to Codex.",
                      expiredHint: "Sign in to Codex again.",
                      usage: {
                        status: "ok",
                        accountEmail: "codex@example.com",
                        planLabel: "Plus",
                        windows: [
                          {
                            label: "Weekly limit",
                            usedPercent: 37,
                            resetsAt: null,
                            cost: null,
                          },
                        ],
                      },
                    },
                  ],
                },
                {
                  id: "host-m5",
                  displayName: "M5",
                  status: "connected",
                  error: null,
                  providers: [
                    {
                      id: "codex",
                      providerId: "codex",
                      accountLabel: null,
                      displayName: "Codex",
                      logoUrl: "/api/v1/system/providers/codex/logo?h=codex",
                      icon: null,
                      strings: { iconTint: null },
                      signInHint: "Sign in to Codex.",
                      expiredHint: "Sign in to Codex again.",
                      usage: {
                        status: "ok",
                        accountEmail: "codex@example.com",
                        planLabel: "Plus",
                        windows: [
                          {
                            label: "Weekly limit",
                            usedPercent: 97,
                            resetsAt: null,
                            cost: null,
                          },
                        ],
                      },
                    },
                  ],
                },
                {
                  id: "source:account-pool",
                  displayName: "Account Pooler",
                  status: "connected",
                  error: null,
                  providers: pooledAccounts,
                },
                {
                  id: "host-intel",
                  displayName: "Intel",
                  status: "disconnected",
                  error: null,
                  providers: [],
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const app = await loadPluginApp(() => import("./app"));
    const mounted = await mountPluginContentScripts(app, {
      pluginId: "bb--provider-usage",
    });
    const item = app.experimentalSidebarFooterItems[0];
    expect(item).toMatchObject({
      kind: "disclosure",
      id: "usage",
      label: "Provider usage",
      icon: "ChartColumn",
    });
    if (item?.kind !== "disclosure") throw new Error("missing disclosure");

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/plugins/bb--provider-usage/rpc/getUsage",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            force: false,
            machineIds: null,
            maxAgeMs: 30 * 60_000,
            providerIds: [],
          }),
        }),
      ),
    );
    const dismiss = vi.fn();
    const slot = renderSlot(
      item,
      { dismiss },
      {
        pluginId: "bb--provider-usage",
        context: { threadId: "thread-active" },
        sidebarThreads: {
          threads: [threadOnMachine("host-m5", "M5")],
        },
      },
    );
    expect(
      slot.getByRole("button", { name: "Usage machine: Account Pooler" }),
    ).toBeTruthy();
    expect(
      slot
        .getByRole("tab", { name: "All accounts" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(
      slot.getAllByRole("region").map((row) => row.getAttribute("aria-label")),
    ).toEqual([
      "Codex team@example.com",
      "Codex personal@example.com",
      "Claude Code claude-team@example.com",
    ]);
    expect(
      slot
        .getAllByRole("region")
        .map((row) =>
          row
            .querySelector('[data-provider-kind="agent"]')
            ?.getAttribute("data-provider-id"),
        ),
    ).toEqual(["codex", "codex", "claude-code"]);
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/plugins/bb--provider-usage/rpc/getUsage",
        expect.objectContaining({
          body: JSON.stringify({
            force: false,
            machineIds: ["source:account-pool"],
            maxAgeMs: 2 * 60_000,
            providerIds: ["codex", "claude-code"],
          }),
        }),
      ),
    );
    fireEvent.pointerDown(
      slot.getByRole("button", { name: "Usage machine: Account Pooler" }),
      { button: 0 },
    );
    fireEvent.click(slot.getByRole("menuitemradio", { name: "M5" }));
    const machinePicker = slot.getByRole("button", {
      name: "Usage machine: M5",
    });
    expect(
      slot.getByRole("heading", { name: "codex@example.com" }),
    ).toBeTruthy();
    expect(slot.getByText("97%")).toBeTruthy();
    expect(
      localStorage.getItem("bb.bb--provider-usage.selected-machine.v1"),
    ).toBe("host-m5");

    fireEvent.pointerDown(machinePicker, { button: 0 });
    fireEvent.click(slot.getByRole("menuitemradio", { name: "M4" }));
    const allTab = slot.getByRole("tab", { name: "All accounts" });
    const claudeTab = slot.getByRole("tab", { name: "Claude Code" });
    const codexTab = slot.getByRole("tab", { name: "Codex" });
    fireEvent.keyDown(allTab, { key: "ArrowRight" });
    expect(claudeTab.getAttribute("aria-selected")).toBe("true");
    expect(
      slot
        .getByRole("button", { name: "Usage machine: M4" })
        .closest('[data-provider-usage-header=""]'),
    ).toBe(claudeTab.closest('[data-provider-usage-header=""]'));
    expect(
      claudeTab.querySelector("[data-provider-logo*='claude-code']"),
    ).not.toBeNull();
    expect(
      codexTab.querySelector("[data-provider-logo*='/codex/']"),
    ).not.toBeNull();
    expect(
      slot.getByRole("heading", { name: "claude@example.com" }),
    ).toBeTruthy();
    expect(slot.getByText("82%")).toBeTruthy();

    fireEvent.click(codexTab);
    expect(
      slot.getByRole("heading", { name: "codex@example.com" }),
    ).toBeTruthy();
    expect(slot.getByText("37%")).toBeTruthy();
    fireEvent.keyDown(codexTab, { key: "ArrowLeft" });
    expect(claudeTab.getAttribute("aria-selected")).toBe("true");

    fireEvent.pointerDown(
      slot.getByRole("button", { name: "Usage machine: M4" }),
      { button: 0 },
    );
    fireEvent.click(slot.getByRole("menuitemradio", { name: "Intel" }));
    expect(
      slot.getByText(
        "Intel is offline. Usage will refresh when it reconnects.",
      ),
    ).toBeTruthy();
    fireEvent.click(
      slot.getByRole("button", { name: "Collapse provider usage" }),
    );
    expect(dismiss).toHaveBeenCalledOnce();
    const reloadButton = slot.getByRole("button", {
      name: "Reload provider usage",
    }) as HTMLButtonElement;
    await waitFor(() => expect(reloadButton.disabled).toBe(false));
    const callsBeforeManualRefresh = fetchMock.mock.calls.length;
    fireEvent.click(reloadButton);
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledTimes(callsBeforeManualRefresh + 1),
    );
    expect(fetchMock.mock.calls.at(-1)?.[1]).toEqual(
      expect.objectContaining({
        body: JSON.stringify({
          force: true,
          machineIds: ["host-intel"],
          maxAgeMs: 0,
          providerIds: [],
        }),
      }),
    );

    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    window.dispatchEvent(new Event("blur"));
    now.mockReturnValue(5 * 60_000 + 1_001);
    const callsBeforeFocus = fetchMock.mock.calls.length;
    window.dispatchEvent(new Event("focus"));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledTimes(callsBeforeFocus + 1),
    );
    expect(fetchMock.mock.calls.at(-1)?.[1]).toEqual(
      expect.objectContaining({
        body: JSON.stringify({
          force: false,
          machineIds: null,
          maxAgeMs: 5 * 60_000,
          providerIds: [],
        }),
      }),
    );

    now.mockRestore();
    fireEvent.pointerDown(
      slot.getByRole("button", { name: "Usage machine: Intel" }),
      { button: 0 },
    );
    fireEvent.click(
      slot.getByRole("menuitemradio", { name: "Account Pooler" }),
    );
    expect(slot.getAllByRole("tab")).toHaveLength(3);
    const poolCodexTab = slot.getByRole("tab", { name: "Codex" });
    expect(
      slot.container.querySelector("[data-provider-usage-tone]"),
    ).toBeNull();
    fireEvent.click(poolCodexTab);
    expect(
      poolCodexTab.querySelector("[data-provider-logo*='/codex/']"),
    ).not.toBeNull();
    expect(poolCodexTab.querySelector("[data-provider-usage-tone]")).toBeNull();
    expect(
      slot
        .getByRole("tab", { name: "Claude Code" })
        .querySelector('[data-provider-usage-tone="critical"]'),
    ).not.toBeNull();
    expect(slot.getAllByText("team@example.com")).toHaveLength(1);
    expect(slot.getAllByText("personal@example.com")).toHaveLength(1);
    expect(slot.getByText("46%")).toBeTruthy();
    expect(slot.getByText("2d 3h")).toBeTruthy();
    expect(
      slot.getAllByRole("heading").map((heading) => heading.textContent),
    ).toEqual(["team@example.com", "personal@example.com"]);
    const windowButton = slot.getByRole("button", {
      name: "Weekly limit: 46% used. Reset time not reported",
    });
    fireEvent.click(windowButton);
    expect(slot.getByText("Reset time not reported.")).toBeTruthy();
    expect(slot.getByText("82%")).toBeTruthy();
    fireEvent.click(slot.getByRole("tab", { name: "Claude Code" }));
    expect(slot.getByText("claude-team@example.com")).toBeTruthy();
    expect(slot.queryByText("personal@example.com")).toBeNull();
    const diagnostics = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    for (const failure of [
      () => new Response("bb connect temporarily unavailable", { status: 503 }),
      () => new Response("bb connect is not JSON", { status: 200 }),
      () => Response.json({ ok: true, result: { machines: "invalid" } }),
    ]) {
      await waitFor(() =>
        expect(
          slot
            .getByRole("button", { name: "Reload provider usage" })
            .hasAttribute("disabled"),
        ).toBe(false),
      );
      fetchMock.mockResolvedValueOnce(failure());
      fireEvent.click(
        slot.getByRole("button", { name: "Reload provider usage" }),
      );
      await waitFor(() =>
        expect(
          slot.getByText("Couldn’t refresh. Showing last update."),
        ).toBeTruthy(),
      );
      expect(slot.getByText("claude-team@example.com")).toBeTruthy();
      expect(
        slot.queryByText(/Unexpected token|bb connect|invalid JSON/i),
      ).toBeNull();
      fireEvent.click(
        slot.getByRole("button", { name: "Reload provider usage" }),
      );
      await waitFor(() =>
        expect(
          slot.queryByText("Couldn’t refresh. Showing last update."),
        ).toBeNull(),
      );
    }
    expect(diagnostics).toHaveBeenCalledTimes(3);
    await mounted.lifecycle.dispose();
  }, 15_000);
});

it.each([
  ["empty", "No accounts report usage yet."],
  ["expired", "Sign in again in the source plugin’s settings."],
  [
    "unauthenticated",
    "Sign in to this account in the source plugin’s settings.",
  ],
  ["no-limits", "No usage limits reported for this plan."],
  ["source-error", "Couldn’t refresh. Showing last update."],
  ["reset-since-update", "Limits have reset since the last update."],
] as const)("renders the %s shared-source state", async (state, expected) => {
  const usage: UsageProvider["usage"] =
    state === "expired" || state === "unauthenticated"
      ? { status: state }
      : {
          status: "ok",
          accountEmail: "review@example.com",
          planLabel: null,
          windows:
            state === "no-limits"
              ? []
              : [
                  {
                    label: "Weekly limit",
                    usedPercent: 42,
                    resetsAt:
                      state === "reset-since-update"
                        ? new Date(Date.now() - 60_000).toISOString()
                        : null,
                    cost: null,
                  },
                ],
        };
  const account: UsageProvider = {
    id: "pool:account",
    providerId: "codex",
    accountLabel: "review@example.com",
    displayName: "Codex",
    logoUrl: null,
    icon: null,
    strings: { iconTint: null },
    signInHint: "Sign in to this account in the source plugin’s settings.",
    expiredHint: "Sign in again in the source plugin’s settings.",
    ...(state === "reset-since-update"
      ? { refreshError: "Usage checks are rate-limited." }
      : {}),
    usage,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        ok: true,
        result: {
          machines: [
            {
              id: "source:pool",
              displayName: "Review pool",
              status: "connected",
              providers: state === "empty" ? [] : [account],
              error: state === "source-error" ? "private backend error" : null,
            },
          ],
        },
      }),
    ),
  );
  const app = await loadPluginApp(() => import("./app"));
  const mounted = await mountPluginContentScripts(app, {
    pluginId: "bb--provider-usage",
  });
  const item = app.experimentalSidebarFooterItems[0];
  if (item?.kind !== "disclosure") throw new Error("missing disclosure");
  const slot = renderSlot(
    item,
    { dismiss: vi.fn() },
    { pluginId: "bb--provider-usage" },
  );
  await waitFor(() =>
    expect(slot.getByText(expected, { exact: false })).toBeTruthy(),
  );
  expect(slot.queryByRole("button", { name: "Sign in" }) !== null).toBe(
    state === "expired" || state === "unauthenticated",
  );
  if (state === "reset-since-update") {
    expect(slot.queryByText("42%")).toBeNull();
    expect(slot.getByText("Usage checks are rate-limited.")).toBeTruthy();
  }
  if (state === "source-error") {
    expect(slot.getByText("42%")).toBeTruthy();
    expect(slot.queryByText("private backend error")).toBeNull();
    expect(
      slot.queryByRole("button", { name: "Retry usage refresh" }),
    ).toBeNull();
  }
  await mounted.lifecycle.dispose();
});

it("keeps a measured refresh when an older snapshot response arrives late", async () => {
  const account = (usage: UsageProvider["usage"]): UsageProvider => ({
    id: "account",
    providerId: "codex",
    accountLabel: "review@example.com",
    displayName: "Codex",
    logoUrl: null,
    icon: null,
    strings: { iconTint: null },
    signInHint: "Sign in.",
    expiredHint: "Sign in again.",
    usage,
  });
  const snapshot = (usage: UsageProvider["usage"]) =>
    Response.json({
      ok: true,
      result: {
        machines: [
          {
            id: "source:pool",
            displayName: "Review pool",
            status: "connected",
            providers: [account(usage)],
            error: null,
          },
        ],
      },
    });
  let releaseInventory: (() => void) | null = null;
  const fetchMock = vi.fn(
    async (_input: RequestInfo | URL, init?: RequestInit) => {
      const { providerIds } = JSON.parse(String(init?.body)) as {
        providerIds: string[];
      };
      if (providerIds.length > 0)
        return snapshot({
          status: "ok",
          accountEmail: "review@example.com",
          planLabel: null,
          windows: [
            {
              label: "Weekly limit",
              usedPercent: 37,
              resetsAt: null,
              cost: null,
            },
          ],
        });
      if (fetchMock.mock.calls.length === 1) return snapshot(null);
      await new Promise<void>((resolve) => {
        releaseInventory = resolve;
      });
      return snapshot(null);
    },
  );
  vi.stubGlobal("fetch", fetchMock);
  const app = await loadPluginApp(() => import("./app"));
  const mounted = await mountPluginContentScripts(app, {
    pluginId: "bb--provider-usage",
  });
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
  window.dispatchEvent(new Event("blur"));
  now.mockReturnValue(5 * 60_000 + 1_001);
  window.dispatchEvent(new Event("focus"));
  await waitFor(() => expect(releaseInventory).not.toBeNull());
  now.mockRestore();

  const item = app.experimentalSidebarFooterItems[0];
  if (item?.kind !== "disclosure") throw new Error("missing disclosure");
  const slot = renderSlot(
    item,
    { dismiss: vi.fn() },
    { pluginId: "bb--provider-usage" },
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  releaseInventory!();
  await waitFor(() => expect(slot.getByText("37%")).toBeTruthy());
  await waitFor(() =>
    expect(
      slot
        .getByRole("button", { name: "Reload provider usage" })
        .hasAttribute("disabled"),
    ).toBe(false),
  );
  expect(slot.queryByText("Usage not reported.")).toBeNull();
  expect(slot.getByText("37%")).toBeTruthy();
  await mounted.lifecycle.dispose();
});

describe("openSourcePluginSettings", () => {
  it("opens the source plugin's management page when the host supports it", async () => {
    const { openSourcePluginSettings } = await import("./source-sign-in");
    const toPluginManagement = vi.fn();
    const assign = vi.fn();
    openSourcePluginSettings(
      {
        experimental_settingsHref: () => "/settings/plugins/bb--provider-usage",
        experimental_toPluginManagement: toPluginManagement,
      } as never,
      "bb--provider-usage",
      "account-pool",
      assign,
    );
    expect(toPluginManagement).toHaveBeenCalledWith("account-pool");
    expect(assign).not.toHaveBeenCalled();
  });

  it("falls back to the source plugin's settings route on older hosts", async () => {
    const { openSourcePluginSettings } = await import("./source-sign-in");
    const assign = vi.fn();
    openSourcePluginSettings(
      {
        experimental_settingsHref: () => "/settings/plugins/bb--provider-usage",
      } as never,
      "bb--provider-usage",
      "account-pool",
      assign,
    );
    expect(assign).toHaveBeenCalledWith("/settings/plugins/account-pool");
  });
});

it("signs an expired shared account in from its card and reloads its usage", async () => {
  const card = (usage: UsageProvider["usage"]): UsageProvider => ({
    id: "pool:account",
    providerId: "claude-code",
    accountLabel: "review@example.com",
    displayName: "Claude Code",
    logoUrl: null,
    icon: null,
    strings: { iconTint: null },
    signInHint: "This account isn’t signed in.",
    expiredHint: "This account’s session expired.",
    usage,
  });
  let signedIn = false;
  const requests: Array<{ path: string; body: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://bb.test").pathname;
      const body: unknown = JSON.parse(String(init?.body ?? "null"));
      requests.push({ path, body });
      if (path.endsWith("/rpc/startSignIn"))
        return Response.json({
          ok: true,
          result: {
            kind: "code",
            sessionId: "session-1",
            url: "https://claude.ai/oauth/authorize?state=s",
          },
        });
      if (path.endsWith("/rpc/finishSignIn")) {
        signedIn = true;
        return Response.json({ ok: true, result: { status: "complete" } });
      }
      return Response.json({
        ok: true,
        result: {
          machines: [
            {
              id: "source:pool",
              displayName: "Review pool",
              status: "connected",
              providers: [
                card(
                  signedIn
                    ? {
                        status: "ok",
                        accountEmail: "review@example.com",
                        planLabel: null,
                        windows: [
                          {
                            label: "Weekly limit",
                            usedPercent: 38,
                            resetsAt: null,
                            cost: null,
                          },
                        ],
                      }
                    : { status: "expired" },
                ),
              ],
              error: null,
            },
          ],
        },
      });
    }),
  );
  const app = await loadPluginApp(() => import("./app"));
  const mounted = await mountPluginContentScripts(app, {
    pluginId: "bb--provider-usage",
  });
  const item = app.experimentalSidebarFooterItems[0];
  if (item?.kind !== "disclosure") throw new Error("missing disclosure");
  const slot = renderSlot(
    item,
    { dismiss: vi.fn() },
    { pluginId: "bb--provider-usage" },
  );
  try {
    fireEvent.click(await slot.findByRole("button", { name: "Sign in" }));
    const code = await slot.findByLabelText("Sign-in code");
    expect(slot.navigateCalls).toContainEqual({
      method: "openUrl",
      url: "https://claude.ai/oauth/authorize?state=s",
    });
    expect(requests).toContainEqual({
      path: "/api/v1/plugins/bb--provider-usage/rpc/startSignIn",
      body: { pluginId: "pool", resourceId: "account" },
    });
    fireEvent.change(code, { target: { value: " code#s " } });
    fireEvent.click(slot.getByRole("button", { name: "Done" }));
    expect(await slot.findByText("38%")).toBeTruthy();
    expect(requests).toContainEqual({
      path: "/api/v1/plugins/bb--provider-usage/rpc/finishSignIn",
      body: {
        pluginId: "pool",
        resourceId: "account",
        sessionId: "session-1",
        code: "code#s",
      },
    });
    expect(slot.queryByRole("button", { name: "Sign in" })).toBeNull();
  } finally {
    await mounted.lifecycle.dispose();
  }
});
