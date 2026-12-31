import {
  Agents,
  Background,
  Cli,
  Environments,
  Files,
  People,
  Providers,
  Storage,
  Threads,
} from "@get-bb/plugin";
import { definePlugin, type AgentToolResult } from "@get-bb/plugin/server";
import { ProviderRetry } from "@get-bb/plugins/provider-retry";
import { z } from "zod";
import { registerWorkflowCli, runAccess } from "./cli.js";
import { migrations } from "./data.js";
import { toJsonValue } from "./json-value.js";
import { followRetryDecisions } from "./retry-handoff.js";
import { createWorkflowService } from "./service.js";
import { WORKFLOW_SETTING_DESCRIPTORS } from "./settings.js";
import type { JsonValue } from "./types.js";
import { prepareWorkflowSource } from "./workflow-input.js";
import { threadRunsTag, Workflows } from "../contract.js";
import { buildWorkflowRunView } from "./ui-view.js";

const sourceInputFields = {
  script: z
    .string()
    .min(1)
    .describe(
      "Self-contained workflow script. Must begin with `export const meta = { name, description, phases }` (pure literal, no computed values) followed by the script body using agent()/parallel()/pipeline()/phase().",
    )
    .optional(),
  source: z
    .string()
    .min(1)
    .describe("Alias for `script`. Do not provide both `source` and `script`.")
    .optional(),
  scriptPath: z
    .string()
    .min(1)
    .describe(
      "Path to a workflow script file on the origin environment's host. Relative paths start at the folder root and all paths must remain inside that folder.",
    )
    .optional(),
  name: z
    .string()
    .min(1)
    .describe(
      "Name of a saved workflow from the current folder's .bb/workflows/ directory. Resolves to a self-contained script.",
    )
    .optional(),
} as const;
const freeformJson = z.unknown();

const runInputSchema = z
  .object({
    ...sourceInputFields,
    args: freeformJson
      .describe(
        "Optional input value exposed to the script as the global `args`, verbatim. Pass arrays/objects as actual JSON values, NOT as a JSON-encoded string — a stringified list breaks `args.filter`/`args.map` in the script. Use for parameterized named workflows (e.g. a research question).",
      )
      .default(null),
    resumeRunId: z
      .string()
      .min(1)
      .nullable()
      .describe(
        "Run ID of a prior BB workflow to resume from. Calls in the causally safe, longest unchanged prefix return cached results; the first edited, new, or concurrent call and everything after it run live. The prior run must be terminal and from the same project and environment.",
      )
      .default(null),
  })
  .strict();
const resultInputSchema = z
  .object({
    value: freeformJson.describe(
      "The final value matching the requested JSON Schema.",
    ),
  })
  .strict();

function jsonResult(value: unknown): AgentToolResult {
  return JSON.stringify(value, null, 2);
}

function errorResult(error: string): AgentToolResult {
  return { content: [{ type: "text", text: error }], isError: true };
}

