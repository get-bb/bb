import type { ExperimentalProviderModelPickerRouting } from "@get-bb/plugin-sdk";
import type { ProviderRouting } from "@/hooks/thread-creation-options/selection-state";

export interface ResolvedPluginExecutionRouting {
  key: string;
  routing: ProviderRouting;
}

export function resolvePluginExecutionRouting(
  routing: ExperimentalProviderModelPickerRouting | undefined,
): ResolvedPluginExecutionRouting {
  if (routing?.kind === "host") {
    return {
      key: `host:${routing.hostId}`,
      routing: { query: { hostId: routing.hostId }, newMachine: false },
    };
  }
  if (routing?.kind === "environment") {
    return {
      key: `environment:${routing.environmentId}`,
      routing: {
        query: { environmentId: routing.environmentId },
        newMachine: false,
      },
    };
  }
  if (routing?.kind === "project") {
    return {
      key: `project:${routing.projectId}`,
      routing: { query: { projectId: routing.projectId }, newMachine: false },
    };
  }
  return { key: "primary", routing: { query: {}, newMachine: false } };
}
