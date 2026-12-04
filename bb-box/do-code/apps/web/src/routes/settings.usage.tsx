// do-code: one of Do Code's own settings pages; see components/docode/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { WorkspaceUsageSettings } from "../components/docode/WorkspaceUsageSettings";

export const Route = createFileRoute("/settings/usage")({
  component: WorkspaceUsageSettings,
});
