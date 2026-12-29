import { useState, type ReactNode } from "react";
import { Button } from "@bb/shared-ui/button";
import { ActivityMotion } from "@bb/shared-ui/activity-motion";
import { Icon } from "@bb/shared-ui/icon";
import { Popover, PopoverTrigger } from "@bb/shared-ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@bb/shared-ui/tooltip";
import {
  SettingsSection,
  SettingsWithControl,
} from "@bb/shared-ui/settings-section";
import {
  useAudioInputDevices,
  type AudioInputDeviceOption,
} from "@bb/shared-ui/hooks/use-audio-input-devices";
import type { PreferredAudioInputDeviceId } from "@bb/shared-ui/lib/audio-input-stream";
import { MicrophonePreferences } from "@bb/shared-ui/microphone-preferences";
import { SETTINGS_DROPDOWN_TRIGGER_CLASS } from "@bb/shared-ui/settings-dropdown";
import { VoicePreferencesPopoverContent } from "@bb/shared-ui/voice-preferences-popover";
import { useObserve, useService } from "@get-bb/plugin/app";
import { LocalSettings } from "@get-bb/plugin/bb-only";

interface VoiceInputSettingsSectionContentProps {
  devices: readonly AudioInputDeviceOption[];
  errorMessage: string | null;
  isLoading: boolean;
  isSupported: boolean;
  onPreferredChange: (deviceId: PreferredAudioInputDeviceId) => void;
  onRefresh: (requestPermission: boolean) => void;
  preferredDeviceId: PreferredAudioInputDeviceId;
}

const SYSTEM_DEFAULT_MICROPHONE_LABEL = "System default";
const MICROPHONE_SETTING_LABEL = "Microphone";

function selectedMicrophoneLabel({
  devices,
  isSupported,
  preferredDeviceId,
}: {
  devices: readonly AudioInputDeviceOption[];
  isSupported: boolean;
  preferredDeviceId: PreferredAudioInputDeviceId;
}): string {
  if (!isSupported) {
    return "Unsupported";
  }
  if (preferredDeviceId === null) {
    return SYSTEM_DEFAULT_MICROPHONE_LABEL;
  }
  return (
    devices.find((device) => device.deviceId === preferredDeviceId)?.label ??
    SYSTEM_DEFAULT_MICROPHONE_LABEL
  );
}

function microphoneSettingDescription({
  devices,
  errorMessage,
  isLoading,
  isSupported,
  preferredDeviceId,
  onRequestAccess,
}: {
  devices: readonly AudioInputDeviceOption[];
  onRequestAccess: () => void;
  errorMessage: string | null;
  isLoading: boolean;
  isSupported: boolean;
  preferredDeviceId: PreferredAudioInputDeviceId;
}): ReactNode {
  if (!isSupported) {
    return "This browser does not expose microphone devices.";
  }
  if (isLoading) {
    return "Loading microphones.";
  }
  if (errorMessage !== null) {
    return errorMessage;
  }
  if (devices.length === 0) {
    return (
      <>
        <button
          type="button"
          className="rounded-sm underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          onClick={onRequestAccess}
        >
          Check microphone access
        </button>{" "}
        to see available devices.
      </>
    );
  }
  if (
    preferredDeviceId !== null &&
    devices.every((device) => device.deviceId !== preferredDeviceId)
  ) {
    return "Preferred microphone is disconnected. Using another input until it reconnects.";
  }
  return "Used for prompt voice input.";
}

export function VoiceInputSettingsSectionContent({
  devices,
  errorMessage,
  isLoading,
  isSupported,
  onPreferredChange,
  onRefresh,
  preferredDeviceId,
}: VoiceInputSettingsSectionContentProps) {
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const triggerLabel = selectedMicrophoneLabel({
    devices,
    isSupported,
    preferredDeviceId,
  });

  return (
    <SettingsSection
      title="Voice input"
      actionPlacement="inline"
      action={
        <TooltipProvider>
          <Tooltip delayDuration={300} disableHoverableContent>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-7 text-muted-foreground hover:text-foreground"
                disabled={!isSupported || isLoading}
                onClick={() => onRefresh(true)}
                aria-label={
                  isLoading ? "Loading microphones" : "Load microphones"
                }
              >
                <ActivityMotion
                  motion="spin"
                  active={isLoading}
                  icon="RotateCcw"
                  iconClassName="size-3.5"
                />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">Load microphones</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      }
    >
      <SettingsWithControl
        label={MICROPHONE_SETTING_LABEL}
        description={microphoneSettingDescription({
          onRequestAccess: () => onRefresh(true),
          devices,
          errorMessage,
          isLoading,
          isSupported,
          preferredDeviceId,
        })}
      >
        <Popover
          open={preferencesOpen}
          onOpenChange={(open) => {
            setPreferencesOpen(open);
            onRefresh(false);
          }}
        >
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              className={SETTINGS_DROPDOWN_TRIGGER_CLASS}
              aria-label={MICROPHONE_SETTING_LABEL}
              disabled={!isSupported}
            >
              <span className="flex min-w-0 items-center gap-2">
                <Icon name="Mic" className="size-3.5 shrink-0" />
                <span className="min-w-0 truncate">{triggerLabel}</span>
              </span>
              <Icon
                name="ChevronDown"
                className="size-3.5 text-muted-foreground"
              />
            </Button>
          </PopoverTrigger>
          <VoicePreferencesPopoverContent
            onClose={() => setPreferencesOpen(false)}
            align="end"
            side="bottom"
          >
            <MicrophonePreferences
              open={preferencesOpen}
              preferred={preferredDeviceId}
              onPreferredChange={onPreferredChange}
            />
          </VoicePreferencesPopoverContent>
        </Popover>
      </SettingsWithControl>
    </SettingsSection>
  );
}

export function VoiceInputSettingsSection() {
  const { microphone } = useService(LocalSettings);
  const preferredDeviceId = useObserve(microphone.observe()).data;
  const { devices, errorMessage, isLoading, isSupported, refresh } =
    useAudioInputDevices();

  return (
    <VoiceInputSettingsSectionContent
      devices={devices}
      errorMessage={errorMessage}
      isLoading={isLoading}
      isSupported={isSupported}
      onPreferredChange={microphone.set}
      onRefresh={(requestPermission) => {
        void refresh({ requestPermission });
      }}
      preferredDeviceId={preferredDeviceId}
    />
  );
}
