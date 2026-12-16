import { definePlugin } from "@get-bb/plugin-sdk/next";
import { useMemo } from "react";
import {
  composerCustomization,
  tab,
  messageDirective,
} from "@get-bb/plugin-sdk/next/app";
import { createContextHook } from "@get-bb/plugin-sdk/next/react";
import {
  experimental_useAppPanel,
  useBbNavigate,
  useComposer,
  type PluginMessageDirectiveProps,
  type ExperimentalThreadActionTabProps,
} from "@get-bb/plugin-sdk/app";

import { workflows, type WorkflowRunView } from "./ui-contract.js";
import {
  WorkflowBanner,
  WorkflowCard,
  WorkflowPanel,
  WORKFLOW_PANEL_ACTION_ID,
  type WorkflowClient,
} from "./surfaces.js";
export {
  EmptyOrError,
  LoadingPreview,
  WorkflowRunPanelState,
} from "./surfaces.js";

function useRuns() {
  const { workflows } = useEntry();
  return useMemo<WorkflowClient>(
    () => ({
      active: (threadId) => workflows.active({ threadId }),
      view: (threadId, { runId }) => workflows.view({ threadId, runId }),
      stop: (threadId, { runId }) => workflows.stop({ threadId, runId }),
    }),
    [workflows],
  );
}
function useOpenRun() {
  const panel = experimental_useAppPanel();
  return (run: WorkflowRunView) => {
    panel.openTab({
      tab: {
        id: WORKFLOW_PANEL_ACTION_ID,
        context: { kind: "thread" },
        availability: "action",
      },
      title: run.name,
      params: { runId: run.id },
    });
  };
}
function WorkflowStatusBanner() {
  const { scope } = useComposer();
  const runs = useRuns();
  const openRun = useOpenRun();
  return scope.kind === "thread" ? (
    <WorkflowBanner
      key={scope.threadId}
      threadId={scope.threadId}
      workflows={runs}
      openRun={openRun}
    />
  ) : null;
}
function WorkflowPreviewDirective({
  attributes,
  source,
  message,
}: PluginMessageDirectiveProps) {
  const navigate = useBbNavigate();
  return (
    <WorkflowCard
      attributes={attributes}
      source={source}
      threadId={message.threadId}
      workflows={useRuns()}
      openRun={useOpenRun()}
      toThread={(id) => navigate.toThread(id)}
    />
  );
}
function WorkflowRunPanel({
  threadId,
  params,
}: ExperimentalThreadActionTabProps) {
  const navigate = useBbNavigate();
  return (
    <WorkflowPanel
      threadId={threadId}
      params={params}
      workflows={useRuns()}
      toThread={(id) => navigate.toThread(id)}
    />
  );
}

const entry = definePlugin({
  runtime: "app",
  inject: ["slots", workflows],
  apply(ctx) {
    ctx.slots.register(composerCustomization, {
      id: "workflow-status",
      scopes: ["thread"],
      banners: [
        { id: "active-runs", chrome: "bare", component: WorkflowStatusBanner },
      ],
    });
    ctx.slots.register(messageDirective, {
      id: "workflow-preview",
      component: WorkflowPreviewDirective,
    });
    ctx.slots.register(tab, {
      context: { kind: "thread" },
      availability: "action",
      id: WORKFLOW_PANEL_ACTION_ID,
      title: "Workflow run",
      icon: "Workflow",
      component: WorkflowRunPanel,
      layout: "flush",
    });
  },
});
const useEntry = createContextHook<typeof entry>();
export default entry;
