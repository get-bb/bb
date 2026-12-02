// do-code: one of Do Code's own settings pages; see components/docode/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { PluginsSettings } from "../components/docode/PluginsSettings";

export const Route = createFileRoute("/settings/plugins")({ component: PluginsSettings });
