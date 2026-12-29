// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { Host } from "@bb/domain";
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import { Hosts, Projects } from "@get-bb/plugin";
import { fakeInApp } from "@get-bb/plugin/testing/app";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatGitRemote } from "../shared/projects";
import { always, renderSection } from "../testing/render-section";
import { buildProjectReorderRequest } from "./projects";

function host(overrides: Partial<Host> & Pick<Host, "id" | "name">): Host {
  return makeHost({ lastSeenAt: 1, ...overrides });
}

const primaryHost = host({ id: "host_primary", name: "MacBook Pro" });
const remoteHost = host({
  id: "host_remote",
  name: "dev-vm",
  status: "disconnected",
});

function project(id: string, name: string, hostIds: readonly string[]) {
  return {
    id,
    name,
    gitRemoteUrl: null,
    createdAt: 1,
    sources: hostIds.map((hostId) => ({ id: `src_${hostId}`, hostId })),
  };
}

const api = { update: vi.fn(), delete: vi.fn(), reorder: vi.fn() };

function show(
  projects: readonly object[],
  hosts: readonly Host[] = [primaryHost, remoteHost],
  threads: readonly object[] = [],
) {
  const allProjects = always([
    { id: "proj_personal", name: "Personal", sources: [] },
    ...projects,
  ]);
  const allHosts = always(hosts);
  return renderSection(
    "projects",
    [
      fakeInApp(Projects, { ...api, observe: () => allProjects as never }),
      fakeInApp(Hosts, { observe: () => allHosts as never }),
    ],
    { sidebarThreads: { threads: threads as never } },
  );
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("counts only persistent checkouts and their connection status in project summaries", async () => {
  const sandbox = host({
    id: "host_sandbox",
    name: "Sandbox",
    type: "ephemeral",
  });
  await show(
    [
      project("proj_all", "All checkouts", [
        primaryHost.id,
        remoteHost.id,
        sandbox.id,
      ]),
      project("proj_offline", "Offline checkout", [remoteHost.id, sandbox.id]),
    ],
    [primaryHost, remoteHost, sandbox],
    [{ projectId: "proj_all" }, { projectId: "proj_all" }],
  );
  const all = await screen.findByRole("link", {
    name: "Open All checkouts settings",
  });
  const offline = screen.getByRole("link", {
    name: "Open Offline checkout settings",
  });
  expect(all.getAttribute("href")).toBe("/settings/projects/proj_all");
  expect(all.textContent).toContain("2 of 2 machines");
  expect(all.textContent).toContain("2 threads");
  expect(offline.textContent).toContain("1 of 2 machines");
  expect(offline.textContent).toContain("0 threads");
  expect(offline.textContent).toContain("offline");
  expect(screen.queryByText("Personal")).toBeNull();
});

it("says so when there are no projects", async () => {
  await show([]);
  expect(await screen.findByText(/^No projects yet/)).toBeTruthy();
});

it("renames and deletes a project from its menu", async () => {
  api.update.mockResolvedValue({});
  api.delete.mockResolvedValue({});
  await show([project("proj_a", "Alpha", [primaryHost.id])]);
  const openMenu = async (item: string) => {
    fireEvent.pointerDown(
      await screen.findByRole("button", { name: "Alpha actions" }),
      { button: 0, ctrlKey: false },
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: item }));
  };
  await openMenu("Rename");
  const rename = await screen.findByRole("dialog");
  fireEvent.change(within(rename).getByLabelText("Project name"), {
    target: { value: " Beta " },
  });
  fireEvent.click(
    within(rename).getByRole("button", { name: "Rename project" }),
  );
  await waitFor(() =>
    expect(api.update).toHaveBeenCalledWith("proj_a", { name: "Beta" }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await openMenu("Delete project");
  fireEvent.click(
    await screen.findByRole("button", { name: "Remove project" }),
  );
  await waitFor(() => expect(api.delete).toHaveBeenCalledWith("proj_a"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("surfaces a failed project load instead of staying on the loader", async () => {
  const failed = {
    subscribe: () => () => {},
    getSnapshot: () => failure,
  };
  const failure = { status: "error", error: new Error("boom") } as const;
  const hosts = always([]);
  await renderSection("projects", [
    fakeInApp(Projects, { observe: () => failed as never }),
    fakeInApp(Hosts, { observe: () => hosts as never }),
  ]);
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Couldn't load projects.",
  );
  expect(screen.queryByText("Loading…")).toBeNull();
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
