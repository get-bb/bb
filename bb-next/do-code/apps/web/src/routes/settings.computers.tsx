// do-code: one of Do Code's own settings pages; see components/docode/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { ComputersSettings } from "../components/docode/ComputersSettings";

export const Route = createFileRoute("/settings/computers")({ component: ComputersSettings });
