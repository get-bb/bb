// do-code: one of Do Code's own settings pages; see components/docode/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { WorkspaceToolsSettings } from "../components/docode/ToolsSettings";

export const Route = createFileRoute("/settings/workspace-tools")({
  component: WorkspaceToolsSettings,
});
