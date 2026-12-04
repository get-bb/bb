// do-code: one of Do Code's own settings pages; see components/docode/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { SchedulesSettings } from "../components/docode/SchedulesSettings";

export const Route = createFileRoute("/settings/schedules")({
  component: SchedulesSettings,
});
