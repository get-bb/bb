// do-code: one of Do Code's own settings pages; see components/docode/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { SkillsSettings } from "../components/docode/SkillsSettings";

export const Route = createFileRoute("/settings/skills")({
  component: SkillsSettings,
});
