import { Hosts, Navigate, System } from "@get-bb/plugin";
import { useObserve, useService } from "@get-bb/plugin/app";
import type { ReactNode } from "react";

import {
  useCanOpenFileExternally,
  type LiveFileTarget,
} from "@get-bb/plugin/experimental-ui";

type HostFile = Extract<LiveFileTarget, { kind: "host" }>;
interface SkillFileAccess {
  hostId: string | null;
  canOpen: boolean;
  open: () => void;
}

const unavailable: SkillFileAccess = {
  hostId: null,
  canOpen: false,
  open: () => {},
};

function ConnectedFile({
  target,
  children,
}: {
  target: HostFile;
  children: (file: SkillFileAccess) => ReactNode;
}) {
  const navigate = useService(Navigate);
  const canOpen = useCanOpenFileExternally(target);
  return children({
    hostId: target.hostId,
    canOpen,
    open: () => navigate.openFileExternally({ target, location: null }),
  });
}

export function SkillFile({
  path,
  children,
}: {
  path: string;
  children: (file: SkillFileAccess) => ReactNode;
}) {
  const hosts = useObserve(useService(Hosts).observe());
  const config = useObserve(useService(System).observe());
  if (!config.data) return children(unavailable);
  const persistent = hosts.data?.filter((host) => host.type !== "ephemeral");
  const preferred = config.data.primaryHostId;
  const host = preferred
    ? persistent?.find((host) => host.id === preferred)
    : persistent?.find((host) => host.status === "connected");
  return host?.status === "connected" ? (
    <ConnectedFile target={{ kind: "host", hostId: host.id, path }}>
      {children}
    </ConnectedFile>
  ) : (
    children(unavailable)
  );
}
