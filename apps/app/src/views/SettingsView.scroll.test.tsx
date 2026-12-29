// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
  pluginShellSummaryQueryKey,
  systemMobileAppReleasesQueryKey,
} from "@/hooks/queries/query-keys";
import { SETTINGS_SECTION_ROUTE_PATH } from "@/lib/route-paths";
import {
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "@/lib/plugin-frontend-boot-state";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { loadSettingsViews } from "@/settings-sections/parts";
import { SettingsView } from "./SettingsView";

vi.mock("@/lib/sdk", () => ({
  sdk: {
    system: {
      config: async () =>
        makeSystemConfig({
          experiments: { ...makeSystemConfig().experiments, sharing: true },
        }),
    },
  },
}));

beforeAll(loadSettingsViews);
beforeEach(markPluginFrontendsSettled);
afterEach(() => {
  cleanup();
  resetPluginFrontendBootStateForTest();
});

it("does not carry a settings page's scroll offset to another section or back", async () => {
  const { queryClient, wrapper } = createQueryClientTestHarness();
  queryClient.setQueryData(pluginShellSummaryQueryKey(), []);
  queryClient.setQueryData(systemMobileAppReleasesQueryKey(), {
    android: null,
  });
  const router = createMemoryRouter(
    [{ path: SETTINGS_SECTION_ROUTE_PATH, element: <SettingsView /> }],
    { initialEntries: ["/settings/mobile"] },
  );
  const { container } = render(<RouterProvider router={router} />, { wrapper });
  const viewport = () =>
    container.querySelector<HTMLElement>("[data-page-scroll-viewport]")!;

  await act(() => router.navigate("/settings/people"));
  viewport().scrollTop = 400;
  await act(() => router.navigate(-1));
  expect(screen.getByText("Join iOS TestFlight")).toBeTruthy();
  expect(viewport().scrollTop).toBe(0);

  viewport().scrollTop = 100;
  await act(() => router.navigate("/settings/mobile"));
  expect(viewport().scrollTop).toBe(100);

  await act(() => router.navigate("/settings/people"));
  expect(screen.queryByText("Join iOS TestFlight")).toBeNull();
  expect(viewport().scrollTop).toBe(0);
});
