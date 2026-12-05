// agents: one of Agents' own settings pages; see components/agents/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { ToolsSettings } from "../components/agents/ToolsSettings";

export const Route = createFileRoute("/settings/tools")({
  component: ToolsSettings,
});
