// @vitest-environment jsdom
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeService } from "@get-bb/plugin/testing";
import { loadPluginApp, renderSlot } from "@get-bb/plugin/bb-only/testing/app";
import type { JsonValue } from "@get-bb/plugin/ui";
import {
  Worktrees,
  type DiscoveredWorktree,
  type WarmPoolStatus,
} from "./contract.js";
import { GIT_WORKTREE_ENVIRONMENT_PROVIDER_ID } from "./provider-id.js";

const app = await loadPluginApp(() => import("./app"));

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const REMEMBERED_ON_HOST_A =
  "bb.environment-git-worktree.folders:project-1:host-a";

function inputsSlot() {
  const registration = app.environmentProviderInputs.find(
    (candidate) =>
      candidate.environmentProviderId === GIT_WORKTREE_ENVIRONMENT_PROVIDER_ID,
  );
  if (registration === undefined) {
    throw new Error("the worktree inputs control was not registered");
  }
  return registration;
}

const WORKTREES: DiscoveredWorktree[] = [
  {
    path: "/code/app-feature",
    branch: "feature",
    locked: false,
    prunable: false,
  },
  { path: "/code/app-hotfix", branch: "hotfix", locked: false, prunable: true },
];

function warmPoolStatus(size: number, readyOnHostA: number): WarmPoolStatus {
  return {
    pools: [
      {
        projectId: "project-1",
        projectName: "App",
        size,
        handedOff: 0,
        missed: 0,
        checkouts: [
          {
            hostId: "host-a",
            hostName: "Laptop",
            path: "/code/app",
            size,
            hostSize: null,
            folders: [],
            ready: readyOnHostA,
            preparing: 0,
            base: "main",
            lastError: null,
          },
          {
            hostId: "host-b",
            hostName: "Desktop",
            path: "/code/app",
            size,
            hostSize: null,
            folders: [],
            ready: 4,
            preparing: 0,
            base: "main",
            lastError: null,
          },
        ],
      },
    ],
  };
}

function render(
  value: JsonValue | null,
  onChange = vi.fn(),
  worktrees: DiscoveredWorktree[] = WORKTREES,
  warmPool: () => WarmPoolStatus = () => ({ pools: [] }),
  folders: string[] = [],
) {
  const service = fakeService(Worktrees, {
    listExistingWorktrees: () => ({ worktrees }),
    defaultBaseBranch: () => ({ branch: "main" }),
    warmPoolStatus: warmPool,
    listBranchableFolders: () => ({ folders }),
  });
  const slot = renderSlot(
    inputsSlot(),
    {
      projectId: "project-1",
      target: { kind: "existing-host", hostId: "host-a" },
      value,
      onChange,
    },
    {
      services: [service],
      branchesState: {
        branches: ["main", "release"],
        remoteBranches: ["origin/main"],
      },
    },
  );
  return { slot, onChange, service };
}

async function openPicker(slot: ReturnType<typeof render>["slot"]) {
  fireEvent.click(slot.getByRole("combobox", { name: "Worktree" }));
  await waitFor(() => {
    expect(slot.getByText("Work in:")).toBeTruthy();
  });
}

