// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
  PageHeaderActionsProvider,
  PageHeaderActionsTarget,
} from "@/components/layout/page-header-actions";
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import {
  pluginShellSummaryQueryKey,
  sidebarNavigationQueryKey,
  systemConfigQueryKey,
} from "@/hooks/queries/query-keys";
import {
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "@/lib/plugin-frontend-boot-state";
import { PluginActionContextProvider } from "@/lib/plugin-action-context-provider";
import { resetPluginSlotStoreForTest } from "@/lib/plugin-slots";
import {
  SETTINGS_PROJECT_ROUTE_PATH,
  SETTINGS_SECTION_ROUTE_PATH,
} from "@/lib/route-paths";
import { sdk } from "@/lib/sdk";
import { loadSettingsViews } from "@/settings-sections/parts";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import { registerSettingsPlugin } from "@/test/fixtures/settings-plugin";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { SettingsDetailView } from "./SettingsDetailView";
import { SettingsView } from "./SettingsView";

vi.mock("@/lib/ws", async (importOriginal) => {
  const { wsManager } = await importOriginal<typeof import("@/lib/ws")>();
  return {
    wsManager: Object.assign(Object.create(wsManager), {
      subscribe: vi.fn(),
      unsubscribe: vi.fn(),
    }),
  };
});
vi.mock("@/hooks/useHostDaemon", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useHostDaemon")>()),
  useHostDaemon: () => ({
    localDaemonHostId: "host_primary",
    localHostId: "host_primary",
    hasDaemon: true,
    supportsNativeFolderPicker: true,
    platform: "darwin",
    isLocalDaemonHost: (hostId: string | null) => hostId === "host_primary",
  }),
}));

const project = {
  id: "proj_bb",
  name: "bb",
  gitRemoteUrl: "git@github.com:get-bb/bb.git",
  sources: [
    {
      id: "src_0",
      projectId: "proj_bb",
      type: "local_path" as const,
      hostId: "host_primary",
      path: "/Users/me/bb",
      isDefault: true,
      createdAt: 1,
      updatedAt: 1,
    },
  ],
};
const hosts = [
  makeHost({ id: "host_primary", name: "MacBook Pro" }),
  makeHost({ id: "host_remote", name: "dev-vm" }),
];

beforeAll(loadSettingsViews, 60_000);
beforeEach(async () => {
  markPluginFrontendsSettled();
  const { threads: _threads, ...response } =
    makeProjectWithThreadsResponse(project);
  vi.spyOn(sdk.system, "config").mockResolvedValue(
    makeSystemConfig({ primaryHostId: "host_primary" }),
  );
  vi.spyOn(sdk.hosts, "list").mockResolvedValue(hosts);
  vi.spyOn(sdk.hosts, "pathsExist").mockResolvedValue({ existence: {} });
  vi.spyOn(sdk.hosts, "pickFolder").mockResolvedValue({ path: null });
  vi.spyOn(sdk.hosts, "cloneDefaultPath").mockResolvedValue({ path: "/bb" });
  vi.spyOn(sdk.projects, "list").mockResolvedValue([response]);
  vi.spyOn(sdk.projects, "defaultExecutionOptions").mockResolvedValue(null);
  vi.spyOn(sdk.projects, "machineEnvironment").mockResolvedValue({
    builtInGit: { status: "disabled", statusMessage: "Disabled" },
    variables: [],
    inheritedVariables: [],
  });
  vi.spyOn(sdk.projects.sources.experimental_folders, "list").mockResolvedValue(
    [],
  );
  await registerSettingsPlugin();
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
  queryClient.setQueryData(
    systemConfigQueryKey(),
    makeSystemConfig({ primaryHostId: "host_primary" }),
  );
  queryClient.setQueryData(
    sidebarNavigationQueryKey(),
    makeSidebarBootstrapResponse({
      projects: [makeProjectWithThreadsResponse(project)],
    }),
  );
  const router = createMemoryRouter(
    [
      { path: SETTINGS_SECTION_ROUTE_PATH, element: <SettingsView /> },
      {
        path: SETTINGS_PROJECT_ROUTE_PATH,
        element: <SettingsDetailView section="projects" param="projectId" />,
      },
    ].map(({ path, element }) => ({
      path,
      element: (
        <PluginActionContextProvider>
          <RouteNavigationProvider>
            <PageHeaderActionsProvider>
              <PageHeaderActionsTarget />
              {element}
            </PageHeaderActionsProvider>
          </RouteNavigationProvider>
        </PluginActionContextProvider>
      ),
    })),
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />, { wrapper });
  return router;
}

it("opens a project from the list, with bb's own actions in the header", async () => {
  const router = open("/settings/projects");
  const link = await screen.findByRole("link", { name: "Open bb settings" });
  expect(link.getAttribute("href")).toBe("/settings/projects/proj_bb");
  const header = screen.getByTestId("page-header-actions");
  expect(
    within(header).getByRole("button", { name: "Add a project" }),
  ).toBeTruthy();
  fireEvent.click(link);
  expect(await screen.findByText("Danger zone")).toBeTruthy();
  expect(router.state.location.pathname).toBe("/settings/projects/proj_bb");
  expect(
    within(screen.getByTestId("page-header-actions")).getByRole("button", {
      name: "bb actions",
    }),
  ).toBeTruthy();
});

it("adds a project with bb's folder dialog", async () => {
  open("/settings/projects");
  const add = await screen.findByRole("button", { name: "Add a project" });
  await waitFor(() => expect(add.hasAttribute("disabled")).toBe(false));
  fireEvent.click(add);
  expect(
    await screen.findByRole("dialog", { name: "Add project" }),
  ).toBeTruthy();
});

it("sets the project up on another machine with bb's dialog", async () => {
  open("/settings/projects/proj_bb");
  const setUp = await screen.findByRole("button", { name: "Set up on dev-vm" });
  await waitFor(() => expect(setUp.hasAttribute("disabled")).toBe(false));
  fireEvent.click(setUp);
  expect((await screen.findByRole("dialog")).textContent).toContain("dev-vm");
});

it("adds an extra folder with this computer's folder picker", async () => {
  vi.mocked(sdk.hosts.pickFolder).mockResolvedValue({ path: "/Users/me/docs" });
  const addFolder = vi
    .spyOn(sdk.projects.sources.experimental_folders, "add")
    .mockReturnValue(new Promise(() => {}));
  open("/settings/projects/proj_bb");
  const add = await screen.findByRole("button", { name: "Add folder" });
  await waitFor(() => expect(add.hasAttribute("disabled")).toBe(false));
  fireEvent.click(add);
  await waitFor(() =>
    expect(addFolder).toHaveBeenCalledWith({
      projectId: "proj_bb",
      sourceId: "src_0",
      path: "/Users/me/docs",
    }),
  );
  await waitFor(() => expect(add.hasAttribute("disabled")).toBe(true));
});

it("goes back to the list after a delete, without the project in the history", async () => {
  vi.spyOn(sdk.projects, "delete").mockResolvedValue({
    ok: true,
    progress: "complete",
  });
  vi.mocked(sdk.projects.list).mockResolvedValueOnce(await sdk.projects.list());
  const router = open("/settings/projects/proj_bb");
  fireEvent.click(
    await screen.findByRole("button", { name: "Delete project" }),
  );
  vi.mocked(sdk.projects.list).mockResolvedValue([]);
  fireEvent.click(
    await screen.findByRole("button", { name: "Remove project" }),
  );
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/settings/projects"),
  );
  expect(router.state.historyAction).toBe("REPLACE");
  expect(await screen.findByText(/^No projects yet/)).toBeTruthy();
});
