import type entry from "./app";
import { createContextHook } from "@get-bb/plugin-sdk/next/react";
const useEntry = createContextHook<typeof entry>();
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  experimental_useCanOpenFileExternally,
  useSdk,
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
  const sdk = useSdk();
  const hosts = useQuery({
    queryKey: ["hosts"],
    queryFn: ({ signal }) => sdk.hosts.list({ signal, includeCreating: false }),
    staleTime: 60_000,
  });
  const config = useQuery({
    queryKey: ["systemConfig"],
    queryFn: ({ signal }) => sdk.system.config({ signal }),
  });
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
