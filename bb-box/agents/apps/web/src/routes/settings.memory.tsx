// agents: one of Agents' own settings pages; see components/agents/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { MemorySettings } from "../components/agents/MemorySettings";

export const Route = createFileRoute("/settings/memory")({
  component: MemorySettings,
});
