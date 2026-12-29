// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import type { ComponentType } from "react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
  buildSettingsSearchItems,
  searchSettings,
} from "@/settings-frame/settings-search";
import { pluginShellSummaryQueryKey } from "@/hooks/queries/query-keys";
import {
  getPluginSlotSnapshot,
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import {
  SETTINGS_ROUTE_PATH,
  SETTINGS_SECTION_ROUTE_PATH,
} from "@/lib/route-paths";
import { readSettingsSections } from "@/lib/settings-sections";
import {
  PageHeaderActionsProvider,
  PageHeaderActionsTarget,
} from "@/components/layout/page-header-actions";
import {
  SETTINGS_SLOTS,
  type SettingsSectionData,
  type SettingsPageProps,
} from "@/lib/settings-slots";
import { loadSettingsViews } from "@/settings-sections/parts";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import {
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "@/lib/plugin-frontend-boot-state";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { SettingsView } from "./SettingsView";

vi.mock("@/lib/sdk", () => ({
  sdk: { system: { config: async () => makeSystemConfig() } },
}));

const backups: SettingsSectionData = {
  label: "Backups",
  icon: "Archive",
  search: {
    keywords: ["snapshots"],
    settings: [{ title: "Keep backups for", keywords: ["retention"] }],
  },
};

function Backups({ Actions }: SettingsPageProps) {
  return (
    <>
      <p>Two backups</p>
      <Actions>
        <button>Back up</button>
      </Actions>
    </>
  );
}

function addBackupsSection() {
  setPluginSlotRegistrations(
    "backups",
    makePluginRegistrationSet({
      appSlots: [
        {
          kind: "contribution",
          target: SETTINGS_SLOTS.section,
          id: "backups",
          order: 135,
          data: backups,
          component: Backups as ComponentType<object>,
        },
      ],
    }),
  );
}

beforeAll(loadSettingsViews);
beforeEach(markPluginFrontendsSettled);

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  resetPluginFrontendBootStateForTest();
});

it("lists, finds and shows a section that a plugin adds, until the plugin stops", async () => {
  const { queryClient, wrapper } = createQueryClientTestHarness();
  queryClient.setQueryData(pluginShellSummaryQueryKey(), []);
  addBackupsSection();

  const sections = readSettingsSections(getPluginSlotSnapshot().appSlots);
  const labels = sections.map(({ label }) => label);
  expect(labels.slice(labels.indexOf("Updates")).slice(0, 3)).toEqual([
    "Updates",
    "Backups",
    "Installed plugins",
  ]);
  const items = buildSettingsSearchItems({
    hiddenSettings: {},
    pluginEntries: [],
    pluginSettings: [],
    sections,
  });
  expect(searchSettings("retention", items)).toContainEqual(
    expect.objectContaining({
      anchor: "Keep backups for",
      to: "/settings/backups",
    }),
  );

  const router = createMemoryRouter(
    [
      { path: SETTINGS_ROUTE_PATH, element: <p>All settings</p> },
      { path: SETTINGS_SECTION_ROUTE_PATH, element: <SettingsView /> },
    ],
    { initialEntries: ["/settings/backups"] },
  );
  render(
    <PageHeaderActionsProvider>
      <PageHeaderActionsTarget />
      <RouterProvider router={router} />
    </PageHeaderActionsProvider>,
    { wrapper },
  );
  expect(await screen.findByText("Two backups")).toBeTruthy();
  const header = within(screen.getByTestId("page-header-actions"));
  expect(header.getByRole("button", { name: "Back up" })).toBeTruthy();

  act(resetPluginSlotStoreForTest);
  expect(await screen.findByText("All settings")).toBeTruthy();
});

it("opens the first section that is there when the General page is not", async () => {
  const { queryClient, wrapper } = createQueryClientTestHarness();
  queryClient.setQueryData(pluginShellSummaryQueryKey(), []);
  setPluginSlotRegistrations(
    "backups",
    makePluginRegistrationSet({
      appSlots: [
        {
          kind: "contribution",
          target: SETTINGS_SLOTS.section,
          id: "backups",
          order: -1,
          data: backups,
          component: Backups as ComponentType<object>,
        },
      ],
    }),
  );
  const router = createMemoryRouter(
    [
      { path: SETTINGS_ROUTE_PATH, element: <SettingsView /> },
      { path: SETTINGS_SECTION_ROUTE_PATH, element: <SettingsView /> },
    ],
    { initialEntries: [SETTINGS_ROUTE_PATH] },
  );
  act(resetPluginFrontendBootStateForTest);
  render(<RouterProvider router={router} />, { wrapper });
  expect(screen.queryByText("Two backups")).toBeNull();
  expect(router.state.location.pathname).toBe("/settings");
  act(markPluginFrontendsSettled);
  expect(await screen.findByText("Two backups")).toBeTruthy();
  expect(router.state.location.pathname).toBe("/settings/backups");
});
