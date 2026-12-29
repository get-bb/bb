// @vitest-environment jsdom
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComponentType } from "react";
import {
  loadPluginApp,
  renderSlot,
  type LoadedApp,
  type RenderSlotOptions,
} from "@get-bb/plugin/bb-only/testing/app";
import { definePlugin } from "@get-bb/plugin/server";
import { createFakePluginHost } from "@get-bb/plugin/bb-only/testing";
import { startPlugin } from "@get-bb/plugin/bb-only/testing";
import { threadRunsTag, Workflows, type WorkflowRunView } from "../contract.js";

async function refreshTags(threadId: string): Promise<string[]> {
  const { bb, harness } = createFakePluginHost({ pluginId: "workflows" });
  const unused = () => {
    throw new Error("This provider only refreshes");
  };
  await startPlugin(
    definePlugin({
      provides: [Workflows],
      apply(ctx) {
        const provided = ctx.provide(Workflows, {
          active: unused,
          view: unused,
          stop: unused,
        });
        ctx.effect(() => {
          provided.refreshTags([threadRunsTag(threadId)]);
        });
      },
    }),
    { bb },
  );
  const tags = harness.experimental_rpcInvalidations.flatMap(
    (tags) => tags ?? [],
  );
  await harness.dispose();
  return tags;
}

