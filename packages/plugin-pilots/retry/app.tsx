import { definePlugin, useService } from "@get-bb/plugin/app";
import type { ThreadViewProps } from "@get-bb/plugin/thread-view";
import {
  WorkflowBanner,
  WorkflowCard,
  WorkflowPanel,
  WORKFLOW_PANEL_ACTION_ID,
} from "../../../plugins/workflows/src/surfaces.js";
import { WorkflowRuns, appServices } from "./runs.js";

function openRun({ openTab }: ThreadViewProps) {
  return ({ name, id }: { name: string; id: string }) =>
    openTab(WORKFLOW_PANEL_ACTION_ID, { title: name, params: { runId: id } });
}

export default definePlugin({
  ...appServices,
  apply(ctx) {
    ctx.threadsView.banner.add({
      id: "workflow-status",
      component: function RunBanner(props) {
        return (
          <WorkflowBanner
            threadId={props.threadId}
            workflows={useService(WorkflowRuns)}
            openRun={openRun(props)}
          />
        );
      },
    });
    ctx.threadsView.directive.add({
      id: "workflow-preview",
      component: function RunCard(props) {
        return (
          <WorkflowCard
            {...props}
            workflows={useService(WorkflowRuns)}
            openRun={openRun(props)}
          />
        );
      },
    });
    ctx.threadsView.actionTab.add({
      id: WORKFLOW_PANEL_ACTION_ID,
      options: { title: "Workflow run", icon: "Workflow", layout: "flush" },
      component: function RunPanel(props) {
        return (
          <WorkflowPanel {...props} workflows={useService(WorkflowRuns)} />
        );
      },
    });
  },
});
