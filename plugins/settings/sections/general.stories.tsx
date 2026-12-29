import { useState } from "react";
import { defaultAppSettings } from "@bb/domain";
import { CliCommandSettingsSectionContent } from "./cli-command";
import { CliSkillsSettingsSectionContent } from "./cli-skills";
import {
  GitSection,
  LinksSection,
  PrivacySection,
  TerminalsSection,
  ThreadsSection,
} from "./general";
import { VoiceInputSettingsSectionContent } from "./voice-input";

export default { title: "plugins/Settings/General" };

const microphones = [
  { deviceId: "macbook-mic", label: "MacBook Pro Microphone" },
  { deviceId: "studio-mic", label: "Studio Display Microphone" },
];

function General({ locked = false }: { locked?: boolean }) {
  const [settings, setSettings] = useState(defaultAppSettings);
  const [goesToNewThread, setGoesToNewThread] = useState(false);
  const [opensInAppBrowser, setOpensInAppBrowser] = useState(false);
  const [rewritesLocalhost, setRewritesLocalhost] = useState(true);
  const [microphone, setMicrophone] = useState<string | null>(null);
  const shared = {
    settings,
    locked,
    onChange: (patch: Partial<typeof settings>) =>
      setSettings((current) => ({ ...current, ...patch })),
  };
  return (
    <div className="mx-auto max-w-3xl space-y-6 p-6">
      <ThreadsSection
        {...shared}
        asksBeforeQuitting
        goesToNewThread={goesToNewThread}
        onGoToNewThreadChange={setGoesToNewThread}
      />
      <LinksSection
        hasAppBrowser
        opensInAppBrowser={opensInAppBrowser}
        onOpenInAppBrowserChange={setOpensInAppBrowser}
        rewriteDescription="http://localhost:3000/ → http://192.168.1.20:3000/"
        rewritesLocalhost={rewritesLocalhost}
        onRewriteLocalhostChange={setRewritesLocalhost}
      />
      <TerminalsSection {...shared} />
      <GitSection {...shared} />
      <CliCommandSettingsSectionContent
        onChange={() => {}}
        pending={false}
        status={{
          installedPath: null,
          onPath: false,
          shadowedBy: null,
          supported: true,
        }}
      />
      <CliSkillsSettingsSectionContent
        hasConnectedMachine={false}
        onOpenPicker={() => {}}
        pending={false}
        statusBadge={null}
      />
      <VoiceInputSettingsSectionContent
        devices={microphones}
        errorMessage={null}
        isLoading={false}
        isSupported
        onPreferredChange={setMicrophone}
        onRefresh={() => {}}
        preferredDeviceId={microphone}
      />
      <PrivacySection {...shared} />
    </div>
  );
}

export const AllSettings = () => <General />;
export const SetByTheOwner = () => <General locked />;
