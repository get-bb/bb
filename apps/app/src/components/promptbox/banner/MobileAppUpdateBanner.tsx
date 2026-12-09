import { Button } from "@bb/shared-ui/button";
import { Icon } from "@bb/shared-ui/icon";
import {
  RECOMMENDED_MOBILE_APP,
  type MobileAppInstall,
} from "@/lib/native-shell/mobile-app-update";
import { openUrlInExternalBrowser } from "@/lib/url-open-routing";
import { ProviderRequirementBanner } from "./ProviderRequirementBanner";

export function MobileAppUpdateExplanation() {
  return (
    <>
      {RECOMMENDED_MOBILE_APP.updateReason}{" "}
      {RECOMMENDED_MOBILE_APP.updateBenefit}{" "}
      <a
        href={RECOMMENDED_MOBILE_APP.learnMoreUrl}
        target="_blank"
        rel="noreferrer"
        className="rounded-sm whitespace-nowrap underline underline-offset-2 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
        onClick={(event) => {
          event.preventDefault();
          openUrlInExternalBrowser(RECOMMENDED_MOBILE_APP.learnMoreUrl);
        }}
      >
        Learn more
        <Icon
          name="ExternalLink"
          className="ml-0.5 inline-block size-3 align-[-0.0625em]"
          aria-hidden
        />
      </a>
    </>
  );
}

export function MobileAppUpdateBanner({
  install,
}: {
  install: MobileAppInstall;
}) {
  return (
    <ProviderRequirementBanner
      title="Update the bb app"
      description={<MobileAppUpdateExplanation />}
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
