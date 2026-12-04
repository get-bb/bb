// do-code: one of Do Code's own settings pages; see components/docode/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { WorkspaceModelsSettings } from "../components/docode/WorkspaceModelsSettings";

export const Route = createFileRoute("/settings/workspace-models")({
  component: WorkspaceModelsSettings,
});
