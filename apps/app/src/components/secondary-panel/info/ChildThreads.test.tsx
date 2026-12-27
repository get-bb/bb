// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { CORE_PLUGIN_ID } from "@bb/domain";
import { PluginContext } from "@/components/plugin/plugin-context";
import { makeThreadListEntry } from "@bb/test-helpers/domain-fixtures";
import ThreadInfoEntries from "@/core-contributions/components/ThreadInfoEntries";
import { CORE_THREAD_CONTEXT_ITEMS } from "@/lib/core-thread-context";
import { sdk } from "@bb/app-kit/sdk";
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
    const card = CORE_THREAD_CONTEXT_ITEMS.find(
      (item) => item.id === "childThreads",
    )?.card;
    if (card?.kind !== "section") throw new Error("Missing child section");
    const Section =
      surface === "context card"
        ? card.component
        : ThreadInfoEntries.ChildThreadsSection;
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
    render(
      <MemoryRouter>
        <ThreadInfoFixtureProvider queryClient={client}>
          <PluginContext.Provider value={CORE_PLUGIN_ID}>
            <Section
              projectId={projectId}
              threadId={threadId}
              environment={null}
            />
          </PluginContext.Provider>
        </ThreadInfoFixtureProvider>
      </MemoryRouter>,
    );
    await screen.findByText("Local work");
    expect(screen.getByText(/^\d+$/).textContent).toBe("2");
    expect(screen.getByText("Remote work")).toBeTruthy();
  },
);
