// agents: one of Agents' own settings pages; see components/agents/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { SchedulesSettings } from "../components/agents/SchedulesSettings";

export const Route = createFileRoute("/settings/schedules")({
  component: SchedulesSettings,
});
