import { useEffect, useState } from "react";
import { PluginSlotMount } from "../src/components/plugin/PluginSlotMount";
import { collectFixturePlugin } from "../src/test/fixtures/plugin-context";
import { makePluginRegistrationSet } from "../src/test/fixtures/plugins";
import {
  setPluginSlotRegistrations,
  removePluginSlotRegistrations,
} from "../src/lib/plugin-slots";
import type { WorkflowRunView } from "../../../plugins/workflows/src/ui-contract.js";

const workflowAppModule = await import("../../../plugins/workflows/src/app.js");
const { EmptyOrError, LoadingPreview, WorkflowRunPanelState } =
  workflowAppModule;
export default { title: "plugins/Workflows/Workflow panel" };

const STATES = [
  ["Loading", null],
  ["Initial read error", "Could not load this workflow run."],
  ["No run", "No workflow runs were found for this thread."],
  ["Invalid parameters", "This workflow panel has invalid run parameters."],
] as const;

const LOADED_RUN: WorkflowRunView = {
  id: "wfr_11111111-1111-4111-8111-111111111111",
  name: "Review the release",
  description: "Run independent checks before shipping.",
  status: "succeeded",
  currentPhase: null,
  phases: [
    {
      title: "Review",
      detail: "Challenge the combined result.",
      calls: [
        {
          id: "wfc_1",
          index: 0,
          label: "Adversarial review",
          phase: "Review",
          status: "succeeded",
          provider: "codex",
          model: "gpt-5.6",
          reasoningLevel: "high",
          cached: false,
          childThreadId: "thr_worker_1",
          providerRetryAttempts: 0,
          repairAttempts: 0,
          error: null,
          createdAt: 1_700_000_000_000,
          startedAt: 1_700_000_001_000,
          finishedAt: 1_700_000_011_000,
        },
      ],
    },
  ],
  unphasedCalls: [],
  resultAvailable: true,
  error: null,
  createdAt: 1_700_000_000_000,
  startedAt: 1_700_000_001_000,
  finishedAt: 1_700_000_012_000,
};

function LoadedPanel() {
  const [panel, setPanel] =
    useState<
      ReturnType<typeof collectFixturePlugin>["threadPanelActions"][number]
    >();
  useEffect(() => {
    const owner = new AbortController();
    const { appContext, threadPanelActions } = collectFixturePlugin(
      "workflows",
      workflowAppModule.default,
      owner.signal,
      async (_id, method) => {
        if (method === "workflowRunView") return { run: LOADED_RUN };
        throw Error("Unexpected workflow method: " + method);
      },
    );
    setPluginSlotRegistrations(
      "workflows",
      makePluginRegistrationSet({ appContext, threadPanelActions }),
    );
    setPanel(threadPanelActions.find((item) => item.id === "workflow-run"));
    return () => {
      owner.abort();
      removePluginSlotRegistrations("workflows");
    };
  }, []);
  const Panel = panel?.component;
  return (
    <div className="h-72 w-full max-w-sm overflow-hidden border border-border-seam">
      {Panel ? (
        <PluginSlotMount
          pluginId="workflows"
          slotKind="threadPanelActions"
          slotId="workflow-run"
        >
          <Panel
            threadId="thr_origin"
            environment={null}
            params={{ runId: LOADED_RUN.id }}
          />
        </PluginSlotMount>
      ) : null}
    </div>
  );
}

export function PanelStates() {
  return (
    <main className="mx-auto w-full max-w-5xl p-6">
      <h1 className="text-sm font-semibold text-foreground">
        Flush workflow panel states
      </h1>
      <p className="mt-1 text-xs text-muted-foreground">
        Early and loaded content should start 16px from both panel edges.
      </p>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        {STATES.map(([label, message]) => (
          <section key={label}>
            <h2 className="mb-1 text-xs text-muted-foreground">{label}</h2>
            <div className="w-full max-w-sm overflow-hidden border border-border-seam bg-border">
              <WorkflowRunPanelState>
                {message === null ? (
                  <LoadingPreview />
                ) : (
                  <EmptyOrError>{message}</EmptyOrError>
                )}
              </WorkflowRunPanelState>
            </div>
          </section>
        ))}
        <section className="sm:col-span-2">
          <h2 className="mb-1 text-xs text-muted-foreground">Loaded</h2>
          <LoadedPanel />
        </section>
      </div>
    </main>
  );
}
