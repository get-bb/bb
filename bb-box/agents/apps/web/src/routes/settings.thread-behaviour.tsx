// agents: one of Agents' own settings pages; see components/agents/settingsNav.tsx.
import { createFileRoute } from "@tanstack/react-router";
import { ThreadBehaviourSettings } from "../components/agents/ThreadBehaviourSettings";

export const Route = createFileRoute("/settings/thread-behaviour")({
  component: ThreadBehaviourSettings,
});
