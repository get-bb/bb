// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
  pluginShellSummaryQueryKey,
  systemConfigQueryKey,
} from "@/hooks/queries/query-keys";
import {
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "@/lib/plugin-frontend-boot-state";
import { PluginActionContextProvider } from "@/lib/plugin-action-context-provider";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import {
  SETTINGS_ROUTE_PATH,
  SETTINGS_SECTION_ROUTE_PATH,
} from "@/lib/route-paths";
import { sdk } from "@/lib/sdk";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { registerSettingsPlugin } from "@/test/fixtures/settings-plugin";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { loadSettingsViews } from "@/settings-sections/parts";
import { SettingsView } from "./SettingsView";

function config() {
  const base = makeSystemConfig();
  return {
    ...base,
    experiments: { ...base.experiments, sharing: true },
    serverAccess: {
      effectiveUrl: null,
      urlSource: null,
      localNetwork: {
        bindHost: "127.0.0.1" as const,
        addresses: [],
        listenerError: null,
      },
      providers: [
        {
          id: "relay",
          displayName: "Relay",
          description: "Relay",
          pluginId: "connection",
          routeKind: "relay" as const,
          availability: { status: "available" as const },
          urls: [],
        },
      ],
    },
  };
}

beforeAll(loadSettingsViews);
beforeEach(async () => {
  vi.spyOn(sdk.system, "config").mockImplementation(async () => config());
  vi.spyOn(sdk.system, "mobileAppReleases").mockResolvedValue({
    android: null,
  });
  markPluginFrontendsSettled();
  await registerSettingsPlugin();
  setPluginSlotRegistrations(
    "connection",
    makePluginRegistrationSet({
      settingsSections: [
        {
          id: "pair",
          experimental_page: "mobile",
          component: () => <p>Pair this phone</p>,
        },
        {
          id: "invite",
          title: "Invites",
          experimental_page: "people",
          component: () => <p>Invite someone</p>,
        },
        { id: "manage", component: () => <p>Manage connection</p> },
      ],
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetPluginSlotStoreForTest();
  resetPluginFrontendBootStateForTest();
});

function open(path: string) {
  const { queryClient, wrapper } = createQueryClientTestHarness();
  queryClient.setQueryData(pluginShellSummaryQueryKey(), []);
  queryClient.setQueryData(systemConfigQueryKey(), config());
  const router = createMemoryRouter(
    [
      { path: SETTINGS_ROUTE_PATH, element: <p>All settings</p> },
      {
        path: SETTINGS_SECTION_ROUTE_PATH,
        element: (
          <PluginActionContextProvider>
            <SettingsView />
          </PluginActionContextProvider>
        ),
      },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />, { wrapper });
}

it("shows what a plugin adds to People, with its title", async () => {
  open("/settings/people");
  expect(await screen.findByText("Invite someone")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Invites" })).toBeTruthy();
  expect(screen.queryByText("Pair this phone")).toBeNull();
  expect(screen.queryByText("Manage connection")).toBeNull();
});

it("shows what the plugin of a route adds to Mobile, under Connect your phone", async () => {
  open("/settings/mobile");
  const phone = await screen.findByRole("region", {
    name: "Connect your phone",
  });
  expect(await within(phone).findByText("Pair this phone")).toBeTruthy();
  expect(screen.queryByText("Invite someone")).toBeNull();
  expect(screen.queryByText("Manage connection")).toBeNull();
});

it("keeps a gap between the blocks of a page", async () => {
  open("/settings/mobile");
  const phone = await screen.findByRole("region", {
    name: "Connect your phone",
  });
  expect(phone.parentElement?.className).toBe("space-y-8");
  expect(phone.previousElementSibling).not.toBeNull();
});
