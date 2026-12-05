// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Environment, Host } from "@bb/domain";
import {
  makeEnvironment,
  makeHost,
  makeThreadListEntry,
} from "@bb/test-helpers/domain-fixtures";
import { ThreadInfo } from "@/components/secondary-panel/info/ThreadInfo";
import {
  createThreadInfoQueryClient,
  seedThreadInfo,
  ThreadInfoFixtureProvider,
} from "@/test/fixtures/thread-info";
import workEnvironments from "./work-environments";

const PROJECT_ID = "proj_test";
const THREAD_ID = "thr_server";

afterEach(cleanup);

const LAPTOP = makeHost({ id: "host_laptop", name: "Laptop" });
const SANDBOX = makeHost({
  id: "host_sandbox",
  name: "Sandbox",
  type: "ephemeral",
  status: "disconnected",
  lifecycle: {
    phase: "suspended",
    suspendedAt: 1,
    message: null,
    pendingLog: "",
    teardown: null,
  },
});
const STUDIO = makeHost({
  id: "host_studio",
  name: "Studio",
  status: "disconnected",
});

function worktree(overrides: Partial<Environment>): Environment {
  return makeEnvironment({
    hostId: LAPTOP.id,
    environmentProviderId: "git-worktree",
    heldBy: `thread:${THREAD_ID}`,
    ...overrides,
  });
}

function seed({
  workEnvironmentIds,
  environments,
  hosts = [LAPTOP, SANDBOX, STUDIO],
}: {
  workEnvironmentIds: string[];
  environments: Environment[];
  hosts?: Host[];
}) {
  const queryClient = createThreadInfoQueryClient();
  seedThreadInfo(queryClient, {
    projectId: PROJECT_ID,
    sidebarThreads: [
      makeThreadListEntry({
        id: THREAD_ID,
        projectId: PROJECT_ID,
        environmentId: null,
        workEnvironmentIds,
      }),
    ],
    environments,
    hosts,
  });
  return queryClient;
}

function rowTexts(container: HTMLElement): string[] {
  return [...container.querySelectorAll("[data-work-environment]")].map(
    (row) => row.textContent ?? "",
  );
}

describe("a thread's worktrees", () => {
  it("lists each one in the Info tab by machine, folder and branch, with the state of those that cannot be used", async () => {
    const queryClient = seed({
      workEnvironmentIds: ["env_ready", "env_paused", "env_offline", "env_new"],
      environments: [
        worktree({
          id: "env_ready",
          path: "/work/env_ready/app",
          branchName: "bb/login",
        }),
        worktree({
          id: "env_paused",
          hostId: SANDBOX.id,
          path: "/root/app",
          branchName: "bb/api",
        }),
        worktree({
          id: "env_offline",
          hostId: STUDIO.id,
          path: "/work/env_offline/app",
          branchName: "bb/docs",
        }),
        worktree({
          id: "env_new",
          name: "second try",
          path: null,
          branchName: null,
          status: "provisioning",
        }),
      ],
    });
    const view = render(
      <ThreadInfoFixtureProvider queryClient={queryClient}>
        <ThreadInfo threadId={THREAD_ID} environment={null} />
      </ThreadInfoFixtureProvider>,
    );

    await waitFor(() =>
      expect(rowTexts(view.container)).toEqual([
        "Laptop:app/bb/login",
        "Sandbox:app/bb/apiPaused",
        "Studio:app/bb/docsOffline",
        "Laptop:second tryProvisioning",
      ]),
    );
    expect(screen.getByRole("button", { name: /Worktrees/u })).toBeTruthy();
    expect(
      screen
        .getAllByRole("term")
        .map((term) => term.textContent)
        .filter((label) => label === "Environment" || label === "Directory"),
    ).toEqual([]);
  });

  it("leaves the machine out when bb has only one, and lists the same rows in the thread context card", async () => {
    const queryClient = seed({
      workEnvironmentIds: ["env_ready"],
      environments: [
        worktree({
          id: "env_ready",
          path: "/work/env_ready/app",
          branchName: "bb/login",
        }),
      ],
      hosts: [LAPTOP],
    });
    const view = render(
      <ThreadInfoFixtureProvider queryClient={queryClient}>
        <workEnvironments.CardSection
          threadId={THREAD_ID}
          projectId={PROJECT_ID}
          environment={null}
        />
      </ThreadInfoFixtureProvider>,
    );

    await waitFor(() =>
      expect(rowTexts(view.container)).toEqual(["app/bb/login"]),
    );
  });

  it("shows no section for a thread that made none", async () => {
    const queryClient = seed({ workEnvironmentIds: [], environments: [] });
    const view = render(
      <ThreadInfoFixtureProvider queryClient={queryClient}>
        <ThreadInfo threadId={THREAD_ID} environment={null} />
        <workEnvironments.CardSection
          threadId={THREAD_ID}
          projectId={PROJECT_ID}
          environment={null}
        />
      </ThreadInfoFixtureProvider>,
    );

    await waitFor(() =>
      expect(
        view.container.querySelector("[data-thread-info-pending]"),
      ).toBeNull(),
    );
    expect(screen.queryByText("Worktrees")).toBeNull();
    expect(rowTexts(view.container)).toEqual([]);
  });
});
