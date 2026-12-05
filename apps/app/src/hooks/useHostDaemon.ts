import { useCallback } from "react";
import { useSetAtom } from "jotai";
import {
  localHostDaemonAccessStateAtom,
  localHostDaemonHostIdAtom,
  localHostDaemonReachableAtom,
  localHostIdAtom,
  localHostStatusAtom,
  requestLocalHostDaemonAccessAtom,
} from "@/lib/system-config-atoms";
import {
  useAsyncAtomState,
  useAsyncAtomValue,
} from "@/lib/use-async-atom-value";

export function useHostDaemon() {
  const localHostDaemonReachableState = useAsyncAtomState(
    localHostDaemonReachableAtom,
    false,
  );
  const localHostDaemonReachable = localHostDaemonReachableState.data;
  const localDaemonHostId = useAsyncAtomValue(localHostDaemonHostIdAtom, null);
  const localHostStatus = useAsyncAtomValue(localHostStatusAtom, null);
  const localHostId = useAsyncAtomValue(localHostIdAtom, null);

  const hasDaemon = localHostDaemonReachable;
  const supportsNativeFolderPicker =
    localHostStatus?.supportsNativeFolderPicker ?? false;
  const platform = localHostStatus?.platform ?? null;

  const isLocalDaemonHost = useCallback(
    (hostId: string | null | undefined) => {
      if (!localDaemonHostId || !hostId) return false;
      return hostId === localDaemonHostId;
    },
    [localDaemonHostId],
  );

  return {
    localDaemonHostId,
    localHostId,
    hasDaemon,
    hasDaemonPending: localHostDaemonReachableState.isLoading,
    supportsNativeFolderPicker,
    platform,
    isLocalDaemonHost,
  };
}

export function useLocalHostDaemonAccess() {
  const { data: accessState, isLoading } = useAsyncAtomState(
    localHostDaemonAccessStateAtom,
    "unavailable",
  );
  const requestAccess = useSetAtom(requestLocalHostDaemonAccessAtom);

  return { accessState, isLoading, requestAccess };
}
