// do-code: the Channels side of the rail (`/channels`): opens the place last open in the team,
// else its first (ChannelsIndexPage).
import { createFileRoute } from "@tanstack/react-router";

import { ChannelsIndexPage } from "../components/channels/Channels";

export const Route = createFileRoute("/_chat/channels/")({
  component: ChannelsIndexPage,
});
