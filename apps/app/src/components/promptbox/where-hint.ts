import type { Host, ProjectSource, ThreadListEntry } from "@bb/domain";

export interface WhereHintChoice {
  hostId: string | null;
}

export type WhereHintPick =
  | { kind: "agent-decides" }
  | { kind: "pair"; projectId: string; hostId: string }
  | { kind: "project"; projectId: string }
  | { kind: "machine"; hostId: string };

export interface ResolvedWhereHint {
  hostId: string | null;
  hostName: string | null;
  projectName: string | null;
}

export interface WhereHintProject {
  id: string;
  name: string;
  sources: readonly ProjectSource[];
}

export interface WhereHintRecentOption {
  projectId: string;
  projectName: string;
  hostId: string;
  hostName: string;
  usedAt: number;
}

export interface WhereHintProjectOption {
  projectId: string;
  name: string;
  defaultSource: { hostId: string; hostName: string; path: string } | null;
}

const MAX_RECENTS = 4;

export function findDefaultWhereHintSource(
  sources: readonly ProjectSource[],
): ProjectSource | null {
  return sources.find((source) => source.isDefault) ?? sources[0] ?? null;
}

export function formatWhereHintLabel(hint: ResolvedWhereHint): string {
  return [hint.projectName, hint.hostName]
    .filter((name) => name !== null)
    .join(" on ");
}

export function resolveWhereHint(args: {
  choice: WhereHintChoice | null;
  hosts: readonly Pick<Host, "id" | "name">[];
  projectName: string | null;
}): ResolvedWhereHint | null {
  if (args.choice === null) return null;
  const host =
    args.choice.hostId === null
      ? null
      : (args.hosts.find((candidate) => candidate.id === args.choice?.hostId) ??
        null);
  if (host === null && args.projectName === null) return null;
  return {
    hostId: host?.id ?? null,
    hostName: host?.name ?? null,
    projectName: args.projectName,
  };
}

export function buildWhereHintRecents(args: {
  hosts: readonly Pick<Host, "id" | "name">[];
  projects: readonly (WhereHintProject & {
    threads: readonly Pick<
      ThreadListEntry,
      "environmentHostId" | "latestAttentionAt"
    >[];
  })[];
}): WhereHintRecentOption[] {
  const hostNameById = new Map(args.hosts.map((host) => [host.id, host.name]));
  const recents = new Map<string, WhereHintRecentOption>();
  for (const project of args.projects) {
    for (const thread of project.threads) {
      const hostId = thread.environmentHostId;
      const hostName = hostId === null ? undefined : hostNameById.get(hostId);
      if (hostId === null || hostName === undefined) continue;
      const key = `${project.id}\0${hostId}`;
      const known = recents.get(key);
      if (known !== undefined && known.usedAt >= thread.latestAttentionAt) {
        continue;
      }
      recents.set(key, {
        projectId: project.id,
        projectName: project.name,
        hostId,
        hostName,
        usedAt: thread.latestAttentionAt,
      });
    }
  }
  return [...recents.values()]
    .sort((left, right) => right.usedAt - left.usedAt)
    .slice(0, MAX_RECENTS);
}

export function buildWhereHintProjectOptions(args: {
  hosts: readonly Pick<Host, "id" | "name">[];
  projects: readonly WhereHintProject[];
}): WhereHintProjectOption[] {
  const hostNameById = new Map(args.hosts.map((host) => [host.id, host.name]));
  return args.projects.map((project) => {
    const source = findDefaultWhereHintSource(project.sources);
    const hostName =
      source === null ? undefined : hostNameById.get(source.hostId);
    return {
      projectId: project.id,
      name: project.name,
      defaultSource:
        source === null || hostName === undefined
          ? null
          : { hostId: source.hostId, hostName, path: source.path },
    };
  });
}

export function whereHintChoiceForPick(
  pick: WhereHintPick,
  projects: readonly WhereHintProjectOption[],
): WhereHintChoice | null {
  switch (pick.kind) {
    case "agent-decides":
      return null;
    case "pair":
    case "machine":
      return { hostId: pick.hostId };
    case "project":
      return {
        hostId:
          projects.find((project) => project.projectId === pick.projectId)
            ?.defaultSource?.hostId ?? null,
      };
  }
}

export function parseStoredWhereHintChoice(
  storedValue: string | null,
): WhereHintChoice | null {
  if (storedValue === null || storedValue === "") return null;
  try {
    const parsed: unknown = JSON.parse(storedValue);
    if (typeof parsed !== "object" || parsed === null) return null;
    if (!("hostId" in parsed)) return null;
    const { hostId } = parsed;
    if (hostId === null) return { hostId: null };
    return typeof hostId === "string" && hostId.length > 0 ? { hostId } : null;
  } catch {
    return null;
  }
}

export function serializeWhereHintChoice(
  choice: WhereHintChoice | null,
): string {
  return choice === null ? "" : JSON.stringify({ hostId: choice.hostId });
}
