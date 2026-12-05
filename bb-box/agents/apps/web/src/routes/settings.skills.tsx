// agents: one of Agents' own settings pages; see components/agents/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { SkillsSettings } from "../components/agents/SkillsSettings";

export const Route = createFileRoute("/settings/skills")({
  component: SkillsSettings,
});
