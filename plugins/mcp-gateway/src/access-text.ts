export interface ProjectName {
  id: string;
  name: string;
}

export interface Scoped {
  enabled: boolean;
  homeProjectId: string | null;
  projects: readonly { projectId: string; enabled: boolean }[];
}

export type Audience =
  | { kind: "all" }
  | { kind: "some"; projectIds: readonly string[] }
  | { kind: "off" }
  | { kind: "project"; projectId: string };

export const OFF_UNTIL_TURNED_ON = "Off until turned on";

export function audienceOf(connection: Scoped): Audience {
  if (connection.homeProjectId !== null) {
    return { kind: "project", projectId: connection.homeProjectId };
  }
  if (connection.enabled) return { kind: "all" };
  const on = connection.projects
    .filter((entry) => entry.enabled)
    .map((entry) => entry.projectId);
  return on.length === 0 ? { kind: "off" } : { kind: "some", projectIds: on };
}

export function listNames(names: readonly string[]): string {
  if (names.length <= 2) return names.join(", ");
  return `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
}

function namesOf(
  ids: readonly string[],
  projects: readonly ProjectName[],
): string[] {
  return ids.flatMap((id) => {
    const found = projects.find((project) => project.id === id);
    return found === undefined ? [] : [found.name];
  });
}

export function onInThreads(count: number): string {
  return count === 1 ? "On in 1 thread" : `On in ${count} threads`;
}

export function availableIn(
  connection: Scoped,
  projects: readonly ProjectName[],
  threadCount = 0,
): string {
  const audience = audienceOf(connection);
  const threads = onInThreads(threadCount);
  switch (audience.kind) {
    case "project": {
      const name =
        namesOf([audience.projectId], projects)[0] ?? "One project only";
      if (connection.enabled) return name;
      return threadCount === 0
        ? `${name} · off until turned on`
        : `${name} · ${threads.toLowerCase()}`;
    }
    case "all": {
      const off = namesOf(
        connection.projects
          .filter((entry) => !entry.enabled)
          .map((entry) => entry.projectId),
        projects,
      );
      return off.length === 0
        ? "All projects"
        : `All projects but ${listNames(off)}`;
    }
    case "some": {
      const names = namesOf(audience.projectIds, projects);
      if (names.length === 0) {
        return threadCount === 0 ? OFF_UNTIL_TURNED_ON : threads;
      }
      return threadCount === 0
        ? listNames(names)
        : `${listNames(names)} · ${threads.toLowerCase()}`;
    }
    case "off":
      return threadCount === 0 ? OFF_UNTIL_TURNED_ON : threads;
  }
}

export interface AudiencePlan {
  update: { enabled: boolean; homeProjectId: string | null } | null;
  overrides: { projectId: string; override: "on" | null }[];
}

export function sameAudience(a: Audience, b: Audience): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "project" && b.kind === "project") {
    return a.projectId === b.projectId;
  }
  if (a.kind === "some" && b.kind === "some") {
    const wanted = new Set(a.projectIds);
    return (
      wanted.size === new Set(b.projectIds).size &&
      b.projectIds.every((id) => wanted.has(id))
    );
  }
  return true;
}

export function planAudience(connection: Scoped, next: Audience): AudiencePlan {
  const target =
    next.kind === "project"
      ? { enabled: true, homeProjectId: next.projectId }
      : { enabled: next.kind === "all", homeProjectId: null };
  const update =
    target.enabled === connection.enabled &&
    target.homeProjectId === connection.homeProjectId
      ? null
      : target;
  const on = connection.projects
    .filter((entry) => entry.enabled)
    .map((entry) => entry.projectId);
  const overrides: AudiencePlan["overrides"] =
    next.kind === "some"
      ? [
          ...next.projectIds
            .filter((id) => !on.includes(id))
            .map((projectId) => ({ projectId, override: "on" as const })),
          ...on
            .filter((id) => !next.projectIds.includes(id))
            .map((projectId) => ({ projectId, override: null })),
        ]
      : next.kind === "off"
        ? on.map((projectId) => ({ projectId, override: null }))
        : [];
  return { update, overrides };
}

export function overrideLabel(
  override: "on" | "off" | null,
  enabled: boolean,
): string {
  if (override === "on") return "On";
  if (override === "off") return "Off";
  return enabled ? "Default · on" : "Default · off";
}
