// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { InstalledPlugin } from "@bb/server-contract";
import { makePluginShellSummary } from "@/test/fixtures/plugins";
import { PluginEnabledSwitch } from "./PluginEnabledSwitch";
import { RequiredPluginNotice } from "./RequiredPluginNotice";

const mocks = vi.hoisted(() => ({
  summary: vi.fn(),
  setPluginEnabled: vi.fn(),
  reloadPlugin: vi.fn(),
}));

vi.mock("@/hooks/queries/plugin-shell-summary-queries", async (original) => ({
  ...(await original<object>()),
  usePluginShellSummary: mocks.summary,
}));
vi.mock("@/hooks/queries/plugin-settings-queries", async (original) => ({
  ...(await original<object>()),
  setPluginEnabled: mocks.setPluginEnabled,
}));
vi.mock("@/hooks/queries/plugin-management-queries", async (original) => ({
  ...(await original<object>()),
  reloadPlugin: mocks.reloadPlugin,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderNotice(overrides: Partial<InstalledPlugin> | null) {
  mocks.summary.mockReturnValue({
    data:
      overrides === null
        ? []
        : [makePluginShellSummary({ id: "bb--composer", ...overrides })],
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RequiredPluginNotice pluginId="bb--composer" part="composer" />
    </QueryClientProvider>,
  );
}

it("turns a required plugin back on", async () => {
  mocks.setPluginEnabled.mockResolvedValue(undefined);
  renderNotice({ enabled: false, status: "disabled" });
  expect(screen.getByRole("status").textContent).toContain(
    "The composer is turned off.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
  await waitFor(() =>
    expect(mocks.setPluginEnabled).toHaveBeenCalledWith(
      expect.anything(),
      "bb--composer",
      true,
    ),
  );
});

it("says why a required plugin did not start, and restarts it", async () => {
  mocks.reloadPlugin.mockRejectedValue(new Error("still broken"));
  renderNotice({ enabled: true, status: "error", statusDetail: "boom" });
  const notice = screen.getByRole("status");
  expect(notice.textContent).toContain("The composer isn't running.boom");
  fireEvent.click(screen.getByRole("button", { name: "Restart" }));
  await waitFor(() => expect(notice.textContent).toContain("still broken"));
  expect(mocks.setPluginEnabled).not.toHaveBeenCalled();
});

it("offers no repair for a plugin that is not installed", () => {
  renderNotice(null);
  expect(screen.getByRole("status").textContent).toBe(
    "The composer is not installed.",
  );
  expect(screen.queryByRole("button")).toBeNull();
});

it("locks the switch only while bb's own required plugin is on", () => {
  const change = vi.fn();
  const view = (id: string, provenance: "builtin" | "direct", enabled = true) =>
    render(
      <PluginEnabledSwitch
        plugin={{ id, provenance }}
        enabled={enabled}
        pending={false}
        label={id}
        onChange={change}
      />,
    );
  view("bb--composer", "builtin");
  const locked = screen.getByRole("switch", {
    name: "bb--composer is always on",
  });
  expect(locked.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(locked);
  expect(change).not.toHaveBeenCalled();
  cleanup();
  view("bb--composer", "builtin", false);
  fireEvent.click(screen.getByRole("switch", { name: "Enable bb--composer" }));
  expect(change).toHaveBeenLastCalledWith(true);
  cleanup();
  view("navigation", "direct");
  fireEvent.click(screen.getByRole("switch", { name: "Disable navigation" }));
  expect(change).toHaveBeenLastCalledWith(false);
});
