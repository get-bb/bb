// do-code: one of Do Code's own settings pages; see components/docode/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { PeopleSettings } from "../components/docode/PeopleSettings";

export const Route = createFileRoute("/settings/people")({ component: PeopleSettings });
