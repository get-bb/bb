import { PERSONAL_PROJECT_ID } from "@bb/domain";
import { createCliBbSdk } from "../client.js";
import { resolveExplicitIdFlag } from "../context-env.js";

function describeProjects(
  projects: ReadonlyArray<{ id: string; name: string }>,
): string {
  if (projects.length === 0) return "none";
  return projects
    .map((project) => `${project.name} (${project.id})`)
    .join(", ");
}

export function resolveProjectId(
  projects: ReadonlyArray<{ id: string; name: string }>,
  target: string,
): string {
  const trimmed = target.trim();
  const idMatch = projects.find((project) => project.id === trimmed);
  if (idMatch) return idMatch.id;

  const exactMatches = projects.filter((project) => project.name === trimmed);
  if (exactMatches.length === 1) return exactMatches[0].id;
  if (exactMatches.length > 1) {
    throw new Error(
      `Project name '${trimmed}' is ambiguous. Matches: ${describeProjects(exactMatches)}.`,
    );
  }

  const lower = trimmed.toLowerCase();
  const ciMatches = projects.filter(
    (project) => project.name.toLowerCase() === lower,
  );
  if (ciMatches.length === 1) return ciMatches[0].id;
  if (ciMatches.length > 1) {
    throw new Error(
      `Project name '${trimmed}' is ambiguous. Matches: ${describeProjects(ciMatches)}.`,
    );
  }

  throw new Error(
    `Project '${trimmed}' was not found. Available projects: ${describeProjects(projects)}.`,
  );
}

export async function resolveProjectTarget(args: {
  flagName: string;
  serverUrl: string;
  value?: string;
}): Promise<string | undefined> {
  const trimmed = args.value?.trim();
  if (!trimmed) return undefined;
  if (trimmed === PERSONAL_PROJECT_ID || /^proj(?:ect)?[_-]/u.test(trimmed)) {
    return resolveExplicitIdFlag({ flagName: args.flagName, value: trimmed });
  }
  const projects = await createCliBbSdk(args.serverUrl).projects.list({
    includePersonal: true,
  });
  return resolveProjectId(projects, trimmed);
}
