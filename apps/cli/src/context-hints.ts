import { t } from "./i18n/index.js";

const VALID_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;
const HOST_LOOKUP_TIMEOUT_MS = 2500;

export type ResolveContextHostId = () => Promise<string | null>;

function readContextId(name: string): string | null {
  const value = process.env[name]?.trim();
  if (value === undefined || value.length === 0) return null;
  return VALID_ID_PATTERN.test(value) ? value : null;
}

export function contextProjectId(): string | null {
  return readContextId("BB_PROJECT_ID");
}

export function contextThreadId(): string | null {
  return readContextId("BB_THREAD_ID");
}

export function contextEnvironmentId(): string | null {
  return readContextId("BB_ENVIRONMENT_ID");
}

export function createContextHostIdResolver(
  getUrl: () => string,
): ResolveContextHostId {
  return async () => {
    const environmentId = contextEnvironmentId();
    if (environmentId === null) return null;
    try {
      const { createCliBbSdk } = await import("./client.js");
      const lookup = createCliBbSdk(getUrl())
        .environments.get({ environmentId })
        .then((environment) => environment.hostId);
      const timeout = new Promise<null>((resolve) => {
        const timer = setTimeout(() => resolve(null), HOST_LOOKUP_TIMEOUT_MS);
        timer.unref();
      });
      return await Promise.race([lookup, timeout]);
    } catch {
      return null;
    }
  };
}

export function missingProjectHint(): string {
  const projectId = contextProjectId();
  return projectId === null
    ? t("hint.listProjectIds")
    : t("hint.addProject", { id: projectId });
}

export function missingThreadFlagHint(): string {
  const threadId = contextThreadId();
  return threadId === null
    ? t("hint.listThreadIds")
    : t("hint.addThread", { id: threadId });
}

export function missingEnvironmentHint(): string {
  const environmentId = contextEnvironmentId();
  return environmentId === null
    ? t("hint.listEnvironmentIds")
    : t("hint.addEnvironment", { id: environmentId });
}

export async function missingHostHint(
  flag: "--host" | "--machine",
  resolveHostId: ResolveContextHostId,
): Promise<string> {
  const hostId = await resolveHostId();
  return hostId === null
    ? t("hint.listMachineIds")
    : t("hint.threadRunsOn", { id: hostId, flag });
}

export function missingThreadIdHint(): string {
  const threadId = contextThreadId();
  return threadId === null
    ? t("hint.passThreadId")
    : t("hint.useSelf", { id: threadId });
}

export function terminalScopeHint(): string {
  const threadId = contextThreadId();
  return threadId === null
    ? t("hint.terminalScope")
    : t("hint.terminalScopeForThread", { id: threadId });
}
