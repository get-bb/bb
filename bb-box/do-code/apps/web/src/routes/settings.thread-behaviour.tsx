// do-code: one of Do Code's own settings pages; see components/docode/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { ThreadBehaviourSettings } from "../components/docode/ThreadBehaviourSettings";

export const Route = createFileRoute("/settings/thread-behaviour")({
  component: ThreadBehaviourSettings,
});
