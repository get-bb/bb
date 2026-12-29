import type { HostDaemonContributedEnvEntry } from "@bb/host-daemon-contract";
import {
  mergeHostAndProviderEnvironment,
  resolveHostEnvironment,
} from "../hosts/host-environment.js";
import { resolvePluginProviderEnv } from "../plugins/plugin-agent-contributions.js";

export interface ProviderEnvironmentScope {
  hostId: string;
  projectId: string;
  threadId: string | null;
}

export async function resolveProviderEnvironments(
  deps: Parameters<typeof resolveHostEnvironment>[0],
  args: { providerIds: readonly string[]; scope: ProviderEnvironmentScope },
): Promise<HostDaemonContributedEnvEntry[][]> {
  const { hostId, projectId, threadId } = args.scope;
  const [machine, ...providers] = await Promise.all([
    resolveHostEnvironment(deps, { hostId, projectId }),
    ...args.providerIds.map((providerId) =>
      resolvePluginProviderEnv({
        providerId,
        context: { threadId, projectId, hostId },
      }),
    ),
  ]);
  return providers.map((provider) =>
    mergeHostAndProviderEnvironment(machine, provider),
  );
}

export async function resolveProviderEnvironment(
  deps: Parameters<typeof resolveHostEnvironment>[0],
  args: { providerId: string; scope: ProviderEnvironmentScope },
): Promise<HostDaemonContributedEnvEntry[]> {
  const [environment = []] = await resolveProviderEnvironments(deps, {
    providerIds: [args.providerId],
    scope: args.scope,
  });
  return environment;
}
