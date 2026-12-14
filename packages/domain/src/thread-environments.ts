export interface ThreadEnvironmentSource {
  environmentId: string | null;
  workEnvironmentIds: readonly string[];
}

const NO_ENVIRONMENT_IDS: readonly string[] = [];

export function threadEnvironmentIds(
  thread: ThreadEnvironmentSource | null | undefined,
): readonly string[] {
  if (thread === null || thread === undefined) return NO_ENVIRONMENT_IDS;
  const { environmentId, workEnvironmentIds } = thread;
  if (environmentId === null) return workEnvironmentIds;
  return [
    environmentId,
    ...workEnvironmentIds.filter((id) => id !== environmentId),
  ];
}
