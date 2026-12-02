// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import type { Host } from "@bb/domain";
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import {
  buildProjectReorderRequest,
  formatGitRemote,
  ProjectsSettingsSection,
} from "./ProjectsSettingsSection";

vi.mock("@/lib/sdk", () => ({
  sdk: {
    hosts: { list: vi.fn(), pickFolder: vi.fn() },
    projects: {
      create: vi.fn(),
      delete: vi.fn(),
      reorder: vi.fn(),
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
const remoteHost = host({
  id: "host_remote",
  name: "dev-vm",
  status: "disconnected",
});

interface SidebarProjectFixture {
  id: string;
  name: string;
  gitRemoteUrl: string | null;
  hostIds: string[];
  threadCount: number;
}

function stubSidebarBootstrapFetch(
  projects: SidebarProjectFixture[],
  status = 200,
): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            sections: [],
            projects: projects.map((project) => ({
              id: project.id,
              kind: "standard",
              name: project.name,
              gitRemoteUrl: project.gitRemoteUrl,
              createdAt: NOW,
              updatedAt: NOW,
              sources: project.hostIds.map((hostId, index) => ({
                id: `src_${project.id}_${index}`,
                projectId: project.id,
                type: "local_path",
                hostId,
                path: `/repos/${project.name}`,
                isDefault: index === 0,
                createdAt: NOW,
                updatedAt: NOW,
              })),
              defaultExecutionOptions: null,
              threads: Array.from({ length: project.threadCount }, (_, i) => ({
                id: `thr_${project.id}_${i}`,
                projectId: project.id,
              })),
            })),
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
          { status, headers: { "content-type": "application/json" } },
        ),
    ),
  );
}

const projects: SidebarProjectFixture[] = [
  {
    id: "proj_bb",
    name: "bb",
    gitRemoteUrl: "git@github.com:get-bb/bb.git",
    hostIds: ["host_primary", "host_remote"],
    threadCount: 3,
  },
  {
    id: "proj_pierre",
    name: "pierre",
    gitRemoteUrl: "https://github.com/get-bb/pierre.git",
    hostIds: ["host_remote"],
    threadCount: 1,
  },
  {
    id: "proj_ingest",
    name: "ingest",
    gitRemoteUrl: null,
    hostIds: [],
    threadCount: 0,
  },
];

function renderSection() {
  const { wrapper } = createQueryClientTestHarness();
  return render(
    <MemoryRouter>
      <ProjectsSettingsSection />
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
  vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, remoteHost]);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("counts only persistent checkouts and their connection status in project summaries", async () => {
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
  stubSidebarBootstrapFetch([
    {
      id: "proj_all",
      name: "All checkouts",
      gitRemoteUrl: null,
      hostIds: [primaryHost.id, remoteHost.id, sandbox.id],
      threadCount: 1,
    },
    {
      id: "proj_offline",
      name: "Offline checkout",
      gitRemoteUrl: null,
      hostIds: [remoteHost.id, sandbox.id],
      threadCount: 1,
    },
  ]);
  renderSection();
  const all = await screen.findByRole("link", {
    name: "Open All checkouts settings",
  });
  const offline = screen.getByRole("link", {
    name: "Open Offline checkout settings",
  });
  expect(all.textContent).toContain("2 of 2 machines");
  expect(offline.textContent).toContain("1 of 2 machines");
  expect(offline.textContent).toContain("offline");
});

describe("buildProjectReorderRequest", () => {
  const ids = ["a", "b", "c", "d"];

  it("moves a project down and reports its new neighbours", () => {
    expect(buildProjectReorderRequest(ids, "a", "c")).toEqual({
      order: ["b", "c", "a", "d"],
      previousProjectId: "c",
      nextProjectId: "d",
    });
  });

  it("moves a project to the top with no previous neighbour", () => {
    expect(buildProjectReorderRequest(ids, "d", "a")).toEqual({
      order: ["d", "a", "b", "c"],
      previousProjectId: null,
      nextProjectId: "a",
    });
  });

  it("moves a project to the bottom with no next neighbour", () => {
    expect(buildProjectReorderRequest(ids, "a", "d")).toEqual({
      order: ["b", "c", "d", "a"],
      previousProjectId: "d",
      nextProjectId: null,
    });
  });

  it("ignores drops on the same row or unknown ids", () => {
    expect(buildProjectReorderRequest(ids, "b", "b")).toBeNull();
    expect(buildProjectReorderRequest(ids, "b", "zzz")).toBeNull();
    expect(buildProjectReorderRequest(ids, "zzz", "b")).toBeNull();
  });
});

describe("formatGitRemote", () => {
  it("shortens ssh and https remotes to host/path", () => {
    expect(formatGitRemote("git@github.com:get-bb/bb.git")).toBe(
      "github.com/get-bb/bb",
    );
    expect(formatGitRemote("https://github.com/get-bb/pierre.git")).toBe(
      "github.com/get-bb/pierre",
    );
  });
});

describe("ProjectsSettingsSection", () => {
  it("shows known project rows while machines load, holding only each row's machine summary", async () => {
    let resolveHosts: (hosts: Host[]) => void = () => undefined;
    vi.mocked(sdk.hosts.list).mockReturnValue(
      new Promise<Host[]>((resolve) => {
        resolveHosts = resolve;
      }),
    );
    stubSidebarBootstrapFetch(projects);

    const { container } = renderSection();

    const bb = await screen.findByText("bb");
    expect(screen.queryByText("Loading…")).toBeNull();
    expect(screen.queryByText("Not set up on any machine")).toBeNull();
    expect(screen.queryByText("needs setup")).toBeNull();
    expect(
      container.querySelectorAll("[data-project-machine-summary-pending]"),
    ).toHaveLength(projects.length);

    resolveHosts([primaryHost, remoteHost]);
    expect(await screen.findByText("2 of 2 machines")).toBeDefined();
    expect(screen.getByText("bb")).toBe(bb);
    expect(
      container.querySelector("[data-project-machine-summary-pending]"),
    ).toBeNull();
  });

  it("surfaces a failed project load instead of staying on the loader", async () => {
    stubSidebarBootstrapFetch([], 500);

    renderSection();

    expect(await screen.findByRole("alert")).toBeDefined();
    expect(screen.queryByText("Loading…")).toBeNull();
  });
});
