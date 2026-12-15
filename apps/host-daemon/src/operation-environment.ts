import { sanitizeInheritedChildProcessEnv } from "@bb/process-utils";
import type { HostDaemonContributedEnvEntry } from "@bb/host-daemon-contract";
import { resolveHostContributedEnvEntryValue } from "./git-system-config.js";

export interface OperationEnvironmentOptions {
  dataDir: string;
  inherited?: boolean;
}

export function operationEnvironment(
  entries: readonly HostDaemonContributedEnvEntry[],
  base: NodeJS.ProcessEnv,
  options: OperationEnvironmentOptions,
): NodeJS.ProcessEnv {
  const env = options.inherited
    ? sanitizeInheritedChildProcessEnv({ env: base })
    : { ...base };
  for (const entry of entries) {
    const value = resolveHostContributedEnvEntryValue(entry, {
      dataDir: options.dataDir,
      baseEnv: base,
    });
    if (typeof value === "string") env[entry.name] = value;
    else {
      if (!base.BB_SERVER_URL)
        throw new Error("Host environment requires BB_SERVER_URL");
      env[entry.name] = `${base.BB_SERVER_URL}${value.serverPath}`;
    }
  }
  return env;
}
