import { Banner } from "@astryxdesign/core/Banner";

import { SettingsPageContainer } from "./settingsLayout";

export function SettingsScopeNotice({ children }: { children: string }) {
  return (
    <SettingsPageContainer>
      <div role="status">
        <Banner status="info" title={children} />
      </div>
    </SettingsPageContainer>
  );
}
