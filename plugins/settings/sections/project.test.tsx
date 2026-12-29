// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import { Hosts, Projects, System } from "@get-bb/plugin";
import { fakeInApp } from "@get-bb/plugin/testing/app";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { always, renderDetail, testConfig } from "../testing/render-section";

const primaryHost = makeHost({ id: "host_primary", name: "MacBook Pro" });
const sandbox = makeHost({
  id: "host_sandbox",
  name: "Sandbox",
  type: "ephemeral",
});
const bb = {
  id: "proj_bb",
  name: "bb",
  gitRemoteUrl: "git@github.com:get-bb/bb.git",
  createdAt: Date.now() - 86_400_000,
  sources: [
    {
      id: "src_0",
      projectId: "proj_bb",
      type: "local_path",
      hostId: "host_primary",
      path: "/Users/me/bb",
    },
  ],
};

const api = {
  defaultExecutionOptions: vi.fn(),
  delete: vi.fn(),
  folders: { list: vi.fn(), remove: vi.fn() },
};

function observed<T>(first: T) {
  let snapshot = { status: "ready", data: first };
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
    set(data: T) {
      snapshot = { status: "ready", data };
      for (const listener of listeners) listener();
    },
  };
}

let projects = observed<readonly object[]>([bb]);
const onRemoved = vi.fn();

function show(id = "proj_bb") {
  const hosts = always([primaryHost, sandbox]);
  const config = always({
    ...testConfig,
    primaryHostId: "host_primary",
  });
  return renderDetail(
    "projects",
    id,
    [
      fakeInApp(System, {
        observe: () => config as never,
        machineEnvironment: {} as never,
      }),
      fakeInApp(Hosts, {
        observe: () => hosts as never,
        pathsExist: vi.fn(async () => ({ existence: {} })) as never,
      }),
      fakeInApp(Projects, {
        observe: () => projects as never,
        defaultExecutionOptions: api.defaultExecutionOptions,
        delete: api.delete,
        sources: { folders: api.folders } as never,
        machineEnvironment: {
          list: async () => ({
            builtInGit: { status: "disabled", statusMessage: "Disabled" },
            variables: [],
            inheritedVariables: [],
          }),
        } as never,
      }),
    ],
    onRemoved,
  );
}

beforeEach(() => {
  projects = observed<readonly object[]>([bb]);
  api.defaultExecutionOptions.mockResolvedValue(null);
  api.folders.list.mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("distinguishes a failed defaults load from an empty one", async () => {
  api.defaultExecutionOptions.mockRejectedValue(new Error("boom"));
  await show();
  expect(
    await screen.findByText("Couldn't load thread defaults."),
  ).toBeDefined();
  expect(screen.queryByText(/^No threads have run here yet/u)).toBeNull();
});

it("shows the thread defaults with the name of the permission mode", async () => {
  api.defaultExecutionOptions.mockResolvedValue({
    providerId: "codex",
    model: "gpt",
    permissionMode: "auto",
    reasoningLevel: "high",
  });
  await show();
  expect(await screen.findByText("Approve for me")).toBeTruthy();
});

it("keeps the page while the project is being deleted, then leaves it", async () => {
  let finish = (_result: object) => {};
  api.delete.mockReturnValue(
    new Promise<object>((resolve) => {
      finish = resolve;
    }),
  );
  await show();
  fireEvent.click(
    await screen.findByRole("button", { name: "Delete project" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Remove project" }),
  );
  await waitFor(() => expect(api.delete).toHaveBeenCalledWith("proj_bb"));
  projects.set([]);
  expect(await screen.findByText("Remove project?")).toBeTruthy();
  expect(screen.queryByText("This project no longer exists.")).toBeNull();
  expect(onRemoved).not.toHaveBeenCalled();
  finish({});
  await waitFor(() => expect(onRemoved).toHaveBeenCalledOnce());
});

it("says when the project is not there", async () => {
  await show("proj_other");
  expect(
    await screen.findByText("This project no longer exists."),
  ).toBeTruthy();
});

it("removes an extra folder, and reads the folders again when they change", async () => {
  api.folders.list.mockResolvedValue([
    { id: "folder_1", path: "/Users/me/docs" },
  ]);
  api.folders.remove.mockResolvedValue({});
  const slot = await show();
  fireEvent.pointerDown(
    await screen.findByRole("button", { name: "/Users/me/docs actions" }),
    { button: 0, ctrlKey: false },
  );
  expect(api.folders.list).toHaveBeenCalledWith("proj_bb", {
    sourceId: "src_0",
    signal: expect.anything(),
  });
  api.folders.list.mockResolvedValue([]);
  await slot.tell("project-sources-changed");
  await waitFor(() => expect(screen.queryByText("/Users/me/docs")).toBeNull());
});

it("hides sandboxes until they are asked for", async () => {
  await show();
  const toggle = await screen.findByRole("button", {
    name: "Show all machines",
  });
  expect(screen.queryByText("Sandbox")).toBeNull();
  fireEvent.click(toggle);
  const sandboxLink = screen.getByRole("link", { name: "Sandbox" });
  expect(sandboxLink.getAttribute("href")).toBe(
    "/settings/machines/host_sandbox",
  );
});
