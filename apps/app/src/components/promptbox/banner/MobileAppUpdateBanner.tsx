import { Button } from "@bb/shared-ui/button";
import {
  RECOMMENDED_MOBILE_APP,
  type MobileAppInstall,
} from "@/lib/native-shell/mobile-app-update";
import { openUrlInExternalBrowser } from "@/lib/url-open-routing";
import { ProviderRequirementBanner } from "./ProviderRequirementBanner";

export function MobileAppUpdateBanner({
  install,
}: {
  install: MobileAppInstall;
}) {
  return (
    <ProviderRequirementBanner
      title="Update the bb app"
      description={`${RECOMMENDED_MOBILE_APP.updateReason} ${RECOMMENDED_MOBILE_APP.updateBenefit}`}
      action={
        <Button
          type="button"
          size="sm"
          className="h-8 shrink-0 px-3"
          onClick={() => openUrlInExternalBrowser(install.downloadUrl)}
        >
          Get the latest app
        </Button>
      }
    />
  );
}
