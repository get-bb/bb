// do-code: the Team page (`/team`): what everyone in a team is working on.
import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { TeamPage } from "../components/docode/people/TeamPage";
import { ShellMain } from "../components/shell/ShellMain";
import { useServerKnown } from "../state/environments";

function TeamRoute() {
  const navigate = useNavigate();
  const serverKnown = useServerKnown();
  return (
    <ShellMain className="overflow-y-auto">
      <TeamPage
        onOpenThread={(threadId) => {
          if (!serverKnown) return;
          void navigate({ to: "/$threadId", params: { threadId } });
        }}
      />
    </ShellMain>
  );
}

export const Route = createFileRoute("/_chat/team")({
  component: TeamRoute,
});
