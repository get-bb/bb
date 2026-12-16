import { definePlugin } from "@get-bb/plugin/server";
import { Agents } from "@get-bb/plugin/agents";
import { Background } from "@get-bb/plugin/background";
import { Cli } from "@get-bb/plugin/cli";
import { Storage } from "@get-bb/plugin/storage";
import { RetryDecisions } from "@bb/plugin-pilots/retry-api";
import { registerWorkflowCommands } from "../../../plugins/workflows/src/cli.js";
import { migrations } from "../../../plugins/workflows/src/data.js";
import { checkRetryHandoff } from "../../../plugins/workflows/src/handoff-policy.js";
import { createWorkflowWorker } from "../../../plugins/workflows/src/service.js";
import { validateWorkflowSettings } from "../../../plugins/workflows/src/settings.js";
import {
  workflowTools,
  workflowSelection,
} from "../../../plugins/workflows/src/tools.js";
import { workflowViews } from "../../../plugins/workflows/src/ui-view.js";
import { inputServices, workflowInputs } from "./inputs.js";
import { createReader } from "./reader.js";
import { WorkflowRuns } from "./runs.js";
import { settings } from "./settings.js";

export default definePlugin({
  inject: [...inputServices, Storage, Background, Cli, Agents],
  optional: [RetryDecisions],
  provides: [WorkflowRuns],
  settings,
  apply(ctx) {
    const { bind, readDecision } = createReader();
    bind(ctx);
    const { providers, prepare } = workflowInputs(ctx);
    const worker = createWorkflowWorker(
      {
        log: ctx.log,
        threads: ctx.threads,
        providers,
        prepare,
        readHandoff: (input) =>
          checkRetryHandoff(ctx.threads, readDecision, input),
        lifetime: ctx.signal,
        refresh(threadId) {
          if (ctx.signal.aborted) return;
          const id = encodeURIComponent(threadId);
          publication.refresh(`active/${id}`);
          publication.refresh(`view/${id}`);
        },
      },
      ctx.storage.sqlite(migrations),
      validateWorkflowSettings(ctx.settings),
    );
    const publication = ctx.provide(WorkflowRuns, workflowViews(worker));
    ctx.settings.onChange((next) =>
      worker.updateSettings(validateWorkflowSettings(next)),
    );
    registerWorkflowCommands(ctx.cli, prepare, worker);
    const {
      runTool: { parameters: runInput, ...runTool },
      resultTool: { parameters: resultInput, ...resultTool },
    } = workflowTools(worker, prepare);
    ctx.agents.tool({ ...runTool, input: runInput });
    ctx.agents.tool({ ...resultTool, input: resultInput });
    ctx.on("agents/configure", (context) =>
      workflowSelection(worker, ctx.pluginId, context),
    );
    ctx.on("threads/settled", async (event) => {
      const id = event.threadId;
      switch (event.outcome) {
        case "completed":
          return worker.onThreadIdle(id, event.lastAssistantText);
        case "failed":
          return worker.onThreadFailed(id, event.error);
        case "cancelled":
          if (event.originPluginId === ctx.pluginId)
            worker.onWorkerMessageCancelled(id);
          return;
        case "archived":
          worker.onThreadArchived(id);
          return worker.onOriginUnavailable(id);
        case "deleted":
          worker.onThreadDeleted(id);
          return worker.onOriginUnavailable(id);
      }
    });
    ctx.background.service("workflow-worker", (run) =>
      worker.runWorker(run.signal),
    );
  },
});
