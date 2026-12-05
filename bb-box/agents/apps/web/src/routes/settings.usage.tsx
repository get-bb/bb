// agents: one of Agents' own settings pages; see components/agents/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { WorkspaceUsageSettings } from "../components/agents/WorkspaceUsageSettings";

export const Route = createFileRoute("/settings/usage")({
  component: WorkspaceUsageSettings,
});
