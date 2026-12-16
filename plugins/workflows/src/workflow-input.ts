import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  resolveWorkflowSource,
  type ResolvedWorkflowSource,
  type WorkflowSourceContext,
  type WorkflowSourceResolverDependencies,
  type WorkflowSourceInput,
} from "./source-resolution.js";
import {
  validateWorkflowSource,
  type WorkflowValidationSummary,
  type WorkflowCatalogDependencies,
} from "./workflow-validation.js";

interface PreparedWorkflowSource extends ResolvedWorkflowSource {
  validation: WorkflowValidationSummary;
}

export type PrepareWorkflow = (
  context: WorkflowSourceContext,
  input: WorkflowSourceInput,
) => Promise<PreparedWorkflowSource>;
export interface ProviderReads {
  list(input: { environmentId: string }): Promise<
    Array<{
      id: string;
      available: boolean;
      capabilities: { permissionModes: string[] };
    }>
  >;
  models(input: {
    environmentId: string;
    providerId: string;
    selectedModel: string;
    signal?: AbortSignal;
  }): ReturnType<WorkflowCatalogDependencies["loadModels"]>;
}
export async function prepareWorkflowSource(
  bb: BbPluginApi,
  providers: ProviderReads,
  context: WorkflowSourceContext,
  input: WorkflowSourceInput,
): Promise<PreparedWorkflowSource> {
  return prepareFromSources(
    {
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
    },
    providers,
    context,
    input,
  );
}
export async function prepareFromSources(
  sources: WorkflowSourceResolverDependencies,
  providers: ProviderReads,
  context: WorkflowSourceContext,
  input: WorkflowSourceInput,
): Promise<PreparedWorkflowSource> {
  const resolved = await resolveWorkflowSource(input, context, sources);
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