describe("worktree inputs control", () => {
  it("moves the Enter target from the search across sections with arrow keys", async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      const { slot, onChange } = render({ branch: { kind: "default" } });
      await openPicker(slot);
      const search = slot.getByRole("textbox", { name: "Search branches" });
      fireEvent.change(search, { target: { value: "release" } });
      const release = slot.getByRole("button", { name: "release" });
      expect(release.hasAttribute("data-highlighted")).toBe(true);
      fireEvent.keyDown(search, { key: "ArrowUp" });
      expect(release.hasAttribute("data-highlighted")).toBe(false);
      expect(
        slot
          .getByRole("button", { name: "Default branch" })
          .hasAttribute("data-highlighted"),
      ).toBe(true);
      expect(scrollIntoView).toHaveBeenCalled();
      fireEvent.keyDown(search, { key: "ArrowDown" });
      fireEvent.keyDown(search, { key: "Enter" });
      expect(onChange).toHaveBeenLastCalledWith({
        status: "ready",
        value: { branch: { kind: "named", name: "release" }, folders: [] },
      });
    } finally {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  });

  it("branches a project folder with the worktree and keeps it when the base changes", async () => {
    const picked = render(
      { branch: { kind: "default" }, folders: [] },
      vi.fn(),
      WORKTREES,
      () => ({ pools: [] }),
      ["/work/api"],
    );
    await openPicker(picked.slot);
    fireEvent.click(await picked.slot.findByRole("button", { name: /^api/u }));
    expect(picked.onChange).toHaveBeenLastCalledWith({
      status: "ready",
      value: { branch: { kind: "default" }, folders: ["/work/api"] },
    });
    cleanup();

    const branched = render(
      { branch: { kind: "default" }, folders: ["/work/api"] },
      vi.fn(),
      WORKTREES,
      () => ({ pools: [] }),
      ["/work/api"],
    );
    await waitFor(() => {
      expect(
        branched.slot.getByRole("combobox", { name: "Worktree" }).textContent,
      ).toContain("main +1 folder");
    });
    await openPicker(branched.slot);
    fireEvent.click(branched.slot.getByRole("button", { name: "release" }));
    expect(branched.onChange).toHaveBeenLastCalledWith({
      status: "ready",
      value: {
        branch: { kind: "named", name: "release" },
        folders: ["/work/api"],
      },
    });
  });

  it("remembers picked folders for this project and machine and starts the next thread with them", async () => {
    const picked = render(
      { branch: { kind: "named", name: "release" }, folders: [] },
      vi.fn(),
      WORKTREES,
      () => ({ pools: [] }),
      ["/work/api"],
    );
    await openPicker(picked.slot);
    fireEvent.click(await picked.slot.findByRole("button", { name: /^api/u }));
    expect(window.localStorage.getItem(REMEMBERED_ON_HOST_A)).toBe(
      JSON.stringify(["/work/api"]),
    );
    expect(
      window.localStorage.getItem(
        "bb.environment-git-worktree.folders:project-1:host-b",
      ),
    ).toBeNull();
    cleanup();

    const next = render(null, vi.fn(), WORKTREES, () => ({ pools: [] }), [
      "/work/api",
    ]);
    await waitFor(() => {
      expect(next.onChange).toHaveBeenCalledWith({
        status: "ready",
        value: { branch: { kind: "default" }, folders: ["/work/api"] },
      });
    });
  });

  it("forgets a remembered folder that is no longer a branchable project folder", async () => {
    window.localStorage.setItem(
      REMEMBERED_ON_HOST_A,
      JSON.stringify(["/work/api", "/work/gone"]),
    );
    const { onChange } = render(
      { branch: { kind: "default" }, folders: ["/work/api", "/work/gone"] },
      vi.fn(),
      WORKTREES,
      () => ({ pools: [] }),
      ["/work/api"],
    );
    await waitFor(() => {
      expect(onChange).toHaveBeenLastCalledWith({
        status: "ready",
        value: { branch: { kind: "default" }, folders: ["/work/api"] },
      });
    });
    expect(window.localStorage.getItem(REMEMBERED_ON_HOST_A)).toBe(
      JSON.stringify(["/work/api"]),
    );
  });

  it.each(["APP-FEATURE", "/code/app-feature", "FEATURE"])(
    "searches existing worktrees by directory, full path, or branch (%s)",
    async (query) => {
      const { slot, onChange } = render({ branch: { kind: "default" } });
      await openPicker(slot);
      fireEvent.click(slot.getByRole("button", { name: "Existing worktree" }));
      await waitFor(() =>
        expect(slot.getByRole("button", { name: /app-feature/u })).toBeTruthy(),
      );
      const search = slot.getByRole("textbox", { name: "Search worktrees" });
      fireEvent.change(search, { target: { value: "absent" } });
      await waitFor(() =>
        expect(slot.getByText("No matching worktrees found.")).toBeTruthy(),
      );
      fireEvent.change(search, { target: { value: query } });
      await waitFor(() =>
        expect(slot.getByRole("button", { name: /app-feature/u })).toBeTruthy(),
      );
      expect(slot.queryByRole("button", { name: /app-hotfix/u })).toBeNull();
      fireEvent.keyDown(search, { key: "Enter" });
      expect(onChange).toHaveBeenLastCalledWith({
        status: "ready",
        value: { kind: "existing", path: "/code/app-feature" },
      });
    },
  );

  it("does not select a prunable worktree through search Enter", async () => {
    const { slot, onChange } = render({ branch: { kind: "default" } });
    await openPicker(slot);
    fireEvent.click(slot.getByRole("button", { name: "Existing worktree" }));
    await waitFor(() =>
      expect(slot.getByRole("button", { name: /app-hotfix/u })).toBeTruthy(),
    );
    const search = slot.getByRole("textbox", { name: "Search worktrees" });
    fireEvent.change(search, { target: { value: "hotfix" } });
    await waitFor(() =>
      expect(slot.queryByRole("button", { name: /app-feature/u })).toBeNull(),
    );
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("loads existing worktrees only after selecting that section", async () => {
    const list = vi.fn(() => ({ worktrees: [] }));
    const slot = renderSlot(
      inputsSlot(),
      {
        projectId: "project-1",
        target: { kind: "existing-host", hostId: "host-a" },
        value: { branch: { kind: "default" } },
        onChange: vi.fn(),
      },
      {
        services: [
          fakeService(Worktrees, {
            listExistingWorktrees: list,
            defaultBaseBranch: () => ({ branch: "main" }),
          }),
        ],
      },
    );
    await openPicker(slot);
    expect(list).not.toHaveBeenCalled();
    fireEvent.click(slot.getByRole("button", { name: "Existing worktree" }));
    await waitFor(() =>
      expect(slot.getByText("No existing worktrees found.")).toBeTruthy(),
    );
    expect(list).toHaveBeenCalledTimes(1);
  });
});

describe("worktree discovery scope", () => {
  it.each([
    { change: "machine", failOldRequest: false },
    { change: "project", failOldRequest: false },
    { change: "machine", failOldRequest: true },
    { change: "project", failOldRequest: true },
  ])(
    "hides the previous $change paths and ignores a late response (failure=$failOldRequest)",
    async ({ change, failOldRequest }) => {
      const requests: {
        resolve(value: { worktrees: DiscoveredWorktree[] }): void;
        reject(error: Error): void;
      }[] = [];
      const props = {
        projectId: "project-1",
        target: { kind: "existing-host" as const, hostId: "host-a" },
        value: { branch: { kind: "default" } },
        onChange: vi.fn(),
      };
      const slot = renderSlot(inputsSlot(), props, {
        services: [
          fakeService(Worktrees, {
            defaultBaseBranch: () => ({ branch: "main" }),
            listExistingWorktrees: () =>
              new Promise<{ worktrees: DiscoveredWorktree[] }>(
                (resolve, reject) => {
                  requests.push({ resolve, reject });
                },
              ),
          }),
        ],
        branchesState: { branches: ["main"] },
      });
      expect(requests).toHaveLength(0);
      await openPicker(slot);
      expect(requests).toHaveLength(0);
      fireEvent.click(slot.getByRole("button", { name: "Existing worktree" }));
      await waitFor(() => expect(requests).toHaveLength(1));
      await act(async () => requests[0]!.resolve({ worktrees: WORKTREES }));
      expect(slot.getByRole("button", { name: /app-feature/u })).toBeTruthy();
      fireEvent.click(slot.getByRole("button", { name: "Existing worktree" }));
      await waitFor(() => expect(requests).toHaveLength(2));

      const Component = inputsSlot().component;
      slot.rerender(
        <Component
          {...props}
          projectId={change === "project" ? "project-2" : props.projectId}
          target={{
            kind: "existing-host",
            hostId: change === "machine" ? "host-b" : "host-a",
          }}
        />,
      );
      expect(slot.queryByRole("button", { name: /app-feature/u })).toBeNull();
      await waitFor(() => expect(requests).toHaveLength(2));
      fireEvent.click(slot.getByRole("button", { name: "Existing worktree" }));
      await waitFor(() => expect(requests).toHaveLength(3));
      await act(async () =>
        requests[2]!.resolve({
          worktrees: [
            {
              path: "/code/new-target",
              branch: "other",
              locked: false,
              prunable: false,
            },
          ],
        }),
      );
      expect(slot.getByRole("button", { name: /new-target/u })).toBeTruthy();
      await act(async () => {
        if (failOldRequest)
          requests[1]!.reject(new Error("old machine disconnected"));
        else requests[1]!.resolve({ worktrees: WORKTREES });
      });
      expect(slot.queryByRole("button", { name: /app-feature/u })).toBeNull();
      fireEvent.click(slot.getByRole("button", { name: /new-target/u }));
      expect(props.onChange).toHaveBeenLastCalledWith({
        status: "ready",
        value: { kind: "existing", path: "/code/new-target" },
      });
    },
  );
});

describe("default branch label scope", () => {
  it.each(["machine", "project"])(
    "ignores a previous %s label without changing default inputs",
    async (change) => {
      const requests: ((value: { branch: string | null }) => void)[] = [];
      const onChange = vi.fn();
      const props = {
        projectId: "project-1",
        target: { kind: "existing-host" as const, hostId: "host-a" },
        value: { branch: { kind: "default" } },
        onChange,
      };
      const list = vi.fn(() => ({ worktrees: WORKTREES }));
      const slot = renderSlot(inputsSlot(), props, {
        services: [
          fakeService(Worktrees, {
            defaultBaseBranch: () =>
              new Promise<{ branch: string | null }>((resolve) =>
                requests.push(resolve),
              ),
            listExistingWorktrees: list,
          }),
        ],
      });
      expect(slot.getByRole("combobox").textContent).toContain(
        "Branch from:default",
      );
      const Component = inputsSlot().component;
      slot.rerender(
        <Component
          {...props}
          projectId={change === "project" ? "project-2" : props.projectId}
          target={{
            kind: "existing-host",
            hostId: change === "machine" ? "host-b" : "host-a",
          }}
        />,
      );
      await waitFor(() => expect(requests).toHaveLength(2));
      await act(async () => requests[1]!({ branch: "origin/main" }));
      expect(slot.getByRole("combobox").textContent).toContain(
        "Branch from:origin/main",
      );
      await act(async () => requests[0]!({ branch: "old-branch" }));
      expect(slot.getByRole("combobox").textContent).toContain(
        "Branch from:origin/main",
      );
      expect(onChange).not.toHaveBeenCalled();
      expect(list).not.toHaveBeenCalled();
    },
  );
});

describe("warm worktree hint", () => {
  it("counts this machine's warm worktrees on the default branch", async () => {
    const { slot } = render(
      { branch: { kind: "default" } },
      vi.fn(),
      WORKTREES,
      () => warmPoolStatus(2, 1),
    );
    await openPicker(slot);
    const defaultRow = await slot.findByRole("button", {
      name: "Default branch 1 warm",
    });
    expect(defaultRow.getAttribute("title")).toContain("1 warm worktree ready");
  });

  it("updates the count while the picker is open", async () => {
    let ready = 1;
    const { slot, service } = render(
      { branch: { kind: "default" } },
      vi.fn(),
      WORKTREES,
      () => warmPoolStatus(2, ready),
    );
    await openPicker(slot);
    await slot.findByRole("button", { name: "Default branch 1 warm" });
    ready = 2;
    await act(async () => {
      service.refresh("warmPoolStatus", {});
      await slot.settled();
    });
    await slot.findByRole("button", { name: "Default branch 2 warm" });
  });

  it("leaves the default branch unmarked when warm pool status is unavailable", async () => {
    const warmPool = vi.fn(() => {
      throw new Error("plugin server unavailable");
    });
    const { slot } = render(
      { branch: { kind: "default" } },
      vi.fn(),
      WORKTREES,
      warmPool,
    );
    await openPicker(slot);
    await waitFor(() => expect(warmPool).toHaveBeenCalled());
    await act(async () => undefined);
    expect(slot.getByRole("button", { name: "Default branch" })).toBeTruthy();
    expect(
      slot.getByRole("button", { name: "Worktree settings" }),
    ).toBeTruthy();
  });
});
