import { Suspense, lazy, useEffect, useState, type ReactNode } from "react";
import { useIsMember } from "@/lib/membership";
import { usePrimaryHost } from "@/hooks/queries/host-queries";
import {
  useHostProviderCliStatus,
  useSystemConfig,
} from "@/hooks/queries/system-queries";

const OnboardingFirstRun = lazy(() =>
  import("./OnboardingFirstRun").then((module) => ({
    default: module.OnboardingFirstRun,
  })),
);

const ONBOARDING_SEEN_STORAGE_KEY = "bb.onboarding.seen";

function readOnboardingSeen(): boolean {
  try {
    return window.localStorage.getItem(ONBOARDING_SEEN_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function rememberOnboardingSeen(): void {
  try {
    window.localStorage.setItem(ONBOARDING_SEEN_STORAGE_KEY, "1");
  } catch {
    return;
  }
}

export function OnboardingGate({ children }: { children: ReactNode }) {
  const configQuery = useSystemConfig();
  const isMember = useIsMember();
  const [firstRunClosed, setFirstRunClosed] = useState(false);
  const [seenBefore] = useState(readOnboardingSeen);

  const settings = configQuery.data?.generalSettings;
  const completedAt = settings?.onboardingCompletedAt;
  const prefetchInstallInfo = completedAt === null;
  const primaryHost = usePrimaryHost({ enabled: prefetchInstallInfo });
  useHostProviderCliStatus({
    hostId: primaryHost?.id ?? null,
    enabled: prefetchInstallInfo,
  });
  useEffect(() => {
    if (typeof completedAt === "string") rememberOnboardingSeen();
  }, [completedAt]);

  if (settings === undefined) {
    return seenBefore || configQuery.isError || configQuery.failureCount > 0
      ? children
      : null;
  }

  const firstRun =
    settings.onboardingCompletedAt === null && !firstRunClosed && !isMember;
  if (!firstRun && !firstRunClosed) return children;
  const entry = seenBefore ? "replay" : "first_run";

  return (
    <>
      {firstRunClosed ? children : null}
      <Suspense fallback={null}>
        <OnboardingFirstRun
          settings={settings}
          entry={entry}
          closing={firstRunClosed}
          onClosingChange={setFirstRunClosed}
        />
      </Suspense>
    </>
  );
}