export default definePlugin({
  inject: [
    Agents,
    Background,
    Cli,
    Environments,
    Files,
    People,
    Providers,
    Storage,
    Threads,
  ],
  optional: [ProviderRetry],
  provides: [Workflows],
  settings: WORKFLOW_SETTING_DESCRIPTORS,
  apply(ctx) {
    const { agents, environments, files, pluginId, providers, threads } = ctx;
    const sources = { environments, files, providers, threads };
    const db = ctx.storage.sqlite();
    ctx.storage.migrate(db, migrations);
    const service = createWorkflowService(
      {
        ...sources,
        log: ctx.log,
        pluginId,
        readDecision: followRetryDecisions(ctx),
        refresh(threadId) {
          published.refreshTags([threadRunsTag(threadId)]);
        },
      },
      db,
      ctx.settings,
    );
    const access = runAccess(ctx.people, service);
    registerWorkflowCli(ctx.cli, sources, service, access);

    function workflowForThread(threadId: string, runId: string | null) {
      const run =
        runId === null
          ? service.inspectLatestForThread(threadId)
          : service.inspect(runId);
      if (run === null) return null;
      if (run.originThreadId !== threadId) {
        throw new Error("This workflow run is not available in this thread");
      }
      return run;
    }

    const published = ctx.provide(Workflows, {
      active: (threadId) => ({
        runs: service
          .inspectActiveForThread(threadId)
          .map(buildWorkflowRunView),
      }),
      view(threadId, { runId }) {
        const run = workflowForThread(threadId, runId);
        return { run: run === null ? null : buildWorkflowRunView(run) };
      },
      async stop(threadId, { runId }) {
        const run = workflowForThread(threadId, runId);
        if (run === null) throw new Error(`Unknown workflow run ${runId}`);
        const stopped = await service.stop(run.id);
        const latest = workflowForThread(threadId, run.id);
        if (latest === null) throw new Error(`Unknown workflow run ${runId}`);
        return { stopped, run: buildWorkflowRunView(latest) };
      },
    });

    agents.tool({
      name: "bb_workflow_run",
      alwaysListed: true,
      access: "everyone",
      presentation: {
        label: { pending: "Starting workflow", completed: "Started workflow" },
        icon: { glyph: "Workflow" },
      },
      description:
        "Execute a workflow script that orchestrates multiple subagents deterministically. Workflows run in the background — this tool returns immediately with a run ID and a `previewDirective`. After a successful call, emit that directive exactly once on its own line (not in a code fence) so BB renders live progress in chat. A completion notification is sent to the origin thread. Use `bb workflows status <run-id>` for a compact summary. For detailed history, redirect a bounded JSONL page from `bb workflows history <run-id> --cursor <call-index> --limit <1-100>` into a file on a selected machine (hostless threads have no `$BB_THREAD_STORAGE`), then inspect the file with normal filesystem tools.",
      input: runInputSchema,
      async execute(input, ctx) {
        try {
          const prepared = await prepareWorkflowSource(sources, ctx, input);
          await access.require("viewer", input.resumeRunId);
          const run = await service.start({
            projectId: ctx.projectId,
            originThreadId: ctx.threadId,
            source: prepared.source,
            args: toJsonValue(input.args, "args"),
            resumedFromRunId: input.resumeRunId,
          });
          const previewDirective = `::workflow-preview{run="${run.id}"}`;
          return jsonResult({
            runId: run.id,
            status: run.status,
            name: run.name,
            previewDirective,
          });
        } catch (error) {
          return errorResult(
            error instanceof Error ? error.message : String(error),
          );
        }
      },
    });

    agents.tool({
      name: "bb_workflow_result",
      alwaysListed: true,
      access: "everyone",
      presentation: {
        label: {
          pending: "Returning structured result",
          completed: "Returned structured result",
        },
        icon: { glyph: "Workflow" },
        suppress: true,
      },
      description:
        'Use this tool to return your final response in the requested structured format. You MUST call this tool exactly once at the end of your response with {"value": ...} to provide the structured output.',
      input: resultInputSchema,
      async execute({ value }, ctx) {
        let parsed: JsonValue;
        try {
          parsed = toJsonValue(value, "value");
        } catch (error) {
          return errorResult(
            error instanceof Error ? error.message : String(error),
          );
        }
        const result = await service.submitStructuredResult(
          ctx.threadId,
          parsed,
        );
        if (result.ok) return jsonResult({ accepted: true });
        return errorResult(result.error);
      },
    });

    ctx.on("agents/configure", (context) => {
      const worker = service.agentConfiguration(context.thread.id);
      if (worker !== null) {
        return {
          tools:
            worker.terminal || worker.resultParameters === null
              ? []
              : [
                  {
                    name: "bb_workflow_result",
                    parameters: worker.resultParameters,
                  },
                ],
          skills: [],
          ...(worker.instructions === null
            ? {}
            : { instructions: worker.instructions }),
        };
      }
      if (context.origin.pluginId === pluginId) {
        return {
          tools: ["bb_workflow_result"],
          skills: [],
          instructions:
            "You are starting as a BB workflow worker. Follow the workflow prompt. Your final text IS the return value, not a human-facing message. If the prompt requests structured output, call bb_workflow_result exactly once at the end of your response.",
        };
      }
      return {
        tools: ["bb_workflow_run"],
        skills: ["workflows"],
        instructions:
          "When bb_workflow_run succeeds, copy its previewDirective into your response exactly once as a standalone line. Do not wrap it in backticks or a code fence, and do not invent or edit the run ID. The directive renders live workflow progress in BB chat. `bb workflows status <run-id>` returns a compact summary. For detailed history, redirect `bb workflows history <run-id> --cursor <call-index> --limit <1-100>` into a file on a selected machine (hostless threads have no `$BB_THREAD_STORAGE`), then inspect that JSONL file with normal filesystem tools. Use each page record's `nextCursor` to continue.",
      };
    });

    ctx.on("threads/settled", async (event) => {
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
  },
});
