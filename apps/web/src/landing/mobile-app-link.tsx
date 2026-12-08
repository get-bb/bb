import { mobileAppDownloads } from "@bb/domain/mobile-app";
import type { ReactNode } from "react";

import { trackLandingEvent } from "./analytics";
import type { CtaPlacement, MobileAppPlatform } from "./site";

export function MobileAppLink({
  placement,
  platform,
  className,
  children,
}: {
  placement: CtaPlacement;
  platform: MobileAppPlatform;
  className?: string;
  children: ReactNode;
}) {
  return (
    <a
      className={className}
      href={mobileAppDownloads[platform]}
      onClick={() =>
        trackLandingEvent({
          name: "landing_mobile_app_clicked",
          properties: { placement, platform },
        })
      }
    >
      {children}
    </a>
  );
}

export function MobileAppLinks({ placement }: { placement: CtaPlacement }) {
  return (
    <p className="install-phone">
      Also on your phone:{" "}
      <MobileAppLink placement={placement} platform="ios">
        iPhone
      </MobileAppLink>
      <span aria-hidden="true"> · </span>
      <MobileAppLink placement={placement} platform="android">
        Android
      </MobileAppLink>
    </p>
  );
}
