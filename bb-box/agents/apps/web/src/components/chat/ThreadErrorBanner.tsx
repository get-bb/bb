import type { OrchestrationV2ProviderFailureClass } from "@bb-box/agents-shared/types";
import { memo } from "react";
import { Banner } from "@astryxdesign/core/Banner";
import { ExpandableText } from "../settings/ExpandableText";

export function getThreadErrorBannerMessage(error: string): string {
  let payload: unknown;
  try {
    payload = JSON.parse(error);
  } catch {
    return error;
  }
  if (
    typeof payload !== "object" ||
    payload === null ||
    !("error" in payload)
  ) {
    return error;
  }
  const nestedError = payload.error;
  if (
    typeof nestedError !== "object" ||
    nestedError === null ||
    !("message" in nestedError)
  ) {
    return error;
  }
  return typeof nestedError.message === "string" &&
    nestedError.message.trim().length > 0
    ? nestedError.message
    : error;
}

export function getThreadErrorBannerKey(
  threadKey: string,
  error: string | null,
): string | null {
  return error === null ? null : `${threadKey}\u0000${error}`;
}

export function shouldShowThreadErrorBanner(
  threadKey: string,
  error: string | null,
  isDismissed: boolean,
): boolean {
  return getThreadErrorBannerKey(threadKey, error) !== null && !isDismissed;
}

const sessionDismissedThreadErrorBannerKeys = new Set<string>();

export function dismissThreadErrorBannerForSession(
  bannerKey: string | null,
): void {
  if (bannerKey !== null) {
    sessionDismissedThreadErrorBannerKeys.add(bannerKey);
  }
}

export function isThreadErrorBannerDismissedForSession(
  bannerKey: string | null,
): boolean {
  return (
    bannerKey !== null && sessionDismissedThreadErrorBannerKeys.has(bannerKey)
  );
}

export const ThreadErrorBanner = memo(function ThreadErrorBanner({
  error,
  onDismiss,
  errorClass,
}: {
  error: string | null;
  errorClass?: OrchestrationV2ProviderFailureClass | null;
  onDismiss?: () => void;
}) {
  if (!error) return null;
  const status = errorClass === "usage_limit" ? "warning" : "error";
  return (
    <div className="pointer-events-auto mx-auto w-fit max-w-[min(48rem,calc(100%-2rem))] pt-3">
      <Banner
        // A new error is a new banner: Banner hides itself once dismissed.
        key={error}
        status={status}
        data-variant={status}
        elevation="med"
        {...{
          title: (
            <ExpandableText
              className="font-normal"
              text={error}
              collapsedText={getThreadErrorBannerMessage(error)}
            />
          ),
        }}
        isDismissable={onDismiss !== undefined}
        {...(onDismiss ? { onDismiss, dismissLabel: "Dismiss error" } : {})}
      />
    </div>
  );
});
