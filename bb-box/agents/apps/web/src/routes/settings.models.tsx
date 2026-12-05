// agents: one of Agents' own settings pages; see components/agents/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { ModelsSettings } from "../components/agents/ModelsSettings";

export const Route = createFileRoute("/settings/models")({
  component: ModelsSettings,
});
