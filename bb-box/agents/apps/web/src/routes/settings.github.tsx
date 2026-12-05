// agents: one of Agents' own settings pages; see components/agents/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { GitHubSettings } from "../components/agents/GitHubSettings";

export const Route = createFileRoute("/settings/github")({
  component: GitHubSettings,
});
