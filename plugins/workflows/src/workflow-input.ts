import type {
  Client,
  Environments,
  Files,
  Providers,
  Threads,
} from "@get-bb/plugin";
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

export interface SourceServices {
  readonly environments: Client<typeof Environments>;
  readonly files: Client<typeof Files>;
  readonly providers: Client<typeof Providers>;
  readonly threads: Client<typeof Threads>;
}

export async function prepareWorkflowSource(
  { environments, files, providers, threads }: SourceServices,
  context: WorkflowSourceContext,
  input: WorkflowSourceInput,
): Promise<PreparedWorkflowSource> {
  const resolved = await resolveWorkflowSource(input, context, {
    async getThreadEnvironmentId(threadId) {
      const thread = await threads.get(threadId);
      return thread.environmentId;
    },
    async getEnvironment(environmentId) {
      const environment = await environments.get(environmentId);
      return {
        id: environment.id,
        projectId: environment.projectId,
        hostId: environment.hostId,
        path: environment.path,
      };
    },
    readFile({ hostId, ...file }) {
      return files.onHost(hostId).read(file);
    },
  });
  const validation = await validateWorkflowSource(
    resolved.source,
    resolved.environmentId,
    {
      listProviders(environmentId) {
        return providers.list({ environmentId });
      },
      loadModels(environmentId, providerId, selectedModel) {
        return providers.models({
          environmentId,
          providerId,
          selectedModel,
        });
      },
    },
  );
  return { ...resolved, validation };
}
