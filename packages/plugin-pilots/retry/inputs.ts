import type { Context } from "@get-bb/plugin/server";
import { Threads } from "@get-bb/plugin/threads";
import { Providers } from "@get-bb/plugin/providers";
import { Files, Environments } from "@get-bb/plugin/workspace";
import {
  prepareFromSources,
  type ProviderReads,
} from "../../../plugins/workflows/src/workflow-input.js";
import type {
  WorkflowSourceInput,
  WorkflowSourceResolverDependencies,
  WorkflowSourceContext,
} from "../../../plugins/workflows/src/source-resolution.js";

export const inputServices = [Threads, Providers, Files, Environments] as const;
export function workflowInputs(
  ctx: Pick<
    Context<typeof inputServices, [], []>,
    "threads" | "providers" | "environments" | "files"
  >,
) {
  const providers: ProviderReads = {
    list: ({ environmentId }) => ctx.providers.list(environmentId),
    models: ({ providerId, environmentId, selectedModel, signal }) =>
      ctx.providers.models(
        providerId,
        { environmentId, selectedModel },
        signal,
      ),
  };
  const sources: WorkflowSourceResolverDependencies = {
    async getThreadEnvironmentId(threadId) {
      return (await ctx.threads.origin(threadId)).environmentId;
    },
    getEnvironment: (id) => ctx.environments.location(id),
    readFile: ({ hostId, ...input }) => ctx.files.read(hostId, input),
  };
  return {
    providers,
    sources,
    prepare: (context: WorkflowSourceContext, input: WorkflowSourceInput) =>
      prepareFromSources(sources, providers, context, input),
  };
}
export type WorkflowInputs = ReturnType<typeof workflowInputs>;
