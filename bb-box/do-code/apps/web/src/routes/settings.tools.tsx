// do-code: one of Do Code's own settings pages; see components/docode/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { ToolsSettings } from "../components/docode/ToolsSettings";

export const Route = createFileRoute("/settings/tools")({
  component: ToolsSettings,
});
