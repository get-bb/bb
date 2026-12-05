import { ProjectId } from "@bb-box/agents-shared/types";
import { Atom } from "effect/reactivity";

import type { EnvironmentProject } from "./models.ts";

const SCRATCH_PROJECT_CREATED_AT = "2026-01-01T00:00:00.000Z";
/**
 * The workspace's id is never sent to the server or kept in this browser. It stays "scratch"
 * because the server's settings keep per-project overrides under it.
 */
const SCRATCH_PROJECT_ID = ProjectId.make("scratch");

/** Where the scratch project "is". Only ever compared as a string; no such directory exists. */
export const SCRATCH_WORKSPACE_ROOT = "/scratch";

/**
 * Agents' server keeps every thread in one workspace, which the web app calls its
 * "No project": the server's scratch workspace. The client makes it once the thread list has
 * arrived.
 */
export function scratchProject(
  scratchWorkspaceRoot: string,
): EnvironmentProject {
  return {
    id: SCRATCH_PROJECT_ID,
    title: "No project",
    workspaceRoot: scratchWorkspaceRoot,
    defaultModelSelection: null,
    defaultThreadEnvMode: "local",
    projectIcon: {
      kind: "lucide",
      name: "message-square-dashed",
      color: "gray",
    },
    scripts: [],
    createdAt: SCRATCH_PROJECT_CREATED_AT,
    updatedAt: SCRATCH_PROJECT_CREATED_AT,
    isScratch: true,
  };
}

export function createEnvironmentProjectAtoms(input: {
  /** Whether the thread list has been heard of at all. */
  readonly threadsKnownAtom: Atom.Atom<boolean>;
}) {
  const project = scratchProject(SCRATCH_WORKSPACE_ROOT);
  const projectAtom = Atom.make((get): EnvironmentProject | null =>
    get(input.threadsKnownAtom) ? project : null,
  ).pipe(Atom.withLabel("environment-project"));

  return { projectAtom };
}
