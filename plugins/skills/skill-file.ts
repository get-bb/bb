import { Hosts, Navigate, System } from "@get-bb/plugin";
import { useObserve, useService } from "@get-bb/plugin/app";
import {
  useCanOpenFileExternally,
  type LiveFileTarget,
} from "@get-bb/plugin/ui";
import type { SkillFile } from "./contract";

export function useSkillFile(path: string): SkillFile {
  const navigate = useService(Navigate);
  const hosts = useObserve(useService(Hosts).observe());
  const config = useObserve(useService(System).observe());
  const persistent = hosts.data?.filter((host) => host.type !== "ephemeral");
  const preferred = config.data?.primaryHostId;
  const host = preferred
    ? persistent?.find((host) => host.id === preferred)
    : persistent?.find((host) => host.status === "connected");
  const hostId = config.data && host?.status === "connected" ? host.id : null;
  const target: LiveFileTarget = { kind: "host", hostId: hostId ?? "", path };
  const canOpen = useCanOpenFileExternally(target);
  return {
    hostId,
    canOpen: hostId !== null && canOpen,
    open: () => {
      if (hostId !== null)
        navigate.openFileExternally({ target, location: null });
    },
  };
}
