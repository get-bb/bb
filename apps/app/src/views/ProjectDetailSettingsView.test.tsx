// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { Host } from "@bb/domain";
import { createDeferredPromise } from "@bb/test-helpers";
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { projectDefaultExecutionOptionsQueryKey } from "@/hooks/queries/query-keys";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { SETTINGS_PROJECT_ROUTE_PATH } from "@/lib/route-paths";
import { ProjectDetailSettingsView } from "./ProjectDetailSettingsView";

vi.mock("@/lib/sdk", () => ({
  sdk: {
    hosts: {
      cloneDefaultPath: vi.fn(),
      directory: vi.fn(),
      list: vi.fn(),
      pathsExist: vi.fn(),
      pickFolder: vi.fn(),
    },
    projects: {
      defaultExecutionOptions: vi.fn(),
      machineEnvironment: vi.fn(),
      delete: vi.fn(),
      sources: { add: vi.fn(), delete: vi.fn(), update: vi.fn() },
      update: vi.fn(),
    },
    system: { config: vi.fn() },
  },
}));

vi.mock("@/lib/ws", () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));

vi.mock("@/hooks/useHostDaemon", () => ({
  useHostDaemon: () => ({
    localDaemonHostId: "host_primary",
    localHostId: "host_primary",
    hasDaemon: true,
    supportsNativeFolderPicker: false,
    platform: "darwin",
    isLocalDaemonHost: (hostId: string | null) => hostId === "host_primary",
  }),
}));

const NOW = Date.now();

function host(overrides: Partial<Host> & Pick<Host, "id" | "name">): Host {
  return makeHost({ lastSeenAt: NOW, ...overrides });
}

const primaryHost = host({ id: "host_primary", name: "MacBook Pro" });
const remoteHost = host({ id: "host_remote", name: "dev-vm" });
const offlineHost = host({
  id: "host_offline",
  name: "old-laptop",
  status: "disconnected",
});

interface SourceFixture {
  hostId: string;
  path: string;
}

function stubSidebarBootstrapFetch(
  sources: SourceFixture[],
  options: { status?: number; projectId?: string } = {},
): void {
  const projectId = options.projectId ?? "proj_bb";
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            sections: [],
            projects: [
              {
                id: projectId,
                kind: "standard",
                name: "bb",
                gitRemoteUrl: "git@github.com:get-bb/bb.git",
                createdAt: NOW - 86_400_000,
                updatedAt: NOW,
                sources: sources.map((source, index) => ({
                  id: `src_${index}`,
                  projectId,
                  type: "local_path",
                  hostId: source.hostId,
                  path: source.path,
                  isDefault: index === 0,
                  createdAt: NOW,
                  updatedAt: NOW,
                })),
                defaultExecutionOptions: null,
                threads: [{ id: "thr_1", projectId }],
              },
            ],
            personalProject: {
              id: "proj_personal",
              kind: "personal",
              name: "Personal",
              gitRemoteUrl: null,
              createdAt: NOW,
              updatedAt: NOW,
              sources: [],
              defaultExecutionOptions: null,
              threads: [],
            },
          }),
          {
            status: options.status ?? 200,
            headers: { "content-type": "application/json" },
          },
        ),
    ),
  );
}

function renderView(projectId = "proj_bb") {
  const { wrapper, queryClient } = createQueryClientTestHarness();
  render(
    <MemoryRouter initialEntries={[`/settings/projects/${projectId}`]}>
      <Routes>
        <Route
          path={SETTINGS_PROJECT_ROUTE_PATH}
          element={<ProjectDetailSettingsView />}
        />
        <Route path="/settings/projects" element={<p>Projects list</p>} />
      </Routes>
    </MemoryRouter>,
    { wrapper },
  );
  return queryClient;
}

