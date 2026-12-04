// do-code: one of Do Code's own settings pages; see components/docode/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { ModelsSettings } from "../components/docode/ModelsSettings";

export const Route = createFileRoute("/settings/models")({
  component: ModelsSettings,
});
