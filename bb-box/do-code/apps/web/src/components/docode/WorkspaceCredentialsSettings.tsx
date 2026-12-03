import { CredentialsPage } from "./CredentialsPage";

/** Workspace > Credentials: the chosen workspace's store, written by its owners and admins. */
export function WorkspaceCredentialsSettings() {
  return <CredentialsPage scope="workspace" />;
}
