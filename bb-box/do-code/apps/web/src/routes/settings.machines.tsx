// do-code: one of Do Code's own settings pages; see components/docode/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { MachinesSettings } from "../components/docode/MachinesSettings";

export const Route = createFileRoute("/settings/machines")({ component: MachinesSettings });
