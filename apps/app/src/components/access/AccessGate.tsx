import { lazy, Suspense, useEffect, type ReactNode } from "react";
import { JOIN_ROUTE_PATH, useAccessState } from "@/lib/access-state";
import { adoptNativeShellDeviceOnce } from "./native-device-adoption";

const LazyPairingScreen = lazy(() =>
  import("./PairingScreen").then((module) => ({
    default: module.PairingScreen,
  })),
);

const LazyJoinScreen = lazy(() =>
  import("./JoinScreen").then((module) => ({ default: module.JoinScreen })),
);

export function AccessGate({ children }: { children: ReactNode }) {
  const access = useAccessState();
  useEffect(() => {
    if (access.signedIn) void adoptNativeShellDeviceOnce();
  }, [access.signedIn]);
  if (window.location.pathname === JOIN_ROUTE_PATH) {
    return (
      <Suspense fallback={null}>
        <LazyJoinScreen />
      </Suspense>
    );
  }
  if (access.signedIn) return children;
  return (
    <Suspense fallback={null}>
      <LazyPairingScreen reason={access.reason} />
    </Suspense>
  );
}
