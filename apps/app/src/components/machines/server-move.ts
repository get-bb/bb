import { toRecord } from "@bb/core-ui";
import type { LastServerMove, ServerMoveStepId } from "@bb/domain";
import {
  isServerMoveReady,
  SERVER_MOVED_ERROR_CODE,
  serverMovedErrorDetailsSchema,
  type ServerMoveHealth,
  type ServerMoveHealthState,
} from "@bb/host-daemon-contract";
import { BbHttpError } from "@bb/sdk/browser";
import {
  isServerMoveUnderway,
  type ServerMoveStatus,
  type ServerMoveStatusResponse,
} from "@bb/server-contract";
import { SERVER_MOVE_ARRIVAL_PARAM } from "./server-move-arrival";

export const SERVER_MOVE_POLL_INTERVAL_MS = 1_000;

export function serverMoveStepLabel(
  stepId: ServerMoveStepId,
  targetHostName: string,
): string {
  switch (stepId) {
    case "stop-work":
      return "Stopping running work";
    case "update-target":
      return `Updating bb on ${targetHostName}`;
    case "export":
      return "Exporting server data";
    case "transfer":
      return `Sending data to ${targetHostName}`;
    case "start-target":
      return "Starting the new server";
    case "verify-address":
      return "Checking the new address";
    case "switch":
      return "Switching machines over";
  }
}

export function movedServerUrlFromError(error: unknown): string | null {
  if (
    !(error instanceof BbHttpError) ||
    error.status !== 410 ||
    error.code !== SERVER_MOVED_ERROR_CODE
  ) {
    return null;
  }
  const parsed = serverMovedErrorDetailsSchema.safeParse(
    toRecord(error.body)?.details,
  );
  return parsed.success ? parsed.data.serverUrl : null;
}

export interface CurrentAppLocation {
  pathname: string;
  search: string;
  hash: string;
}

function searchWithArrivalParam(search: string, moveId: string): string {
  const params = new URLSearchParams(search);
  params.set(SERVER_MOVE_ARRIVAL_PARAM, moveId);
  return `?${params.toString()}`;
}

export function serverMoveDestinationUrl(
  serverUrl: string,
  location: CurrentAppLocation,
  moveId: string,
): string {
  const search = searchWithArrivalParam(location.search, moveId);
  let url: URL;
  try {
    url = new URL(serverUrl);
  } catch {
    return `${serverUrl.replace(/\/+$/u, "")}${location.pathname}${search}${location.hash}`;
  }
  url.pathname = `${url.pathname.replace(/\/+$/u, "")}${location.pathname}`;
  url.search = search;
  url.hash = location.hash;
  return url.toString();
}

export function serverMoveDestinationProbeUrl({
  move,
  error,
}: {
  move: ServerMoveStatus | null;
  error: unknown;
}): string | null {
  if (move === null || move.destinationStatusUrl === null) {
    return null;
  }
  return move.state === "completed" ||
    (move.state === "switching" && error !== null)
    ? move.destinationStatusUrl
    : null;
}

export function nextFollowedServerMove(
  followed: ServerMoveStatus | null,
  live: ServerMoveStatus | null,
): ServerMoveStatus | null {
  if (live === null) {
    return followed;
  }
  if (live.moveId === followed?.moveId || isServerMoveUnderway(live)) {
    return live;
  }
  return followed;
}

export type ServerMoveOverlayContent =
  | { kind: "progress"; move: ServerMoveStatus }
  | { kind: "recovery"; move: ServerMoveStatus }
  | {
      kind: "waiting";
      move: ServerMoveStatus;
      destinationState: ServerMoveHealthState | null;
    }
  | { kind: "redirecting"; move: ServerMoveStatus; destination: string }
  | { kind: "reconnecting"; move: ServerMoveStatus }
  | { kind: "arrived"; lastMove: LastServerMove }
  | { kind: "ended"; move: ServerMoveStatus }
  | { kind: "abandoned"; move: ServerMoveStatus };

interface ResolveServerMoveOverlayArgs {
  response: ServerMoveStatusResponse | undefined;
  error: unknown;
  followed: ServerMoveStatus | null;
  dismissedMoveId: string | null;
  destination: ServerMoveHealth | null;
  arrivalMoveId: string | null;
  location: CurrentAppLocation;
}

export function resolveServerMoveOverlay({
  response,
  error,
  followed,
  dismissedMoveId,
  destination,
  arrivalMoveId,
  location,
}: ResolveServerMoveOverlayArgs): ServerMoveOverlayContent | null {
  const live = response?.move ?? null;
  const lastMove = response?.lastMove ?? null;
  const move = nextFollowedServerMove(followed, live);
  if (
    lastMove !== null &&
    lastMove.moveId === (move === null ? arrivalMoveId : move.moveId)
  ) {
    return { kind: "arrived", lastMove };
  }
  if (move === null || move.moveId === dismissedMoveId) {
    return null;
  }
  const movedServerUrl = movedServerUrlFromError(error);
  if (movedServerUrl !== null && isServerMoveUnderway(move)) {
    return destinationContent(move, movedServerUrl, destination, location);
  }
  if (
    error !== null &&
    move.destinationStatusUrl !== null &&
    (move.state === "switching" || move.state === "completed")
  ) {
    return destinationContent(move, move.serverUrl, destination, location);
  }
  if (live === null) {
    return move.state === "preparing" ||
      move.state === "switching" ||
      move.state === "recovery_required"
      ? { kind: "abandoned", move }
      : move.state === "completed"
        ? completedContent(move, destination, location)
        : null;
  }
  switch (move.state) {
    case "preparing":
    case "switching":
      return { kind: "progress", move };
    case "recovery_required":
      return { kind: "recovery", move };
    case "completed":
      return completedContent(move, destination, location);
    case "failed":
    case "cancelled":
      return followed?.moveId === move.moveId ? { kind: "ended", move } : null;
  }
}

function destinationContent(
  move: ServerMoveStatus,
  serverUrl: string,
  destination: ServerMoveHealth | null,
  location: CurrentAppLocation,
): ServerMoveOverlayContent {
  if (
    move.destinationStatusUrl !== null &&
    !isServerMoveReady(destination, move.moveId)
  ) {
    return {
      kind: "waiting",
      move,
      destinationState:
        destination?.moveId === move.moveId ? destination.state : null,
    };
  }
  return {
    kind: "redirecting",
    move,
    destination: serverMoveDestinationUrl(serverUrl, location, move.moveId),
  };
}

function completedContent(
  move: ServerMoveStatus,
  destination: ServerMoveHealth | null,
  location: CurrentAppLocation,
): ServerMoveOverlayContent {
  return move.mode === "direct"
    ? destinationContent(move, move.serverUrl, destination, location)
    : { kind: "reconnecting", move };
}

export function serverMoveOverlayPollIntervalMs(args: {
  content: ServerMoveOverlayContent | null;
  realtimeConnected: boolean;
  intervalMs: number;
}): number | null {
  const { content } = args;
  if (content === null) {
    return null;
  }
  if (content.kind === "reconnecting" || content.kind === "waiting") {
    return args.intervalMs;
  }
  if (content.kind === "recovery") {
    return args.realtimeConnected ? null : args.intervalMs;
  }
  if (content.kind !== "progress") {
    return null;
  }
  return content.move.state === "switching" || !args.realtimeConnected
    ? args.intervalMs
    : null;
}
