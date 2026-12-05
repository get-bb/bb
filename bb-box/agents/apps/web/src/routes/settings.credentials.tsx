// agents: one of Agents' own settings pages; see components/agents/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { CredentialsSettings } from "../components/agents/CredentialsSettings";

export const Route = createFileRoute("/settings/credentials")({
  component: CredentialsSettings,
});
