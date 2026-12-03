// do-code: one of Do Code's own settings pages; see components/docode/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { WorkspaceCredentialsSettings } from "../components/docode/WorkspaceCredentialsSettings";

export const Route = createFileRoute("/settings/workspace-credentials")({
  component: WorkspaceCredentialsSettings,
});
