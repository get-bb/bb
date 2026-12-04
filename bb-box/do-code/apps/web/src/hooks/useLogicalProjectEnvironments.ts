import type { EnvironmentProject } from "~/model/state/shell";
import { DO_CODE_MACHINE } from "../doCode";

import type { EnvironmentOption } from "../components/BranchToolbar.logic";
import { useEnvironment, useServerKnown } from "../state/environments";

/**
 * The server a project (or a scratch draft) runs on, as the branch toolbar shows it. It reads
 * only the environment, so the list keeps its identity while the thread streams and the chat
 * chrome it feeds can skip those renders.
 */
export function useLogicalProjectEnvironments(
  activeProject: EnvironmentProject | null,
  scratchDraft: boolean,
): readonly EnvironmentOption[] {
  const environment = useEnvironment();
  const serverKnown = useServerKnown();
  if (!activeProject || (scratchDraft && environment === null)) return [];
  return [
    {
      projectId: activeProject.id,
      label: environment?.label ?? "Server",
      isPrimary: serverKnown,
      machine: DO_CODE_MACHINE,
    },
  ];
}
