import type { ComponentProps } from "react";
import { VoicePreferencesPopoverContent } from "@bb/shared-ui/voice-preferences-popover";
import { MicrophonePreferencesSplit } from "./MicrophonePreferencesSplit";

export function MicrophonePreferencesPopoverContent({
  open,
  onCaptureReady,
  ...props
}: Omit<ComponentProps<typeof VoicePreferencesPopoverContent>, "children"> & {
  open: boolean;
  onCaptureReady?: () => void;
}) {
  return (
    <VoicePreferencesPopoverContent {...props}>
      <MicrophonePreferencesSplit open={open} onCaptureReady={onCaptureReady} />
    </VoicePreferencesPopoverContent>
  );
}
