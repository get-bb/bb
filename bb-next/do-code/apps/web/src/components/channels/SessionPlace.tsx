/**
 * do-code: where a session lives, said where it is listed and under its title: a session on a
 * place's thread says the place (`# storefront`, or the other person in a direct message), and
 * under its title leads back to the thread beside its place (docs/proposals/channels.md, 15).
 */
import type { ThreadChannel } from "@do-code/protocol";
import type { ThreadId } from "@do-code/shared/types";
import { Link } from "@tanstack/react-router";

import { scopeThreadRef } from "~/model/environment";
import { useQuietThreadShell } from "../../state/entities";
import { usePlaceLabel } from "./channelsStore";

/** The place a session is on, and its team, from its row; undefined for a solo session. */
export function useSessionPlace(threadId: string | null) {
  return useQuietThreadShell(threadId === null ? null : scopeThreadRef(threadId as ThreadId))
    ?.doCodeChannel;
}

/**
 * After a session's title, on a place's thread: the place's name, a link to the thread beside
 * its place. Null for a solo session.
 */
export function SessionPlaceLink(props: { readonly threadId: string }) {
  const place = useSessionPlace(props.threadId);
  const label = usePlaceLabel(place?.workspaceId, place?.channel);
  if (place === undefined || label === null) return null;
  return (
    <Link
      to="/channels/$workspaceId/$channelId"
      params={{ workspaceId: place.workspaceId, channelId: place.channel.id }}
      search={{ thread: place.channel.messageId }}
      className="ch-place-link"
      data-thread-place=""
      data-channels-place-link={label}
    >
      {label}
    </Link>
  );
}

/** An inbox row's second line for a session on a place: `# storefront`, or the other person. */
export function SessionPlaceWords(props: {
  readonly workspaceId: string;
  readonly channel: ThreadChannel;
}) {
  const label = usePlaceLabel(props.workspaceId, props.channel);
  return (
    <span
      className="min-w-0 flex-1 truncate font-normal text-secondary-label text-xs"
      data-thread-channel={label ?? ""}
    >
      {label}
    </span>
  );
}
