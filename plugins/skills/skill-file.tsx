import type entry from "./app";
import { createContextHook, useObserve } from "@get-bb/plugin-sdk/next/react";
const useEntry = createContextHook<typeof entry>();
import type { ReactNode } from "react";

import {
  experimental_useCanOpenFileExternally,
  type ExperimentalLiveFileTarget,
} from "@get-bb/plugin-sdk/app";

type HostFile = Extract<ExperimentalLiveFileTarget, { kind: "host" }>;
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
  const navigate = useEntry().navigation;
  const canOpen = experimental_useCanOpenFileExternally(target);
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
  const ctx = useEntry();
  const hosts = useObserve(ctx.hosts.observe());
  const config = useObserve(ctx.system.observe());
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