beforeEach(() => {
  vi.mocked(sdk.system.config).mockResolvedValue(
    makeSystemConfig({
      primaryHostId: "host_primary",
      primaryHostPlatform: "darwin",
    }),
  );
  vi.mocked(sdk.hosts.list).mockResolvedValue([
    primaryHost,
    remoteHost,
    offlineHost,
  ]);
  vi.mocked(sdk.hosts.pathsExist).mockResolvedValue({ existence: {} });
  vi.mocked(sdk.hosts.cloneDefaultPath).mockResolvedValue({
    path: "/home/me/bb",
  });
  vi.mocked(sdk.projects.defaultExecutionOptions).mockResolvedValue(null);
  vi.mocked(sdk.projects.machineEnvironment).mockResolvedValue({
    builtInGit: { status: "disabled", statusMessage: "Disabled" },
    inheritedVariables: [],
    variables: [],
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("ProjectDetailSettingsView", () => {
  it("preserves an unsaved variable while failed thread defaults retry", async () => {
    stubSidebarBootstrapFetch([]);
    const retry = createDeferredPromise<null>();
    vi.mocked(sdk.projects.defaultExecutionOptions)
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockReturnValueOnce(retry.promise);
    const client = renderView();
    fireEvent.click(
      await screen.findByRole("button", { name: "Add variable" }),
    );
    const variable = screen.getByLabelText("Variable name 1");
    fireEvent.change(variable, { target: { value: "MY_UNSAVED_NAME" } });
    void client.refetchQueries({
      queryKey: projectDefaultExecutionOptionsQueryKey({
        projectId: "proj_bb",
      }),
    });
    await screen.findByText("Refreshing thread defaults…");
    expect(screen.getByDisplayValue("MY_UNSAVED_NAME")).toBe(variable);
    expect(screen.getByText("Delete project")).toBeDefined();
    retry.resolve(null);
    await screen.findByText(/No threads have run/);
    expect(screen.getByDisplayValue("MY_UNSAVED_NAME")).toBe(variable);
  });

  it("bounds both first loads together and ignores late results after timeout", async () => {
    vi.useFakeTimers();
    stubSidebarBootstrapFetch([]);
    const defaults = createDeferredPromise<null>();
    const environment =
      createDeferredPromise<
        Awaited<ReturnType<typeof sdk.projects.machineEnvironment>>
      >();
    vi.mocked(sdk.projects.defaultExecutionOptions).mockReturnValue(
      defaults.promise,
    );
    vi.mocked(sdk.projects.machineEnvironment).mockReturnValue(
      environment.promise,
    );
    renderView();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(screen.getByText("Thread defaults")).toBeDefined();
    expect(screen.queryByText("Delete project")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(screen.getByText("Couldn't load thread defaults.")).toBeDefined();
    expect(screen.getByText(/Could not load machine variables/)).toBeDefined();
    const button = screen.getByText("Delete project");
    await act(async () => {
      defaults.resolve(null);
      environment.resolve({
        builtInGit: { status: "disabled", statusMessage: "Disabled" },
        inheritedVariables: [],
        variables: [{ name: "REGION", note: null, value: null, secret: true }],
      });
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(screen.queryByDisplayValue("REGION")).toBeNull();
    expect(screen.queryByText(/No threads have run/)).toBeNull();
    expect(screen.getByText("Delete project")).toBe(button);
  });

  it("reveals project information and deletion only after the preceding rows settle", async () => {
    stubSidebarBootstrapFetch([]);
    const defaults = createDeferredPromise<null>();
    const environment =
      createDeferredPromise<
        Awaited<ReturnType<typeof sdk.projects.machineEnvironment>>
      >();
    vi.mocked(sdk.projects.defaultExecutionOptions).mockReturnValue(
      defaults.promise,
    );
    vi.mocked(sdk.projects.machineEnvironment).mockReturnValue(
      environment.promise,
    );
    renderView();

    await screen.findByText("Thread defaults");
    expect(screen.queryByText("Project information")).toBeNull();
    expect(screen.queryByText("Danger zone")).toBeNull();

    defaults.resolve(null);
    await screen.findByText("Project information");
    expect(screen.queryByLabelText("Automatic variable name")).toBeNull();
    expect(screen.queryByText("Delete project")).toBeNull();

    environment.resolve({
      builtInGit: { status: "disabled", statusMessage: "Disabled" },
      inheritedVariables: [],
      variables: [{ name: "REGION", note: null, secret: true, value: null }],
    });
    await screen.findByDisplayValue("REGION");
    expect(
      screen.getByRole("button", { name: "Delete project" }),
    ).toBeDefined();
  });

  it("keeps the global settings link and deletion available after environment failure", async () => {
    stubSidebarBootstrapFetch([]);
    vi.mocked(sdk.projects.machineEnvironment).mockRejectedValue(
      new Error("unavailable"),
    );
    renderView();
    await screen.findByText(/Could not load machine variables/);
    expect(
      screen
        .getByRole("link", { name: "global settings" })
        .getAttribute("href"),
    ).toBe("/settings/environment-variables");
    expect(
      screen.getByRole("button", { name: "Delete project" }),
    ).toBeDefined();
  });

  it("distinguishes a failed defaults load from an empty one", async () => {
    stubSidebarBootstrapFetch([
      { hostId: "host_primary", path: "/Users/me/bb" },
    ]);
    vi.mocked(sdk.projects.defaultExecutionOptions).mockRejectedValue(
      new Error("boom"),
    );

    renderView();

    expect(
      await screen.findByText("Couldn't load thread defaults."),
    ).toBeDefined();
    expect(screen.queryByText(/^No threads have run here yet/u)).toBeNull();
  });

  it("deletes the project and returns to the list", async () => {
    stubSidebarBootstrapFetch([
      { hostId: "host_primary", path: "/Users/me/bb" },
    ]);
    vi.mocked(sdk.projects.delete).mockResolvedValue({
      ok: true,
      progress: "complete",
    });

    renderView();
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete project" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Remove project" }),
    );

    await waitFor(() =>
      expect(sdk.projects.delete).toHaveBeenCalledWith({
        projectId: "proj_bb",
      }),
    );
    expect(await screen.findByText("Projects list")).toBeDefined();
  });

  it("surfaces a failed load instead of staying on the loader", async () => {
    stubSidebarBootstrapFetch([], { status: 500 });

    renderView();

    expect(await screen.findByRole("alert")).toBeDefined();
    expect(screen.queryByText("Loading…")).toBeNull();
  });
});
