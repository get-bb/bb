// do-code: a place of a team's (`/channels/<team>/<place>`), with `?thread=<message>` for the
// thread open beside it, so that a thread can be linked to and reloaded (ChannelsPlacePage).
import { createFileRoute } from "@tanstack/react-router";

import { ChannelsPlacePage } from "../components/channels/Channels";

export const Route = createFileRoute("/_chat/channels/$workspaceId/$channelId")({
  validateSearch: (search: Record<string, unknown>): { thread?: string } =>
    typeof search.thread === "string" && search.thread !== "" ? { thread: search.thread } : {},
  component: ChannelPlaceRoute,
});

function ChannelPlaceRoute() {
  const { workspaceId, channelId } = Route.useParams();
  const { thread } = Route.useSearch();
  return <ChannelsPlacePage workspaceId={workspaceId} channelId={channelId} thread={thread} />;
}
