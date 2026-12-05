// agents: one of Agents' own settings pages; see components/agents/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { ApiSettings } from "../components/agents/ApiSettings";

export const Route = createFileRoute("/settings/api")({
  component: ApiSettings,
});
