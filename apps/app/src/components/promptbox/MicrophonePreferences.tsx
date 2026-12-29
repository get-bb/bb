import { MicrophonePreferences as Preferences } from "@bb/shared-ui/microphone-preferences";
import { useAudioInputDevicePreference } from "@/lib/audio-input-device-preference";

export function MicrophonePreferences(props: {
  open: boolean;
  onCaptureReady?: () => void;
}) {
  const [preferred, setPreferred] = useAudioInputDevicePreference();
  return (
    <Preferences
      {...props}
      preferred={preferred}
      onPreferredChange={setPreferred}
    />
  );
}
