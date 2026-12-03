import { ModelSignInsPage } from "./ModelSignInsPage";

/** Workspace > Models: the chosen workspace's sign-ins, kept by its owners and admins. */
export function WorkspaceModelsSettings() {
  return <ModelSignInsPage scope="workspace" />;
}
