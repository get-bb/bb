// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type {
  Host,
  ProjectDefaultEnvironment,
  ProjectDefaultModel,
  ProjectExecutionDefaults,
} from "@bb/domain";
import type { SystemEnvironmentProvider } from "@bb/server-contract";
import { makeHost, makeProviderInfo } from "@bb/test-helpers/domain-fixtures";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { SETTINGS_PROJECT_ROUTE_PATH } from "@/lib/route-paths";
import { ProjectDetailSettingsView } from "./ProjectDetailSettingsView";

vi.mock("@/lib/sdk", () => ({
  BbHttpError: class BbHttpError extends Error {},
  sdk: {
    hosts: {
      cloneDefaultPath: vi.fn(),
      directory: vi.fn(),
      list: vi.fn(),
      pathsExist: vi.fn(),
      pickFolder: vi.fn(),
    },
    environments: { listProviders: vi.fn() },
    projects: {
      defaultExecutionOptions: vi.fn(),
      delete: vi.fn(),
      sources: { add: vi.fn(), delete: vi.fn(), update: vi.fn() },
      update: vi.fn(),
    },
    system: { config: vi.fn(), executionOptions: vi.fn() },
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
  options: {
    defaultEnvironment?: ProjectDefaultEnvironment;
    defaultModel?: ProjectDefaultModel;
    status?: number;
    projectId?: string;
  } = {},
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
                defaultModel: options.defaultModel ?? null,
                defaultPermissionMode: null,
                defaultEnvironment: options.defaultEnvironment ?? null,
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
              defaultModel: null,
              defaultPermissionMode: null,
              defaultEnvironment: null,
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
  vi.mocked(sdk.environments.listProviders).mockResolvedValue([
    environmentProvider({ id: "sandbox", displayName: "Sandbox" }),
    environmentProvider({
      id: "configurable",
      displayName: "Configurable",
      inputs: { type: "object" },
    }),
    environmentProvider({
      id: "personal-workspace",
      displayName: "Personal workspace",
      requires: {
        projectCheckout: false,
        gitCheckout: false,
        gitRemote: false,
        projectless: true,
      },
    }),
  ]);
});

function environmentProvider(
  overrides: Partial<SystemEnvironmentProvider> &
    Pick<SystemEnvironmentProvider, "id" | "displayName">,
): SystemEnvironmentProvider {
  return {
    machineProviderId: null,
    description: null,
    icon: "Folder",
    logoUrl: null,
    pluginId: overrides.id,
    acceptsEmptyInputs: true,
    machineAvailability: {},
    availability: null,
    requires: {
      projectCheckout: false,
      gitCheckout: false,
      gitRemote: false,
      projectless: false,
    },
    inputs: null,
    ...overrides,
  };
}

async function pickDefaultEnvironment(label: string | RegExp): Promise<void> {
  const trigger = await screen.findByRole("button", {
    name: /Default environment/u,
  });
  await waitFor(() => expect(trigger.hasAttribute("disabled")).toBe(false));
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: label }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("ProjectDetailSettingsView", () => {
  it("keeps checkout counts in sync with the show-all machine toggle", async () => {
    const sandbox = host({
      id: "host_sandbox",
      name: "Sandbox",
      type: "ephemeral",
    });
    vi.mocked(sdk.hosts.list).mockResolvedValue([
      primaryHost,
      remoteHost,
      sandbox,
    ]);
    stubSidebarBootstrapFetch(
      [primaryHost, remoteHost, sandbox].map((machine) => ({
        hostId: machine.id,
        path: `/repos/${machine.id}`,
      })),
    );
    renderView();
    await screen.findByRole("heading", { name: "bb" });
    expect(screen.getByText(/2 of 2 machines/)).toBeDefined();
    expect(screen.queryByRole("link", { name: sandbox.name })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all machines" }));
    expect(screen.getByText(/3 of 3 machines/)).toBeDefined();
    expect(screen.getByRole("link", { name: sandbox.name })).toBeDefined();
    fireEvent.click(
      screen.getByRole("button", { name: "Show fewer machines" }),
    );
    expect(screen.getByText(/2 of 2 machines/)).toBeDefined();
    expect(screen.queryByRole("link", { name: sandbox.name })).toBeNull();
  });

  it("lists every paired machine with its checkout or a set-up action", async () => {
    stubSidebarBootstrapFetch([
      { hostId: "host_primary", path: "/Users/me/bb" },
    ]);

    renderView();

    expect(await screen.findByRole("heading", { name: "bb" })).toBeDefined();
    expect(screen.getByText("/Users/me/bb")).toBeDefined();
    expect(
      screen.getByText("github.com/get-bb/bb · 1 of 3 machines · 1 thread"),
    ).toBeDefined();
    expect(screen.getAllByText("Not set up on this machine")).toHaveLength(2);
    expect(
      screen
        .getByRole("button", { name: "Set up on dev-vm" })
        .hasAttribute("disabled"),
    ).toBe(false);
    expect(
      screen
        .getByRole("button", { name: "Set up on old-laptop" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.getByText("Offline")).toBeDefined();
    expect(
      screen.getByRole("link", { name: "dev-vm" }).getAttribute("href"),
    ).toBe("/settings/machines/host_remote");
  });

  it("opens the machine setup dialog for a remote machine", async () => {
    stubSidebarBootstrapFetch([
      { hostId: "host_primary", path: "/Users/me/bb" },
    ]);

    renderView();
    fireEvent.click(
      await screen.findByRole("button", { name: "Set up on dev-vm" }),
    );

    expect(await screen.findByText("Set up bb on dev-vm")).toBeDefined();
  });

  it("opens the path dialog when the local machine has no checkout", async () => {
    stubSidebarBootstrapFetch([{ hostId: "host_remote", path: "/home/me/bb" }]);

    renderView();
    fireEvent.click(
      await screen.findByRole("button", { name: "Set up on MacBook Pro" }),
    );

    expect(await screen.findByText("Add project source")).toBeDefined();
  });

  it("refuses to remove the last checkout but removes an extra one", async () => {
    stubSidebarBootstrapFetch([
      { hostId: "host_primary", path: "/Users/me/bb" },
      { hostId: "host_remote", path: "/home/me/bb" },
    ]);
    vi.mocked(sdk.projects.sources.delete).mockResolvedValue({
      ok: true,
      progress: "complete",
    });

    renderView();
    fireEvent.pointerDown(
      await screen.findByRole("button", { name: "dev-vm checkout actions" }),
      { button: 0 },
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Remove checkout" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Remove/ }));

    await waitFor(() =>
      expect(sdk.projects.sources.delete).toHaveBeenCalledWith({
        projectId: "proj_bb",
        sourceId: "src_1",
      }),
    );
  });

  it("changes the folder of a checkout on another machine", async () => {
    stubSidebarBootstrapFetch([
      { hostId: "host_primary", path: "/Users/me/bb" },
      { hostId: "host_remote", path: "/home/me/bb" },
    ]);
    vi.mocked(sdk.hosts.directory).mockResolvedValue({
      directory: "/home/me/bb",
      parent: "/home/me",
      entries: [],
      roots: ["/"],
    });

    renderView();
    fireEvent.pointerDown(
      await screen.findByRole("button", { name: "dev-vm checkout actions" }),
      { button: 0 },
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Change folder" }),
    );

    expect(
      await screen.findByText(
        "Browse to the project folder on dev-vm, or edit the path directly.",
      ),
    ).toBeDefined();
    await waitFor(() =>
      expect(sdk.hosts.directory).toHaveBeenCalledWith(
        expect.objectContaining({ hostId: "host_remote" }),
      ),
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Save path" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save path" }));

    await waitFor(() =>
      expect(sdk.projects.sources.update).toHaveBeenCalledWith({
        projectId: "proj_bb",
        sourceId: "src_1",
        type: "local_path",
        path: "/home/me/bb",
      }),
    );
  });

  it("disables changing the folder on an offline machine", async () => {
    stubSidebarBootstrapFetch([
      { hostId: "host_primary", path: "/Users/me/bb" },
      { hostId: "host_offline", path: "/home/old/bb" },
    ]);

    renderView();
    fireEvent.pointerDown(
      await screen.findByRole("button", {
        name: "old-laptop checkout actions",
      }),
      { button: 0 },
    );

    const changeFolder = await screen.findByRole("menuitem", {
      name: "Change folder",
    });
    expect(changeFolder.getAttribute("aria-disabled")).toBe("true");
  });

  it("disables removal when the project has a single checkout", async () => {
    stubSidebarBootstrapFetch([
      { hostId: "host_primary", path: "/Users/me/bb" },
    ]);

    renderView();
    fireEvent.pointerDown(
      await screen.findByRole("button", {
        name: "MacBook Pro checkout actions",
      }),
      { button: 0 },
    );

    const remove = await screen.findByRole("menuitem", {
      name: "Remove checkout",
    });
    expect(remove.getAttribute("aria-disabled")).toBe("true");
  });

  it("shows the last-used options as the fallback for unset defaults", async () => {
    stubSidebarBootstrapFetch([
      { hostId: "host_primary", path: "/Users/me/bb" },
    ]);
    const defaults: ProjectExecutionDefaults = {
      providerId: "codex",
      model: "gpt-6-astra",
      serviceTier: "default",
      reasoningLevel: "medium",
      permissionMode: "auto",
    };
    vi.mocked(sdk.projects.defaultExecutionOptions).mockResolvedValue(defaults);

    renderView();

    expect(
      await screen.findByText(
        /^Not set\. Uses the last one used here: (gpt-6-astra|GPT-6 Astra), Medium\.$/u,
      ),
    ).toBeDefined();
    expect(
      screen.getByText("Not set. Uses the last one used here: Approve for me."),
    ).toBeDefined();
  });

  it("warns when the project's default model is no longer offered", async () => {
    stubSidebarBootstrapFetch(
      [{ hostId: "host_primary", path: "/Users/me/bb" }],
      {
        defaultModel: {
          providerId: "codex",
          model: "gpt-retired",
          reasoningLevel: "medium",
        },
      },
    );
    vi.mocked(sdk.system.executionOptions).mockResolvedValue({
      providers: [makeProviderInfo({ id: "codex", displayName: "Codex" })],
      models: [
        {
          id: "gpt-6-astra",
          model: "gpt-6-astra",
          displayName: "GPT-6 Astra",
          description: "",
          reasoningDiscovery: "known",
          supportedReasoningEfforts: [
            { reasoningEffort: "medium", description: "" },
          ],
          defaultReasoningEffort: "medium",
          isDefault: true,
        },
      ],
      selectedOnlyModels: [],
      permissionCeiling: "full",
      modelLoadError: null,
    });

    renderView();

    expect(
      await screen.findByText(/^Codex no longer offers gpt-retired/u),
    ).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Choose another model" }),
    ).toBeDefined();
    expect(sdk.projects.update).not.toHaveBeenCalled();
  });

  it("saves one new default when a model is picked while the save is in flight", async () => {
    stubSidebarBootstrapFetch(
      [{ hostId: "host_primary", path: "/Users/me/bb" }],
      {
        defaultModel: {
          providerId: "codex",
          model: "gpt-6-astra",
          reasoningLevel: "medium",
        },
      },
    );
    const model = (id: string, isDefault: boolean) => ({
      id,
      model: id,
      displayName: id,
      description: "",
      reasoningDiscovery: "known" as const,
      supportedReasoningEfforts: [
        { reasoningEffort: "medium", description: "" },
      ],
      defaultReasoningEffort: "medium",
      isDefault,
    });
    vi.mocked(sdk.system.executionOptions).mockResolvedValue({
      providers: [makeProviderInfo({ id: "codex", displayName: "Codex" })],
      models: [model("gpt-6-astra", true), model("gpt-6-mini", false)],
      selectedOnlyModels: [],
      permissionCeiling: "full",
      modelLoadError: null,
    });
    vi.mocked(sdk.projects.update).mockReturnValue(new Promise(() => {}));

    renderView();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Provider, model and reasoning",
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /mini/iu }));

    await waitFor(() => {
      expect(sdk.projects.update).toHaveBeenCalledWith({
        projectId: "proj_bb",
        defaultModel: {
          providerId: "codex",
          model: "gpt-6-mini",
          reasoningLevel: "medium",
        },
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sdk.projects.update).toHaveBeenCalledTimes(1);
  });

  it("does not describe a failed last-used load as an empty history", async () => {
    stubSidebarBootstrapFetch([
      { hostId: "host_primary", path: "/Users/me/bb" },
    ]);
    vi.mocked(sdk.projects.defaultExecutionOptions).mockRejectedValue(
      new Error("boom"),
    );

    renderView();

    await waitFor(() => {
      expect(sdk.projects.defaultExecutionOptions).toHaveBeenCalled();
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await screen.findAllByText("Not set.")).toHaveLength(2);
    expect(
      screen.queryByText(/default model\.$|^Not set\. New threads use/u),
    ).toBeNull();
  });

  it.each([
    {
      label: "Sandbox",
      saved: { environmentProviderId: "sandbox", inputs: null },
    },
    {
      label: "Configurable",
      saved: { environmentProviderId: "configurable", inputs: {} },
    },
  ])(
    "saves $label as the default environment with the inputs it accepts as soon as it is picked",
    async ({ label, saved }) => {
      stubSidebarBootstrapFetch([
        { hostId: "host_primary", path: "/Users/me/bb" },
      ]);
      vi.mocked(sdk.projects.update).mockResolvedValue({
        id: "proj_bb",
        kind: "standard",
        name: "bb",
        gitRemoteUrl: null,
        createdAt: NOW,
        updatedAt: NOW,
        sources: [],
        defaultModel: null,
        defaultPermissionMode: null,
        defaultEnvironment: saved,
      });

      renderView();
      await pickDefaultEnvironment(label);

      await waitFor(() =>
        expect(sdk.projects.update).toHaveBeenCalledWith({
          projectId: "proj_bb",
          defaultEnvironment: saved,
        }),
      );
      expect(
        screen.queryByRole("menuitem", { name: "Personal workspace" }),
      ).toBeNull();
    },
  );

  it("goes back to the built-in default", async () => {
    stubSidebarBootstrapFetch(
      [{ hostId: "host_primary", path: "/Users/me/bb" }],
      {
        defaultEnvironment: { environmentProviderId: "sandbox", inputs: null },
      },
    );
    vi.mocked(sdk.projects.update).mockResolvedValue({
      id: "proj_bb",
      kind: "standard",
      name: "bb",
      gitRemoteUrl: null,
      createdAt: NOW,
      updatedAt: NOW,
      sources: [],
      defaultModel: null,
      defaultPermissionMode: null,
      defaultEnvironment: null,
    });

    renderView();
    const trigger = await screen.findByRole("button", {
      name: /Default environment/u,
    });
    await waitFor(() => expect(trigger.textContent).toContain("Sandbox"));
    expect(sdk.projects.update).not.toHaveBeenCalled();
    await pickDefaultEnvironment(/^Not set/u);

    await waitFor(() =>
      expect(sdk.projects.update).toHaveBeenCalledWith({
        projectId: "proj_bb",
        defaultEnvironment: null,
      }),
    );
  });

  it("puts the picker back on the saved default when saving fails", async () => {
    stubSidebarBootstrapFetch([
      { hostId: "host_primary", path: "/Users/me/bb" },
    ]);
    vi.mocked(sdk.projects.update).mockRejectedValue(new Error("boom"));

    renderView();
    await pickDefaultEnvironment("Sandbox");

    const trigger = screen.getByRole("button", {
      name: /Default environment/u,
    });
    await waitFor(() => expect(sdk.projects.update).toHaveBeenCalled());
    await waitFor(() => expect(trigger.textContent).toContain("Not set"));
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

  it("explains a project that no longer exists", async () => {
    stubSidebarBootstrapFetch([], { projectId: "proj_other" });

    renderView("proj_missing");

    expect(
      await screen.findByText("This project no longer exists."),
    ).toBeDefined();
  });

  it("surfaces a failed load instead of staying on the loader", async () => {
    stubSidebarBootstrapFetch([], { status: 500 });

    renderView();

    expect(await screen.findByRole("alert")).toBeDefined();
    expect(screen.queryByText("Loading…")).toBeNull();
  });
});
