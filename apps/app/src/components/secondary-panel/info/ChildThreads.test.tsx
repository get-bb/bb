// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import { THREAD_PAGE_PLUGIN_ID } from "@bb/domain";
import { makeThreadListEntry } from "@bb/test-helpers/domain-fixtures";
import { getPluginSlotSnapshot } from "@/lib/plugin-slots";
import { sdk } from "@/lib/sdk";
import {
  createThreadInfoQueryClient,
  seedThreadInfo,
  ThreadInfoFixtureProvider,
} from "@/test/fixtures/thread-info";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it.each(["context card", "thread info"])(
  "lists children across projects in %s",
  async (surface) => {
    const projectId = "proj_one";
    const threadId = "thr_root";
    const children = [
      makeThreadListEntry({
        id: "thr_local",
        title: "Local work",
        projectId,
        parentThreadId: threadId,
      }),
      makeThreadListEntry({
        id: "thr_remote",
        title: "Remote work",
        projectId: "proj_two",
        parentThreadId: threadId,
      }),
    ];
    const client = createThreadInfoQueryClient();
    seedThreadInfo(client, { projectId, sidebarThreads: [] });
    vi.spyOn(sdk.threads, "list").mockImplementation(async (filter) =>
      children.filter(
        (child) =>
          child.parentThreadId === filter?.parentThreadId &&
          (!filter.projectId || child.projectId === filter.projectId),
      ),
    );
    const { threadContextItems, threadInfoSections } = getPluginSlotSnapshot();
    const card = threadContextItems.find(
      ({ id }) => id === "childThreads",
    )?.card;
    const Section =
      surface === "context card"
        ? card?.component
        : threadInfoSections.find(({ id }) => id === "childThreads")?.component;
    if (Section === undefined) throw new Error("Missing child section");
    render(
      <MemoryRouter>
        <ThreadInfoFixtureProvider queryClient={client}>
          <PluginSlotMount
            pluginId={THREAD_PAGE_PLUGIN_ID}
            slotKind="threadInfoSection"
            slotId="childThreads"
          >
            <Section
              projectId={projectId}
              threadId={threadId}
              environment={null}
            />
          </PluginSlotMount>
        </ThreadInfoFixtureProvider>
      </MemoryRouter>,
    );
    await screen.findByText("Local work");
    expect(screen.getByText(/^\d+$/).textContent).toBe("2");
    expect(screen.getByText("Remote work")).toBeTruthy();
  },
);
