// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { Host } from "@bb/domain";
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BbHttpError } from "@bb/sdk/browser";
import type { ProjectResponse } from "@bb/server-contract";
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

const DEFAULT_GIT_REMOTE_URL = "git@github.com:get-bb/bb.git";

function stubSidebarBootstrapFetch(
  sources: SourceFixture[],
  options: {
    status?: number;
    projectId?: string;
    gitRemoteUrl?: () => string | null;
  } = {},
): void {
  const projectId = options.projectId ?? "proj_bb";
  const gitRemoteUrl = options.gitRemoteUrl ?? (() => DEFAULT_GIT_REMOTE_URL);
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
                gitRemoteUrl: gitRemoteUrl(),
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
  const { wrapper } = createQueryClientTestHarness();
  return render(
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

  describe("Git remote", () => {
    function projectResponse(gitRemoteUrl: string | null): ProjectResponse {
      return {
        id: "proj_bb",
        kind: "standard",
        name: "bb",
        gitRemoteUrl,
        createdAt: NOW - 86_400_000,
        updatedAt: NOW,
        sources: [],
      };
    }

    function gitRemoteInput(): HTMLInputElement {
      const input = screen.getByRole("textbox", { name: "Git remote URL" });
      if (!(input instanceof HTMLInputElement)) {
        throw new Error("Expected the Git remote input");
      }
      return input;
    }

    it("replaces the remote through the project update route", async () => {
      let storedRemote: string | null = DEFAULT_GIT_REMOTE_URL;
      stubSidebarBootstrapFetch(
        [{ hostId: "host_primary", path: "/Users/me/bb" }],
        { gitRemoteUrl: () => storedRemote },
      );
      vi.mocked(sdk.projects.update).mockImplementation(async (args) => {
        storedRemote = args.gitRemoteUrl ?? null;
        return projectResponse(storedRemote);
      });

      renderView();
      fireEvent.click(
        await screen.findByRole("button", { name: "Edit Git remote" }),
      );
      expect(gitRemoteInput().value).toBe(DEFAULT_GIT_REMOTE_URL);
      fireEvent.change(gitRemoteInput(), {
        target: { value: "  git@github.com:example-org/bb.git  " },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));

      await waitFor(() =>
        expect(sdk.projects.update).toHaveBeenCalledWith({
          projectId: "proj_bb",
          gitRemoteUrl: "git@github.com:example-org/bb.git",
        }),
      );
      await waitFor(() =>
        expect(
          screen.queryByRole("textbox", { name: "Git remote URL" }),
        ).toBeNull(),
      );
      expect(
        await screen.findByText("git@github.com:example-org/bb.git"),
      ).toBeDefined();
    });

    it("removes the remote", async () => {
      let storedRemote: string | null = DEFAULT_GIT_REMOTE_URL;
      stubSidebarBootstrapFetch(
        [{ hostId: "host_primary", path: "/Users/me/bb" }],
        { gitRemoteUrl: () => storedRemote },
      );
      vi.mocked(sdk.projects.update).mockImplementation(async () => {
        storedRemote = null;
        return projectResponse(null);
      });

      renderView();
      fireEvent.click(
        await screen.findByRole("button", { name: "Edit Git remote" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Remove remote" }));

      await waitFor(() =>
        expect(sdk.projects.update).toHaveBeenCalledWith({
          projectId: "proj_bb",
          gitRemoteUrl: null,
        }),
      );
      expect(await screen.findByText("None")).toBeDefined();
      expect(screen.getByText(/^No git remote/u)).toBeDefined();
    });

    it("sets a remote on a project without one and offers no removal", async () => {
      stubSidebarBootstrapFetch(
        [{ hostId: "host_primary", path: "/Users/me/bb" }],
        { gitRemoteUrl: () => null },
      );
      vi.mocked(sdk.projects.update).mockResolvedValue(
        projectResponse("https://github.com/get-bb/bb.git"),
      );

      renderView();
      fireEvent.click(
        await screen.findByRole("button", { name: "Edit Git remote" }),
      );
      expect(gitRemoteInput().value).toBe("");
      expect(
        screen.queryByRole("button", { name: "Remove remote" }),
      ).toBeNull();
      fireEvent.change(gitRemoteInput(), {
        target: { value: "https://github.com/get-bb/bb.git" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));

      await waitFor(() =>
        expect(sdk.projects.update).toHaveBeenCalledWith({
          projectId: "proj_bb",
          gitRemoteUrl: "https://github.com/get-bb/bb.git",
        }),
      );
    });

    it.each([
      ["--upload-pack=evil", 'Git remote URL cannot start with "-".'],
      ["   ", "Git remote URL cannot be empty."],
      [
        "github.com/get-bb/bb",
        "Git remote URL must use a lowercase https://, http://, ssh://, git://, git+ssh://, ssh+git://, or file:// URL, or SCP-style like git@github.com:org/repo.git.",
      ],
    ])("rejects %j before calling the server", async (value, message) => {
      stubSidebarBootstrapFetch([
        { hostId: "host_primary", path: "/Users/me/bb" },
      ]);

      renderView();
      fireEvent.click(
        await screen.findByRole("button", { name: "Edit Git remote" }),
      );
      fireEvent.change(gitRemoteInput(), { target: { value } });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));

      expect(await screen.findByText(message)).toBeDefined();
      expect(gitRemoteInput().getAttribute("aria-invalid")).toBe("true");
      expect(sdk.projects.update).not.toHaveBeenCalled();
    });

    it("keeps the dialog open with the server's error and clears it on edit", async () => {
      stubSidebarBootstrapFetch([
        { hostId: "host_primary", path: "/Users/me/bb" },
      ]);
      vi.mocked(sdk.projects.update).mockRejectedValue(
        new BbHttpError({
          body: { code: "project_not_found", message: "Project not found" },
          code: "project_not_found",
          status: 404,
          message: "Project not found",
        }),
      );

      renderView();
      fireEvent.click(
        await screen.findByRole("button", { name: "Edit Git remote" }),
      );
      fireEvent.change(gitRemoteInput(), {
        target: { value: "git@github.com:example-org/bb.git" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));

      expect(await screen.findByText("Project not found")).toBeDefined();
      expect(gitRemoteInput().value).toBe("git@github.com:example-org/bb.git");
      fireEvent.change(gitRemoteInput(), {
        target: { value: "git@github.com:example-org/bb2.git" },
      });
      await waitFor(() =>
        expect(screen.queryByText("Project not found")).toBeNull(),
      );
    });

    it("closes without a request when the remote is unchanged", async () => {
      stubSidebarBootstrapFetch([
        { hostId: "host_primary", path: "/Users/me/bb" },
      ]);

      renderView();
      fireEvent.click(
        await screen.findByRole("button", { name: "Edit Git remote" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Save" }));

      await waitFor(() =>
        expect(
          screen.queryByRole("textbox", { name: "Git remote URL" }),
        ).toBeNull(),
      );
      expect(sdk.projects.update).not.toHaveBeenCalled();
    });

    it("closes the dialog when navigating to a different project", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response(
              JSON.stringify({
                sections: [],
                projects: [
                  {
                    id: "proj_a",
                    kind: "standard",
                    name: "Alpha",
                    gitRemoteUrl: "git@github.com:org/alpha.git",
                    createdAt: NOW - 86_400_000,
                    updatedAt: NOW,
                    sources: [],
                    defaultExecutionOptions: null,
                    threads: [],
                  },
                  {
                    id: "proj_b",
                    kind: "standard",
                    name: "Beta",
                    gitRemoteUrl: "git@github.com:org/beta.git",
                    createdAt: NOW - 86_400_000,
                    updatedAt: NOW,
                    sources: [],
                    defaultExecutionOptions: null,
                    threads: [],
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
              { status: 200, headers: { "content-type": "application/json" } },
            ),
        ),
      );
      function SwitchButton() {
        const navigate = useNavigate();
        return (
          <button
            type="button"
            onClick={() => navigate("/settings/projects/proj_b")}
          >
            Switch to Beta
          </button>
        );
      }
      const { wrapper } = createQueryClientTestHarness();
      render(
        <MemoryRouter initialEntries={["/settings/projects/proj_a"]}>
          <SwitchButton />
          <Routes>
            <Route
              path={SETTINGS_PROJECT_ROUTE_PATH}
              element={<ProjectDetailSettingsView />}
            />
          </Routes>
        </MemoryRouter>,
        { wrapper },
      );

      fireEvent.click(
        await screen.findByRole("button", { name: "Edit Git remote" }),
      );
      expect(gitRemoteInput().value).toBe("git@github.com:org/alpha.git");

      fireEvent.click(
        screen.getByRole("button", { name: "Switch to Beta", hidden: true }),
      );

      await waitFor(() =>
        expect(
          screen.queryByRole("textbox", { name: "Git remote URL" }),
        ).toBeNull(),
      );
      expect(
        await screen.findByText("git@github.com:org/beta.git"),
      ).toBeDefined();
      expect(sdk.projects.update).not.toHaveBeenCalled();
    });
  });
});
