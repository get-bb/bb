// agents: one of Agents' own settings pages; see components/agents/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { WorkspaceModelsSettings } from "../components/agents/WorkspaceModelsSettings";

export const Route = createFileRoute("/settings/workspace-models")({
  component: WorkspaceModelsSettings,
});
