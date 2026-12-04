// do-code: one of Do Code's own settings pages; see components/docode/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { MemorySettings } from "../components/docode/MemorySettings";

export const Route = createFileRoute("/settings/memory")({
  component: MemorySettings,
});
