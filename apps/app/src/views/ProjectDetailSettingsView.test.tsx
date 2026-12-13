// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { defaultExperiments, type Host } from "@bb/domain";
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sdk } from "@/lib/sdk";
import { compactSidebarPagesQueryKey } from "@/hooks/queries/query-keys";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { makeProjectResponse } from "@/test/fixtures/projects";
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
                folderContextSources: [],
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
              folderContextSources: [],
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
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("ProjectDetailSettingsView", () => {
  it("keeps independent folder choices while the compact sidebar refreshes", async () => {
    stubSidebarBootstrapFetch([]);
    vi.mocked(sdk.system.config).mockResolvedValue(
      makeSystemConfig({
        experiments: { ...defaultExperiments, sidebarPagination: true },
      }),
    );
    vi.mocked(sdk.projects.update).mockImplementation(
      async ({ projectId, folderContextSources = [] }) =>
        makeProjectResponse({ id: projectId, folderContextSources }),
    );
    const queryClient = renderView();
    const pagesKey = compactSidebarPagesQueryKey();
    const pages = {
      pages: [{ threads: [], nextCursor: null, startCursor: "next" }],
      pageParams: [null],
    };
    queryClient.setQueryData(pagesKey, pages);
    const instructions = await screen.findByRole("switch", {
      name: "AGENTS.md",
      checked: false,
    });
    const skills = screen.getByRole("switch", {
      name: ".agents/skills",
      checked: false,
    });
    vi.mocked(fetch).mockImplementation(() => new Promise<Response>(() => {}));

    fireEvent.click(instructions);
    await screen.findByRole("switch", { name: "AGENTS.md", checked: true });
    fireEvent.click(skills);
    await screen.findByRole("switch", {
      name: ".agents/skills",
      checked: true,
    });
    expect(instructions.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(instructions);
    await screen.findByRole("switch", { name: "AGENTS.md", checked: false });
    expect(sdk.projects.update).toHaveBeenLastCalledWith({
      projectId: "proj_bb",
      folderContextSources: [".agents/skills"],
    });
    expect(queryClient.getQueryData(pagesKey)).toEqual(pages);
    expect(queryClient.getQueryState(pagesKey)?.isInvalidated).toBe(true);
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
