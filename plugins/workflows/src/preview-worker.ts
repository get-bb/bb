import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Db } from "./data.js";
import type { WorkflowSettings } from "./settings.js";
import { readRetryHandoff, type ReadDecision } from "./retry-handoff.js";
import { prepareWorkflowSource, type ProviderReads } from "./workflow-input.js";
import { createWorkflowWorker } from "./service.js";

export function createWorkflowService(
  {
    legacy: bb,
    pluginId,
    providers,
    readDecision,
    refresh,
  }: {
    legacy: BbPluginApi;
    pluginId: string;
    providers: ProviderReads;
    readDecision: ReadDecision;
    refresh(threadId: string): void;
  },
  db: Db,
  settings?: WorkflowSettings,
) {
  const threads = () => bb.sdk.threads;
  return createWorkflowWorker(
    {
      log: bb.log,
      providers,
      refresh,
      readHandoff: (input) => readRetryHandoff(bb, readDecision, input),
      prepare: (context, input) =>
        prepareWorkflowSource(bb, providers, context, input),
      threads: {
        origin: (threadId) => threads().get({ threadId }),
        defaults: (threadId) => threads().defaultExecutionOptions({ threadId }),
        lifecycle: (threadId) => threads().get({ threadId }),
        listOwned: (page) =>
          threads().list({
            originPluginId: pluginId,
            includeHidden: true,
            archived: false,
            ...page,
          }),
        metadata: (threadId) => threads().getPluginMetadata({ threadId }),
        spawnChild: (
          lifecycleOwnerThreadId,
          { environmentId, metadata, ...fields },
        ) =>
          threads().spawn({
            ...fields,
            lifecycleOwnerThreadId,
            pluginMetadata: metadata,
            environment: { type: "reuse", environmentId },
            visibility: "hidden",
          }),
        output: (threadId) => threads().output({ threadId }),
        send: (threadId, { mode, text, visibility }) =>
          threads().send({
            threadId,
            mode,
            input: [
              {
                type: "text",
                text,
                mentions: [],
                ...(visibility === undefined ? {} : { visibility }),
              },
            ],
          }),
        stop: (threadId) => threads().stop({ threadId }),
        archive: (threadId) => threads().archive({ threadId }),
      },
    },
    db,
    settings,
  );
}
