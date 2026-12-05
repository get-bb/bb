// agents: one of Agents' own settings pages; see components/agents/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { WorktreesSettings } from "../components/agents/WorktreesSettings";

export const Route = createFileRoute("/settings/worktrees")({
  component: WorktreesSettings,
});
