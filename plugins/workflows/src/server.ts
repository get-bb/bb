import { definePlugin, type Context } from "@get-bb/plugin-sdk/next";
import { registerWorkflowCli } from "./cli.js";
import { migrations } from "./data.js";
import { followRetryDecisions, type ReadDecision } from "./retry-handoff.js";
import { createWorkflowService } from "./preview-worker.js";
import {
  DEFAULT_WORKFLOW_SETTINGS,
  registerWorkflowSettings,
} from "./settings.js";
import { prepareWorkflowSource } from "./workflow-input.js";
import { workflows } from "./ui-contract.js";
import { workflowViews } from "./ui-view.js";
import { workflowTools, workflowSelection } from "./tools.js";

const inject = [
  "providers",
  "storage",
  "background",
  "agent/configure",
  "legacy",
] as const;
const provides = { workflows };
export default workflowPlugin();
export function workflowPlugin(read?: ReadDecision) {
  return definePlugin({ inject, provides, apply: (ctx) => plugin(ctx, read) });
}
async function plugin(
  ctx: Context<typeof inject, typeof provides>,
  read?: ReadDecision,
) {
  const { legacy: bb, providers, pluginId } = ctx;
  const settings = registerWorkflowSettings(bb);
  const db = ctx.storage.database();
  ctx.storage.migrate(db, migrations);
  let initialSettings = DEFAULT_WORKFLOW_SETTINGS;
  try {
    initialSettings = await settings.get();
  } catch (error) {
    bb.status.needsConfiguration(
      `Workflow settings are invalid; defaults are active until the settings are corrected: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const service = createWorkflowService(
    {
      legacy: bb,
      providers,
      pluginId,
      readDecision: read ?? followRetryDecisions(ctx),
      refresh(threadId) {
        if (!ctx.signal.aborted) publication.refresh("active", { threadId });
      },
    },
    db,
    initialSettings,
  );
  settings.onChange(
    (next) => service.updateSettings(next),
    (error) =>
      bb.status.needsConfiguration(
        `Workflow settings are invalid; the last valid values remain active: ${error.message}`,
      ),
  );
  registerWorkflowCli(bb, providers, service);

  const views = workflowViews(service);
  const publication = ctx.provide("workflows", {
    active: {
      async read({ threadId }) {
        return views.active(threadId);
      },
    },
    view: {
      async read({ threadId, runId }) {
        return views.view(threadId, { runId });
      },
    },
    stop: ({ threadId, runId }) => views.stop(threadId, { runId }),
  });

  const { runTool, resultTool } = workflowTools(service, (context, input) =>
    prepareWorkflowSource(bb, providers, context, input),
  );
  bb.agents.registerTool(runTool);
  bb.agents.registerTool(resultTool);
  ctx.on("agent/configure", (context) =>
    workflowSelection(service, pluginId, context),
  );

  ctx.on("thread/settled", async (event) => {
    const threadId = event.thread.id;
    switch (event.outcome) {
      case "completed":
        service.onThreadIdle(threadId, event.lastAssistantText);
        return;
      case "failed":
        service.onThreadFailed(threadId, event.error);
        return;
      case "cancelled":
        if (event.entry.originPluginId === pluginId) {
          service.onWorkerMessageCancelled(threadId);
        }
        return;
      case "archived":
        service.onThreadArchived(threadId);
        await service.onOriginUnavailable(threadId);
        return;
      case "deleted":
        service.onThreadDeleted(threadId);
        await service.onOriginUnavailable(threadId);
        return;
    }
  });

  ctx.background.service("workflow-worker", ({ signal }) =>
    service.runWorker(signal),
  );
}
