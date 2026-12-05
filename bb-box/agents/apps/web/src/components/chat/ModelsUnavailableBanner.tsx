// agents: the deployment offers no models, so nothing can be sent: said over the timeline until
// dismissed (the provider status banner, for Agents' one provider in its "error" state).
import { memo } from "react";
import { Banner } from "@astryxdesign/core/Banner";
import { Tooltip } from "@astryxdesign/core/Tooltip";

import { AGENTS_PROVIDER_NAME } from "../../models";

export const MODELS_UNAVAILABLE_TITLE = `${AGENTS_PROVIDER_NAME} provider status`;
export const MODELS_UNAVAILABLE_MESSAGE = `${AGENTS_PROVIDER_NAME} provider is unavailable.`;

export const ModelsUnavailableBanner = memo(function ModelsUnavailableBanner({
  onDismiss,
  unavailable,
}: {
  onDismiss: () => void;
  unavailable: boolean;
}) {
  if (!unavailable) {
    return null;
  }
  return (
    <div className="pointer-events-auto mx-auto w-fit max-w-[min(48rem,calc(100%-2rem))] pt-3">
      <Banner
        status="error"
        role="alert"
        elevation="med"
        title={MODELS_UNAVAILABLE_TITLE}
        description={
          <Tooltip
            content={
              <span className="whitespace-pre-wrap">
                {MODELS_UNAVAILABLE_MESSAGE}
              </span>
            }
          >
            <div className="line-clamp-3">{MODELS_UNAVAILABLE_MESSAGE}</div>
          </Tooltip>
        }
        isDismissable
        onDismiss={onDismiss}
        dismissLabel={`Dismiss ${AGENTS_PROVIDER_NAME} provider error`}
      />
    </div>
  );
});