async function mount<Props extends object>(
  select: (app: LoadedApp) => { component: ComponentType<Props> },
  props: NoInfer<Props>,
  {
    rpc,
    ...options
  }: Omit<RenderSlotOptions, "rpc"> & {
    rpc: Record<string, (input: unknown) => unknown>;
  },
) {
  const calls: { method: string; input: unknown }[] = [];
  let invalidate: (tags: readonly string[]) => void = () => {};
  const app = await loadPluginApp(() => import("./app"), {
    pluginId: "workflows",
    remote: {
      signal: new AbortController().signal,
      async call(id, method, input) {
        expect(id).toBe("workflows");
        calls.push({ method, input });
        const handler = rpc[method];
        if (!handler) throw Error("Unexpected method " + method);
        return handler(input);
      },
      onInvalidate(_id, notify) {
        invalidate = notify;
        return () => {
          invalidate = () => {};
        };
      },
    },
  });
  const registration = select(app);
  return {
    ...renderSlot(registration, props, options),
    Component: registration.component,
    calls,
    refresh: async (threadId: string) => {
      const tags = await refreshTags(threadId);
      await act(async () => invalidate(tags));
    },
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const message = {
  id: "msg_1",
  threadId: "thr_origin",
  turnId: "turn_1",
  projectId: "proj_1",
};

const run: WorkflowRunView = {
  id: "wfr_11111111-1111-4111-8111-111111111111",
  name: "Review the release",
  description: "Run independent checks before shipping.",
  status: "running",
  currentPhase: "Review",
  phases: [
    {
      title: "Discover",
      detail: "Inspect the changed surface.",
      calls: [
        {
          id: "wfc_1",
          index: 0,
          label: "Inspect implementation",
          phase: "Discover",
          status: "succeeded",
          provider: "codex",
          model: "gpt-5.6",
          reasoningLevel: "medium",
          cached: false,
          childThreadId: "thr_worker_1",
          providerRetryAttempts: 0,
          repairAttempts: 0,
          error: null,
          createdAt: 1_000,
          startedAt: 1_100,
          finishedAt: 2_100,
        },
      ],
    },
    {
      title: "Review",
      detail: "Challenge the combined result.",
      calls: [
        {
          id: "wfc_2",
          index: 1,
          label: "Adversarial review",
          phase: "Review",
          status: "running",
          provider: "claude",
          model: "claude-opus-4-6",
          reasoningLevel: "high",
          cached: false,
          childThreadId: "thr_worker_2",
          providerRetryAttempts: 0,
          repairAttempts: 0,
          error: null,
          createdAt: 2_200,
          startedAt: 2_300,
          finishedAt: null,
        },
      ],
    },
  ],
  unphasedCalls: [],
  resultAvailable: false,
  error: null,
  createdAt: 900,
  startedAt: 1_000,
  finishedAt: null,
};

describe("workflow composer banner", () => {
  const banner = (app: LoadedApp) =>
    app.composerCustomizations[0]!.banners![0]!;

  it("re-collapses the stack after every run finishes and new runs start", async () => {
    const runs = [1, 2].map((index) => ({
      ...run,
      id: `wfr_${index}1111111-1111-4111-8111-111111111111`,
      name: `Build ${index}`,
    }));
    let current: WorkflowRunView[] = runs;
    const slot = await mount(
      banner,
      {},
      {
        composer: {
          scope: {
            kind: "thread",
            threadId: "thr_scope",
            projectId: "proj_test",
            environmentId: null,
          },
        },
        rpc: { "svc.workflows.active": () => ({ runs: current }) },
      },
    );

    fireEvent.click(
      await slot.findByRole("button", {
        name: "2 workflows running. Show all",
      }),
    );
    expect(
      slot.getByRole("button", { name: "Collapse 2 workflows" }),
    ).toBeTruthy();

    current = [];
    await slot.refresh("thr_scope");
    await waitFor(() =>
      expect(
        slot.queryByRole("button", { name: "Collapse 2 workflows" }),
      ).toBeNull(),
    );

    current = runs;
    await slot.refresh("thr_scope");
    expect(
      await slot.findByRole("button", {
        name: "2 workflows running. Show all",
      }),
    ).toBeTruthy();
  });

  it("preserves each run's expansion state across refreshes", async () => {
    let reads = 0;
    const slot = await mount(
      banner,
      {},
      {
        composer: {
          scope: {
            kind: "thread",
            threadId: "thr_scope",
            projectId: "proj_test",
            environmentId: null,
          },
        },
        rpc: {
          "svc.workflows.active": () => {
            reads += 1;
            return {
              runs: [
                { ...run, currentPhase: reads > 1 ? "Discover" : "Review" },
              ],
            };
          },
        },
      },
    );

    const toggle = await slot.findByRole("button", {
      name: "Workflow: Review the release",
    });
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    await slot.refresh("thr_scope");
    expect(reads).toBe(2);
    expect(toggle.isConnected).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });

  it("refreshes only for its own thread's runs and keeps runs through a failed refresh", async () => {
    let runs: WorkflowRunView[] = [];
    let failing = false;
    const slot = await mount(
      banner,
      {},
      {
        composer: {
          scope: {
            kind: "thread",
            threadId: "thr_idle",
            projectId: "proj_test",
            environmentId: null,
          },
        },
        rpc: {
          "svc.workflows.active": () => {
            if (failing) throw new Error("outage");
            return { runs };
          },
        },
      },
    );

    await waitFor(() => expect(slot.calls).toHaveLength(1));
    await slot.refresh("thr_other");
    expect(slot.calls).toHaveLength(1);

    runs = [run];
    await slot.refresh("thr_idle");
    expect(await slot.findByText("Review the release")).toBeTruthy();
    expect(slot.calls).toHaveLength(2);

    failing = true;
    await slot.refresh("thr_idle");
    await waitFor(() => expect(slot.calls).toHaveLength(3));
    expect(slot.getByText("Review the release")).toBeTruthy();

    failing = false;
    runs = [];
    await slot.refresh("thr_idle");
    await waitFor(() =>
      expect(slot.queryByText("Review the release")).toBeNull(),
    );
  });

  it("opens the run in the workflow side panel without stopping it", async () => {
    const openTab = vi.fn(() => true);
    const slot = await mount(
      banner,
      {},
      {
        composer: {
          scope: {
            kind: "thread",
            threadId: "thr_scope",
            projectId: "proj_test",
            environmentId: null,
          },
        },
        experimental_panel: { openTab },
        rpc: {
          "svc.workflows.active": () => ({ runs: [run] }),
        },
      },
    );

    fireEvent.click(
      await slot.findByRole("button", {
        name: /open workflow review.*in side panel/i,
      }),
    );
    expect(openTab).toHaveBeenCalledWith({
      tab: {
        id: "workflow-run",
        context: { kind: "thread" },
        availability: "action",
      },
      title: "Review the release",
      params: { runId: run.id },
    });
    expect(
      slot.calls.some((call) => call.method === "svc.workflows.stop"),
    ).toBe(false);
  });
});

describe("workflow-preview directive", () => {
  it("rejects untrusted attributes before reading a run", async () => {
    const slot = await mount(
      (app) => app.messageDirectives[0]!,
      {
        attributes: { run: run.id, surprise: "true" },
        source: `::workflow-preview{run="${run.id}" surprise="true"}`,
        message,
        openWorkspaceFile: null,
      },
      { rpc: {} },
    );

    expect((await slot.findByRole("alert")).textContent).toMatch(
      /requires exactly one valid run attribute/i,
    );
    expect(slot.calls).toEqual([]);
  });

  it("opens actionable worker rows and leaves rows without a child thread inert", async () => {
    const runWithInertWorker: WorkflowRunView = {
      ...run,
      phases: run.phases.map((phase) => ({
        ...phase,
        calls: phase.calls.map((call) =>
          call.id === "wfc_1" ? { ...call, childThreadId: null } : call,
        ),
      })),
    };
    const slot = await mount(
      (app) => app.messageDirectives[0]!,
      {
        attributes: { run: run.id },
        source: `::workflow-preview{run="${run.id}"}`,
        message,
        openWorkspaceFile: null,
      },
      { rpc: { "svc.workflows.view": () => ({ run: runWithInertWorker }) } },
    );

    await slot.findByText("Adversarial review");
    fireEvent.click(slot.getByRole("button", { name: /adversarial review/i }));
    expect(slot.navigateCalls).toContainEqual({
      method: "toThread",
      threadId: "thr_worker_2",
    });

    fireEvent.click(slot.getByRole("button", { name: /Discover1\/1/ }));
    const inertWorker = slot.getByText("Inspect implementation").parentElement;
    expect(inertWorker?.tagName).toBe("DIV");
  });

  it("keeps workers outside declared phases visible", async () => {
    const unphasedRun: WorkflowRunView = {
      ...run,
      currentPhase: null,
      phases: run.phases.map((phase) => ({
        ...phase,
        calls: phase.calls.map((call) => ({
          ...call,
          status: "succeeded" as const,
          finishedAt: 3_000,
        })),
      })),
      unphasedCalls: [
        {
          ...run.phases[0]!.calls[0]!,
          id: "wfc_other",
          label: "Unphased verification",
          phase: null,
          status: "running",
          finishedAt: null,
        },
      ],
    };
    const slot = await mount(
      (app) => app.messageDirectives[0]!,
      {
        attributes: { run: run.id },
        source: `::workflow-preview{run="${run.id}"}`,
        message,
        openWorkspaceFile: null,
      },
      { rpc: { "svc.workflows.view": () => ({ run: unphasedRun }) } },
    );

    await slot.findByText("Other work");
    expect(slot.getByText("Unphased verification")).toBeTruthy();
  });

  it("recovers from initial and refresh failures without promising retries", async () => {
    let attempt = 0;
    const terminalRun: WorkflowRunView = {
      ...run,
      status: "succeeded",
      phases: run.phases.map((phase) => ({
        ...phase,
        calls: phase.calls.map((call) => ({
          ...call,
          status: "succeeded" as const,
          finishedAt: 4_000,
        })),
      })),
      finishedAt: 4_000,
    };
    const slot = await mount(
      (app) => app.messageDirectives[0]!,
      {
        attributes: { run: run.id },
        source: `::workflow-preview{run="${run.id}"}`,
        message,
        openWorkspaceFile: null,
      },
      {
        rpc: {
          "svc.workflows.view": () => {
            attempt += 1;
            if (attempt === 1) throw new Error("initial outage");
            if (attempt === 3) throw new Error("refresh outage");
            return { run: attempt === 2 ? run : terminalRun };
          },
        },
      },
    );

    expect((await slot.findByRole("alert")).textContent).toMatch(
      /initial outage/i,
    );

    await slot.refresh("thr_origin");
    expect(await slot.findByText("Review the release")).toBeTruthy();
    expect(slot.queryByText("Complete")).toBeNull();

    await slot.refresh("thr_origin");
    expect((await slot.findByRole("status")).textContent).toBe(
      "Could not refresh: refresh outage.",
    );
    expect(slot.getByText("Review the release")).toBeTruthy();

    await slot.refresh("thr_origin");
    expect(await slot.findByText("Complete")).toBeTruthy();
    expect(slot.queryByRole("status")).toBeNull();
    expect(attempt).toBe(4);
  });

  it("replaces a loaded missing run with a later read error", async () => {
    let failing = false;
    const slot = await mount(
      (app) => app.messageDirectives[0]!,
      {
        attributes: { run: run.id },
        source: `::workflow-preview{run="${run.id}"}`,
        message,
        openWorkspaceFile: null,
      },
      {
        rpc: {
          "svc.workflows.view": () => {
            if (failing) throw new Error("server unavailable");
            return { run: null };
          },
        },
      },
    );

    expect((await slot.findByRole("alert")).textContent).toBe(
      "Workflow run not found.",
    );
    failing = true;
    await slot.refresh("thr_origin");
    await waitFor(() =>
      expect(slot.getByRole("alert").textContent).toBe("server unavailable"),
    );
  });
});

describe("workflow thread panel", () => {
  it("opens worker threads and stops an active run through the workflow service", async () => {
    let stopped = false;
    const slot = await mount(
      (app) => app.threadPanelActions[0]!,
      { threadId: "thr_origin", environment: null, params: { runId: run.id } },
      {
        rpc: {
          "svc.workflows.view": () => ({
            run: stopped ? { ...run, status: "cancelled" as const } : run,
          }),
          "svc.workflows.stop": (input) => {
            expect(input).toEqual({
              id: "thr_origin",
              input: { runId: run.id },
            });
            stopped = true;
            return {
              stopped: true,
              run: { ...run, status: "cancelled" as const },
            };
          },
        },
      },
    );

    await slot.findByText("Run independent checks before shipping.");
    const scrollArea = slot.container.querySelector(
      '[data-detail-scroll-area="workflow-panel"]',
    );
    expect(scrollArea?.className).toContain("p-4");
    expect(scrollArea?.parentElement?.className).toContain("bg-border");
    expect(slot.queryByText("Inspect implementation")).toBeNull();
    expect(slot.getByText("Adversarial review")).toBeTruthy();
    fireEvent.click(slot.getByRole("button", { name: /Discover1\/1/ }));
    expect(slot.getByText("Inspect implementation")).toBeTruthy();
    fireEvent.click(slot.getByRole("button", { name: /adversarial review/i }));
    expect(slot.navigateCalls).toContainEqual({
      method: "toThread",
      threadId: "thr_worker_2",
    });

    const button = slot.getByRole("button", { name: "Stop workflow" });
    fireEvent.click(button);
    fireEvent.click(button);
    await slot.findByText("Cancelled");
    expect(slot.calls.map((call) => call.method)).toEqual([
      "svc.workflows.view",
      "svc.workflows.stop",
    ]);
  });

  it("drops the last good run when the same panel changes threads during an outage", async () => {
    const props = {
      threadId: "thr_origin",
      environment: null,
      params: { runId: run.id },
    };
    let attempts = 0;
    const slot = await mount((app) => app.threadPanelActions[0]!, props, {
      rpc: {
        "svc.workflows.view": () => {
          attempts++;
          if (attempts === 2) throw new Error("new thread unavailable");
          return { run: attempts === 1 ? run : null };
        },
      },
    });
    await slot.findByText("Review the release");
    slot.rerender(<slot.Component {...props} threadId="thr_other" />);
    expect(slot.queryByText("Review the release")).toBeNull();
    expect((await slot.findByRole("alert")).textContent).toMatch(
      /new thread unavailable/,
    );
    await slot.refresh("thr_other");
    await slot.findByText("No workflow runs were found for this thread.");
    await slot.refresh("thr_origin");
    expect(slot.calls.map(({ input }) => input)).toEqual([
      { id: props.threadId, input: { runId: run.id } },
      { id: "thr_other", input: { runId: run.id } },
      { id: "thr_other", input: { runId: run.id } },
    ]);
    expect(slot.queryByText("Review the release")).toBeNull();
  });

  it("rejects restored panel params with unknown fields", async () => {
    const slot = await mount(
      (app) => app.threadPanelActions[0]!,
      {
        threadId: "thr_origin",
        environment: null,
        params: { runId: run.id, unexpected: true },
      },
      { rpc: {} },
    );

    expect((await slot.findByRole("alert")).textContent).toMatch(
      /invalid run parameters/i,
    );
    expect(slot.getByRole("alert").parentElement?.className).toContain("p-4");
    expect(slot.calls).toEqual([]);
  });
});
