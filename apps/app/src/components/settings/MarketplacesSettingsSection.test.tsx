// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getNotifications,
  resetNotificationStore,
} from "@/lib/notifications/notification-store";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { MarketplacesSettingsSection } from "./MarketplacesSettingsSection";

const OFFICIAL = {
  name: "bb-community",
  displayName: "BB Community",
  description: null,
  official: true,
  enabled: true,
  canDisable: true,
  sourceKind: "https",
  source: "https://getbb.app/marketplace/v1/marketplace.json",
  resolvedCommit: null,
  entryCount: 3,
  lastRefreshAt: 1_700_000_000_000,
  lastAttemptAt: 1_700_000_000_000,
  lastError: null,
};

const ACME = {
  ...OFFICIAL,
  name: "acme-plugins",
  displayName: "Acme Plugins",
  official: false,
  source: "https://acme.test/marketplace.json",
  entryCount: 2,
};

interface RecordedRequest {
  url: string;
  init: RequestInit | undefined;
}

function stubFetch(
  marketplaces: unknown[],
  addResponse = Response.json({ ok: true, marketplace: ACME }),
): RecordedRequest[] {
  const requests: RecordedRequest[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      requests.push({ url, init });
      if (url === "/api/v1/marketplaces" && init?.method !== "POST") {
        return Response.json({ marketplaces });
      }
      if (url === "/api/v1/marketplaces") {
        return addResponse;
      }
      if (
        url.startsWith("/api/v1/marketplaces/") &&
        init?.method === "DELETE"
      ) {
        return Response.json({ ok: true, convertedPluginIds: ["notes"] });
      }
      if (url.startsWith("/api/v1/marketplaces/") && init?.method === "PATCH") {
        return Response.json({
          ok: true,
          marketplace: { ...OFFICIAL, enabled: false },
        });
      }
      return Response.json({ error: "not found" }, { status: 404 });
    }),
  );
  return requests;
}

afterEach(() => {
  cleanup();
  resetNotificationStore();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("MarketplacesSettingsSection", () => {
  it("drops a typed subdirectory when the source is no longer a git source", async () => {
    const requests = stubFetch([OFFICIAL]);
    const { wrapper } = createQueryClientTestHarness();
    render(<MarketplacesSettingsSection />, { wrapper });

    fireEvent.change(screen.getByLabelText("Marketplace source"), {
      target: { value: "git:https://github.com/acme/agent-plugins.git" },
    });
    fireEvent.change(screen.getByLabelText("Marketplace subdirectory"), {
      target: { value: "bb" },
    });
    fireEvent.change(screen.getByLabelText("Marketplace source"), {
      target: { value: "https://acme.test/marketplace.json" },
    });
    expect(screen.queryByLabelText("Marketplace subdirectory")).toBe(null);
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    await vi.waitFor(() => {
      const post = requests.find(
        (request) =>
          request.url === "/api/v1/marketplaces" &&
          request.init?.method === "POST",
      );
      expect(JSON.parse(String(post?.init?.body))).toEqual({
        source: "https://acme.test/marketplace.json",
      });
    });
  });

  it("retains one alert when adding a marketplace fails", async () => {
    stubFetch(
      [OFFICIAL],
      Response.json(
        { error: "marketplace directory does not exist" },
        { status: 400 },
      ),
    );
    const { wrapper } = createQueryClientTestHarness();
    render(<MarketplacesSettingsSection />, { wrapper });

    fireEvent.change(screen.getByLabelText("Marketplace source"), {
      target: { value: "path:/missing-marketplace" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    await vi.waitFor(() => {
      expect(getNotifications()).toEqual([
        expect.objectContaining({
          title: "Adding the marketplace failed",
          description: "marketplace directory does not exist",
        }),
      ]);
    });
  });
});
