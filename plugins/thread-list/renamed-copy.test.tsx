// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { createFakePluginHost, startPlugin } from "@get-bb/plugin/testing";
import { loadPluginApp, renderSlot } from "@get-bb/plugin/testing/app";
import type { PluginThreadListProps } from "@get-bb/plugin-sdk/app";
import { afterEach, expect, it, vi } from "vitest";
import { makePluginProject, makeSidebarThread } from "./app/model/fixtures.js";
import { resetPreferencesSyncForTest } from "./app/preferences/preferences-sync.js";
import server from "./server.js";

vi.mock("./shared/preferences.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./shared/preferences.js")>()),
  PLUGIN_ID: "my-sidebar",
}));

const WIRE = "svc.my-sidebar.layout";

const PERSONAL_PROJECT_ID = "proj_personal";

const PROJECTS = [
  makePluginProject({
    id: PERSONAL_PROJECT_ID,
    name: "Personal",
    isPersonal: true,
  }),
  makePluginProject({ id: "proj_app", name: "App" }),
  makePluginProject({ id: "proj_web", name: "Web" }),
];

const SECTIONS = [
  { id: "sec_later", name: "Later", createdAt: 1, updatedAt: 1 },
  { id: "sec_review", name: "Review", createdAt: 2, updatedAt: 2 },
];

const THREADS = [
  makeSidebarThread({
    id: "thr_pinned",
    projectId: "proj_app",
    title: "Pinned thread",
    isPinned: true,
    pinnedAt: 10,
    pinSortKey: "a",
    createdAt: 10,
    updatedAt: 10,
    latestAttentionAt: 10,
  }),
  makeSidebarThread({
    id: "thr_parent",
    projectId: "proj_app",
    title: "Parent thread",
    createdAt: 8,
    updatedAt: 8,
    latestAttentionAt: 8,
  }),
  makeSidebarThread({
    id: "thr_child",
    projectId: "proj_app",
    title: "Child thread",
    parentThreadId: "thr_parent",
    createdAt: 7,
    updatedAt: 7,
    latestAttentionAt: 7,
  }),
  makeSidebarThread({
    id: "thr_later",
    projectId: "proj_web",
    title: "Later thread",
    sectionId: "sec_later",
    createdAt: 6,
    updatedAt: 6,
    latestAttentionAt: 6,
    host: {
      id: "host_laptop",
      name: "Laptop",
      experimental_icon: "machine:unknown",
    },
    environment: {
      id: "env_web",
      name: null,
      branchName: "main",
      path: null,
      providerId: null,
      isWorktree: false,
      workspaceDisplayKind: "other",
    },
  }),
  makeSidebarThread({
    id: "thr_personal",
    projectId: PERSONAL_PROJECT_ID,
    title: "Personal thread",
    createdAt: 5,
    updatedAt: 5,
    latestAttentionAt: 5,
  }),
];

const scrollElement = document.createElement("div");

function props(): PluginThreadListProps {
  return {
    activeThreadId: null,
    activeProjectId: null,
    isCompactViewport: false,
    experimental_scrollElement: scrollElement,
    onNavigate: vi.fn(),
  };
}

function sectionHeaders(): string[] {
  return Array.from(
    document.querySelectorAll('[data-sidebar-sticky-tier="label"] [title]'),
    (element) => element.getAttribute("title") ?? "",
  );
}

afterEach(() => {
  cleanup();
  resetPreferencesSyncForTest();
});

it("shares a renamed layout across mounts, follows CLI and V1 changes, then releases it", async () => {
  const pluginId = "my-sidebar";
  const owner = new AbortController();
  const { bb, harness } = createFakePluginHost({ pluginId });
  const calls: string[] = [];
  let leases = 0;
  try {
    await startPlugin(server, { bb });
    const copy = await loadPluginApp(() => import("./app"), {
      pluginId,
      remote: {
        signal: owner.signal,
        call(id, method, input) {
          expect(id).toBe(pluginId);
          calls.push(method);
          return harness.callRpc(method, input);
        },
        onInvalidate(id, refresh) {
          expect(id).toBe(pluginId);
          leases++;
          const stop = harness.experimental_onRpcInvalidation(() =>
            refresh(harness.experimental_rpcInvalidations.at(-1) ?? null),
          );
          return () => {
            leases--;
            stop();
          };
        },
      },
    });
    const mount = () =>
      renderSlot(copy.threadLists[0]!, props(), {
        pluginId,
        sidebarThreads: {
          projects: PROJECTS,
          sections: SECTIONS,
          threads: THREADS,
        },
      });
    const first = mount();
    const second = mount();
    await waitFor(() =>
      expect(screen.getAllByTitle("Threads")).toHaveLength(2),
    );
    expect(calls).toEqual([`${WIRE}.current`]);
    expect(leases).toBe(1);
    first.unmount();
    await act(async () => {
      await harness.runCli([
        "prefs",
        "set",
        "organizationMode",
        "machine",
        "--json",
      ]);
    });
    await screen.findByTitle("Laptop");
    await act(async () => {
      await harness.callRpc("setPreference", {
        key: "organizationMode",
        value: "project",
        origin: "other-window",
      });
    });
    await screen.findByTitle("App");
    expect(calls).toEqual([
      `${WIRE}.current`,
      `${WIRE}.current`,
      `${WIRE}.current`,
    ]);
    await second.emitRealtime(`${WIRE}.changed`, {
      key: "organizationMode",
      value: "chronological",
      origin: "another-window",
    });
    await screen.findByTitle("Threads");
    expect(sectionHeaders()).toContain("Later");
    fireEvent.click(
      screen.getByRole("button", { name: "Collapse Parent thread threads" }),
    );
    await waitFor(() =>
      expect(harness.realtimeSignals.at(-1)?.payload).toMatchObject({
        key: "collapsedThreads",
        value: ["thr_parent"],
        origin: expect.any(String),
      }),
    );
    expect(calls).toContain(`${WIRE}.set`);
    second.unmount();
    expect(leases).toBe(0);
  } finally {
    owner.abort();
    await harness.dispose();
    window.localStorage.removeItem("bb.my-sidebar.preferences.v1");
  }
});
