import { useEffect } from "react";
import type { SystemConfigResponse } from "@bb/server-contract";
import { TooltipProvider } from "@bb/shared-ui/tooltip";
import { ScreenPaintSignal } from "@/components/ScreenPaintSignal";
import { useUpdateGeneralSettings } from "@/hooks/mutations/settings-mutations";
import { OnboardingErrorTelemetry } from "./OnboardingErrorTelemetry";
import { OnboardingFlow } from "./OnboardingFlow";
import { operationFailureReason } from "./operation-failure-reason";
import {
  recordTelemetryEvent,
  type OnboardingEntry,
} from "./onboarding-telemetry";

export function OnboardingFirstRun({
  settings,
  entry,
  closing,
  onClosingChange,
}: {
  settings: SystemConfigResponse["generalSettings"];
  entry: OnboardingEntry;
  closing: boolean;
  onClosingChange: (closing: boolean) => void;
}) {
  const updateSettings = useUpdateGeneralSettings();
  const finished =
    closing &&
    typeof settings.onboardingCompletedAt === "string" &&
    !updateSettings.isPending;
  useEffect(() => {
    if (finished) onClosingChange(false);
  }, [finished, onClosingChange]);

  return (
    <TooltipProvider delayDuration={300} disableHoverableContent>
      <div
        hidden={closing}
        className="flex h-dvh w-full flex-col bg-background pt-[var(--bb-safe-area-top,env(safe-area-inset-top))] pr-[env(safe-area-inset-right)] pb-[var(--bb-safe-area-bottom,env(safe-area-inset-bottom))] pl-[env(safe-area-inset-left)]"
      >
        <OnboardingErrorTelemetry
          entry={entry}
          initialStep="agent"
          closing={closing}
        >
          <OnboardingFlow
            initialStep="agent"
            entry={entry}
            closing={closing}
            onClose={(lastStep) => {
              onClosingChange(true);
              updateSettings.mutate(
                {
                  ...settings,
                  onboardingCompletedAt: new Date().toISOString(),
                },
                {
                  onError: (error) => {
                    recordTelemetryEvent({
                      name: "onboarding_operation",
                      properties: {
                        entry,
                        step: lastStep,
                        operation: "finish",
                        outcome: "failed",
                        failure_reason: operationFailureReason(error),
                      },
                    });
                    onClosingChange(false);
                  },
                },
              );
            }}
          />
          <ScreenPaintSignal />
        </OnboardingErrorTelemetry>
      </div>
    </TooltipProvider>
  );
}
