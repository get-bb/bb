// do-code: one of Do Code's own settings pages; see components/docode/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { CredentialsSettings } from "../components/docode/CredentialsSettings";

export const Route = createFileRoute("/settings/credentials")({
  component: CredentialsSettings,
});
