import { parseNewThreadLink } from "@bb-box/agents-shared/promptLinks";
import { createFileRoute, useLocation } from "@tanstack/react-router";
import { NewThreadLinkView } from "../components/promptLinks/NewThreadLinkView";
import { EmptyState } from "@astryxdesign/core/EmptyState";

import { ShellMain } from "../components/shell/ShellMain";

// The query is read raw: the router's own search parsing turns `prompt=123` into a number.
function NewThreadLinkRoute() {
  const search = useLocation({ select: (location) => location.searchStr });
  const parsed = parseNewThreadLink(search);
  if (!parsed.ok) {
    return (
      <ShellMain className="items-center justify-center px-6">
        <EmptyState
          title="Could not open the link"
          description={parsed.error}
        />
      </ShellMain>
    );
  }
  return <NewThreadLinkView key={search} link={parsed.value} />;
}

export const Route = createFileRoute("/_chat/new")({
  component: NewThreadLinkRoute,
});
