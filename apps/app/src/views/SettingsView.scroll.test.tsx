// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { pluginShellSummaryQueryKey } from "@/hooks/queries/query-keys";
import { SETTINGS_SECTION_ROUTE_PATH } from "@/lib/route-paths";
import {
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "@/lib/plugin-frontend-boot-state";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { SETTINGS_SLOTS } from "@/lib/settings-slots";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { loadSettingsViews } from "@/settings-sections/parts";
import { SettingsView } from "./SettingsView";

vi.mock("@/lib/sdk", () => ({
  sdk: { system: { config: async () => makeSystemConfig() } },
}));

function section(id: string, text: string) {
  return {
    kind: "contribution" as const,
    target: SETTINGS_SLOTS.section,
    id,
    order: 0,
    data: { label: id, icon: "Info", search: { keywords: [], settings: [] } },
    component: () => <p>{text}</p>,
  };
}

beforeAll(loadSettingsViews);
beforeEach(() => {
  markPluginFrontendsSettled();
  setPluginSlotRegistrations(
    "pages",
    makePluginRegistrationSet({
      appSlots: [section("first", "First page"), section("second", "Second")],
    }),
  );
});
afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  resetPluginFrontendBootStateForTest();
});

it("does not carry a settings page's scroll offset to another section or back", async () => {
  const { queryClient, wrapper } = createQueryClientTestHarness();
  queryClient.setQueryData(pluginShellSummaryQueryKey(), []);
  const router = createMemoryRouter(
    [{ path: SETTINGS_SECTION_ROUTE_PATH, element: <SettingsView /> }],
    { initialEntries: ["/settings/first"] },
  );
  const { container } = render(<RouterProvider router={router} />, { wrapper });
  const viewport = () =>
    container.querySelector<HTMLElement>("[data-page-scroll-viewport]")!;

  await act(() => router.navigate("/settings/second"));
  viewport().scrollTop = 400;
  await act(() => router.navigate(-1));
  expect(screen.getByText("First page")).toBeTruthy();
  expect(viewport().scrollTop).toBe(0);

  viewport().scrollTop = 100;
  await act(() => router.navigate("/settings/first"));
  expect(viewport().scrollTop).toBe(100);

  await act(() => router.navigate("/settings/second"));
  expect(screen.queryByText("First page")).toBeNull();
  expect(viewport().scrollTop).toBe(0);
});
