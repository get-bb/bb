// agents: one of Agents' own settings pages; see components/agents/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { WorkspaceCredentialsSettings } from "../components/agents/WorkspaceCredentialsSettings";

export const Route = createFileRoute("/settings/workspace-credentials")({
  component: WorkspaceCredentialsSettings,
});
