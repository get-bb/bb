// agents: one of Agents' own settings pages; see components/agents/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { WorkspaceToolsSettings } from "../components/agents/ToolsSettings";

export const Route = createFileRoute("/settings/workspace-tools")({
  component: WorkspaceToolsSettings,
});
