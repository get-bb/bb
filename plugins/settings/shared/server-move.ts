import { z } from "zod";
import type { Host } from "@bb/domain";
import {
  isServerMoveUnderway,
  serverMoveCheckItemSchema,
  type ServerMoveCheckItem,
  type ServerMoveCheckResponse,
  type ServerMoveCheckSeverity,
  type ServerMoveStatus,
} from "@bb/server-contract";
import { httpErrorCode } from "./error-text";

const blockedMoveSchema = z.object({
  body: z.object({
    details: z.object({ items: serverMoveCheckItemSchema.array().min(1) }),
  }),
});

export const SERVER_MOVE_SEVERITY_ORDER: readonly ServerMoveCheckSeverity[] = [
  "blocker",
  "warning",
  "info",
];

interface CanMoveServerHereArgs {
  host: Host;
  primaryHostId: string | null;
  move: ServerMoveStatus | null;
  serverMoveEnabled: boolean;
}

export function canMoveServerHere({
  host,
  primaryHostId,
  move,
  serverMoveEnabled,
}: CanMoveServerHereArgs): boolean {
  return (
    serverMoveEnabled &&
    host.type === "persistent" &&
    host.status === "connected" &&
    host.lifecycle.phase === "active" &&
    host.id !== primaryHostId &&
    !isServerMoveUnderway(move)
  );
}

export function groupServerMoveCheckItems(
  items: readonly ServerMoveCheckItem[],
): Record<ServerMoveCheckSeverity, ServerMoveCheckItem[]> {
  const groups: Record<ServerMoveCheckSeverity, ServerMoveCheckItem[]> = {
    blocker: [],
    warning: [],
    info: [],
  };
  for (const item of items) {
    groups[item.severity].push(item);
  }
  return groups;
}

interface ServerMoveStartGateArgs {
  result: ServerMoveCheckResponse | null;
  checking: boolean;
  starting: boolean;
  showAddress: boolean;
  addressDraft: string;
  checkedServerUrl: string | null;
  archiveConfirmed: boolean;
}

export function serverMoveStartAllowed({
  result,
  checking,
  starting,
  showAddress,
  addressDraft,
  checkedServerUrl,
  archiveConfirmed,
}: ServerMoveStartGateArgs): boolean {
  if (result === null || checking || starting || !result.canMove) {
    return false;
  }
  if (result.items.some((item) => item.severity === "blocker")) {
    return false;
  }
  if (
    showAddress &&
    (checkedServerUrl === null || addressDraft.trim() !== checkedServerUrl)
  ) {
    return false;
  }
  return result.existingTargetServerData === null || archiveConfirmed;
}

export function serverMoveBlockedItems(
  error: unknown,
): ServerMoveCheckItem[] | null {
  if (httpErrorCode(error) !== "server_move_blocked") return null;
  const parsed = blockedMoveSchema.safeParse(error);
  return parsed.success ? parsed.data.body.details.items : null;
}
