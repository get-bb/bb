// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { UsageProvider } from "./usage-schema.js";
import type { SidebarThread } from "@get-bb/plugin/ui";
import {
  installTestPluginRuntime,
  loadPluginApp,
  mountPluginContentScripts,
  renderSlot,
} from "@get-bb/plugin/testing/app";

installTestPluginRuntime();

type RemoteCall = (
  pluginId: string,
  method: string,
  input: unknown,
) => Promise<unknown>;

const GET_USAGE = "svc.bb--provider-usage.usage.getUsage";
const RENAME_ACCOUNT = "svc.bb--provider-usage.usage.renameAccount";

function loadApp(call: RemoteCall) {
  return loadPluginApp(() => import("./app"), {
    pluginId: "bb--provider-usage",
    remote: { signal: new AbortController().signal, call },
  });
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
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
      getUsage: async () => ({ machines: [] }),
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

function threadOnMachine(hostId: string, hostName: string): SidebarThread {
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
    experimental_workEnvironmentIds: [],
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
    const call = vi.fn<RemoteCall>(async () => ({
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
              logoUrl: "/api/v1/system/providers/claude-code/logo?h=claude",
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
    }));
    const app = await loadApp(call);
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
      expect(call).toHaveBeenCalledWith(
        "bb--provider-usage",
        GET_USAGE,
        {
          force: false,
          machineIds: null,
          maxAgeMs: 30 * 60_000,
          providerIds: [],
        },
        expect.any(AbortSignal),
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
      expect(call).toHaveBeenCalledWith(
        "bb--provider-usage",
        GET_USAGE,
        {
          force: false,
          machineIds: ["source:account-pool"],
          maxAgeMs: 2 * 60_000,
          providerIds: ["codex", "claude-code"],
        },
        expect.any(AbortSignal),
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
    const callsBeforeManualRefresh = call.mock.calls.length;
    fireEvent.click(reloadButton);
    await waitFor(() =>
      expect(call).toHaveBeenCalledTimes(callsBeforeManualRefresh + 1),
    );
    expect(call.mock.calls.at(-1)?.[2]).toEqual({
      force: true,
      machineIds: ["host-intel"],
      maxAgeMs: 0,
      providerIds: [],
    });

    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    window.dispatchEvent(new Event("blur"));
    now.mockReturnValue(5 * 60_000 + 1_001);
    const callsBeforeFocus = call.mock.calls.length;
    window.dispatchEvent(new Event("focus"));
    await waitFor(() =>
      expect(call).toHaveBeenCalledTimes(callsBeforeFocus + 1),
    );
    expect(call.mock.calls.at(-1)?.[2]).toEqual({
      force: false,
      machineIds: null,
      maxAgeMs: 5 * 60_000,
      providerIds: [],
    });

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
      () => Promise.reject(new Error("bb connect temporarily unavailable")),
      () => Promise.reject(new SyntaxError("bb connect is not JSON")),
      () => Promise.resolve({ machines: "invalid" }),
    ]) {
      await waitFor(() =>
        expect(
          slot
            .getByRole("button", { name: "Reload provider usage" })
            .hasAttribute("disabled"),
        ).toBe(false),
      );
      call.mockImplementationOnce(failure);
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
    id: "account",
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
  const app = await loadApp(async () => ({
    machines: [
      {
        id: "source:pool",
        displayName: "Review pool",
        status: "connected",
        providers: state === "empty" ? [] : [account],
        error: state === "source-error" ? "private backend error" : null,
      },
    ],
  }));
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

it("shows unpooled providers beside pooled accounts with a logo and rename on every one", async () => {
  const provider = (
    providerId: string,
    displayName: string,
    accountLabel: string | null,
  ): UsageProvider => ({
    id: `${accountLabel === null ? "local" : "pool"}:${providerId}`,
    providerId,
    accountLabel,
    displayName,
    logoUrl: `/${providerId}.svg`,
    icon: null,
    strings: { iconTint: null },
    signInHint: "Sign in.",
    expiredHint: "Sign in again.",
    usage: {
      status: "ok",
      accountEmail: accountLabel === null ? null : "work@example.com",
      planLabel: null,
      windows: [
        { label: "Weekly limit", usedPercent: 12, resetsAt: null, cost: null },
      ],
    },
  });
  let pooledName = "work@example.com";
  const requests: Array<{ method: string; body: Record<string, unknown> }> = [];
  const app = await loadApp(async (_pluginId, method, input) => {
    const body = z.record(z.string(), z.unknown()).parse(input);
    requests.push({ method, body });
    if (method === RENAME_ACCOUNT) {
      if (body.name === "Taken") throw new Error("Choose a different name.");
      pooledName = String(body.name);
      return { name: pooledName };
    }
    return {
      machines: [
        {
          id: "host",
          displayName: "Mac",
          status: "connected",
          error: null,
          providers: [
            provider("codex", "Codex", null),
            provider("acp-antigravity", "Antigravity", null),
          ],
        },
        {
          id: "source:pool",
          displayName: "Account Pooler",
          status: "connected",
          error: null,
          providers: [provider("codex", "Codex", pooledName)],
        },
      ],
    };
  });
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
  const pooled = await slot.findByRole("region", {
    name: "Codex work@example.com",
  });
  const antigravity = slot.getByRole("region", { name: "Antigravity" });
  expect(slot.getAllByRole("region")).toEqual([pooled, antigravity]);
  expect(
    pooled.querySelector('[data-provider-logo="/codex.svg"]'),
  ).not.toBeNull();
  expect(
    antigravity.querySelector('[data-provider-logo="/acp-antigravity.svg"]'),
  ).not.toBeNull();
  expect(slot.getByRole("button", { name: "Rename Antigravity" })).toBeTruthy();

  const measured = () =>
    requests
      .filter(({ body }) => Array.isArray(body.machineIds))
      .map(({ body }) => JSON.stringify([body.machineIds, body.providerIds]));
  await waitFor(() =>
    expect(new Set(measured())).toEqual(
      new Set([
        JSON.stringify([["source:pool"], ["codex"]]),
        JSON.stringify([["host"], ["acp-antigravity"]]),
      ]),
    ),
  );

  fireEvent.click(slot.getByRole("tab", { name: "Codex" }));
  expect(
    slot
      .getByRole("region", { name: "Codex work@example.com" })
      .querySelector('[data-provider-logo="/codex.svg"]'),
  ).not.toBeNull();
  fireEvent.click(
    slot.getByRole("button", { name: "Rename work@example.com" }),
  );
  const input = slot.getByLabelText("Name for work@example.com");
  fireEvent.change(input, { target: { value: "Taken" } });
  fireEvent.click(slot.getByRole("button", { name: "Save" }));
  expect((await slot.findByRole("alert")).textContent).toBe(
    "Choose a different name.",
  );
  await waitFor(() => expect(input).toHaveProperty("disabled", false));
  fireEvent.change(input, { target: { value: "Codex Work" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await slot.findByRole("region", { name: "Codex Work" });
  expect(slot.getByText("work@example.com")).toBeTruthy();
  await waitFor(() =>
    expect(slot.queryByRole("button", { name: "Save" })).toBeNull(),
  );
  expect(
    requests.filter(({ method }) => method === RENAME_ACCOUNT).at(-1)?.body,
  ).toEqual({ id: "pool:codex", name: "Codex Work" });
  await mounted.lifecycle.dispose();
});

it("shortens model-scoped window labels in the sidebar card", async () => {
  const app = await loadApp(async () => ({
    machines: [
      {
        id: "host-m4",
        displayName: "M4",
        status: "connected",
        error: null,
        providers: [
          {
            id: "acp-antigravity",
            providerId: "acp-antigravity",
            accountLabel: null,
            displayName: "Antigravity",
            logoUrl: null,
            icon: null,
            strings: { iconTint: null },
            signInHint: "Sign in to Antigravity.",
            expiredHint: "Sign in to Antigravity again.",
            usage: {
              status: "ok",
              accountEmail: null,
              planLabel: null,
              windows: [
                "Five-hour limit · Gemini Models",
                "Daily limit · Gemini Models",
                "Weekly · Gemini Models",
              ].map((label) => ({
                label,
                usedPercent: 10,
                resetsAt: null,
                cost: null,
              })),
            },
          },
        ],
      },
    ],
  }));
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
    expect(slot.getByText("5h · Gemini Models")).toBeTruthy(),
  );
  expect(slot.getByText("1d · Gemini Models")).toBeTruthy();
  expect(slot.getByText("7d · Gemini Models")).toBeTruthy();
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
  const snapshot = (usage: UsageProvider["usage"]) => ({
    machines: [
      {
        id: "source:pool",
        displayName: "Review pool",
        status: "connected",
        providers: [account(usage)],
        error: null,
      },
    ],
  });
  let releaseInventory: (() => void) | null = null;
  const call = vi.fn<RemoteCall>(async (_pluginId, _method, input) => {
    const { providerIds } = input as { providerIds: string[] };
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
    if (call.mock.calls.length === 1) return snapshot(null);
    await new Promise<void>((resolve) => {
      releaseInventory = resolve;
    });
    return snapshot(null);
  });
  const app = await loadApp(call);
  const mounted = await mountPluginContentScripts(app, {
    pluginId: "bb--provider-usage",
  });
  await waitFor(() => expect(call).toHaveBeenCalledTimes(1));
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
