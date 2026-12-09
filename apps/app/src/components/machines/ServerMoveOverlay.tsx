import { useState } from "react";
import { useLocation } from "react-router-dom";
import { useServerMoveStatus } from "@/hooks/queries/server-move-queries";
import { defineSplit } from "@/lib/define-split";
import { SERVER_MOVE_ARRIVAL_PARAM } from "./server-move-arrival";
import type { ServerMoveOverlayControllerProps } from "./ServerMoveOverlayController";

const ServerMoveOverlayController =
  defineSplit<ServerMoveOverlayControllerProps>({
    id: "server-move-overlay",
    load: () =>
      import("./ServerMoveOverlayController").then(
        (module) => module.ServerMoveOverlayController,
      ),
    loading: () => null,
    tier: "preload",
  });

export function ServerMoveOverlay(props: ServerMoveOverlayControllerProps) {
  const status = useServerMoveStatus();
  const location = useLocation();
  const [followingMove, setFollowingMove] = useState(false);
  const moveVisible =
    (status.data?.move ?? null) !== null ||
    new URLSearchParams(location.search).has(SERVER_MOVE_ARRIVAL_PARAM);
  if (moveVisible && !followingMove) setFollowingMove(true);
  return followingMove ? <ServerMoveOverlayController {...props} /> : null;
}
