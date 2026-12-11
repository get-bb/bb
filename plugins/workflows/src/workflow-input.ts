import {
  experimental_readCliTextFile,
  type BbPluginApi,
  type PluginCliContext,
} from "@get-bb/plugin-sdk";
import {
  resolveWorkflowSource,
  type ResolvedWorkflowSource,
  type WorkflowSourceContext,
  type WorkflowSourceInput,
} from "./source-resolution.js";
import {
  validateWorkflowSource,
  type WorkflowValidationSummary,
} from "./workflow-validation.js";

interface PreparedWorkflowSource extends ResolvedWorkflowSource {
  validation: WorkflowValidationSummary;
}

export async function prepareWorkflowSource(
  bb: BbPluginApi,
  context: WorkflowSourceContext,
  input: WorkflowSourceInput,
  cli?: { ctx: PluginCliContext; host: string | undefined },
): Promise<PreparedWorkflowSource> {
  let readOnInvocationHost = false;
  const resolved = await resolveWorkflowSource(input, context, {
    ...(cli === undefined
      ? {}
      : {
          async readInvocationFile(path: string) {
            readOnInvocationHost = true;
            const file = await experimental_readCliTextFile({
              sdk: bb.sdk,
              ctx: cli.ctx,
              path,
              ...(cli.host === undefined ? {} : { host: cli.host }),
            });
            return { path: file.path, content: file.content };
          },
        }),
    async getThreadEnvironmentId(threadId) {
      const thread = await bb.sdk.threads.get({ threadId });
      return thread.environmentId;
    },
    async getEnvironment(environmentId) {
      const environment = await bb.sdk.environments.get({ environmentId });
      return {
        id: environment.id,
        projectId: environment.projectId,
        hostId: environment.hostId,
        path: environment.path,
      };
    },
    readFile(input) {
      return bb.sdk.files.read(input);
    },
  });
  if (cli?.host !== undefined && !readOnInvocationHost) {
    throw new Error(
      "--host only applies to --file in a thread without a folder; in a thread with a folder, --file is read inside that folder",
    );
  }
  const validation = await validateWorkflowSource(
    resolved.source,
    resolved.environmentId,
    {
      listProviders(environmentId) {
        return bb.sdk.providers.list(
          environmentId === null ? {} : { environmentId },
        );
      },
      loadModels(environmentId, providerId, selectedModel) {
        return bb.sdk.providers.models(
          environmentId === null
            ? { projectId: context.projectId, providerId, selectedModel }
            : { environmentId, providerId, selectedModel },
        );
      },
    },
  );
  return { ...resolved, validation };
}
