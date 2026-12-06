import { useContext, useEffect } from "react";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import { defineSplit } from "@/lib/define-split";
import { InlinePendingInteractionContext } from "./inline-pending-interaction-context";
import type { ThreadPendingInteractionBannersProps } from "./ThreadPendingInteractionBanner";

export const LazyThreadPendingInteractionBanners =
  defineSplit<ThreadPendingInteractionBannersProps>({
    id: "thread-pending-interaction-banners",
    tier: "intent",
    load: () =>
      import("./ThreadPendingInteractionBanner").then(
        (module) => module.ThreadPendingInteractionBanners,
      ),
    loading: PendingInteractionBannersLoading,
    mountWhen: (props) => props.interactions.length > 0,
  });

export function usePreloadPendingInteractionBanners(
  hasPendingInteraction: boolean,
): void {
  useEffect(() => {
    if (hasPendingInteraction) {
      void LazyThreadPendingInteractionBanners.preload();
    }
  }, [hasPendingInteraction]);
}

function PendingInteractionBannersLoading() {
  const inline = useContext(InlinePendingInteractionContext) !== null;
  return (
    <div
      role="status"
      aria-label="Loading request"
      className={cn(
        "flex min-h-9 items-center gap-2 text-xs text-muted-foreground",
        !inline &&
          "mb-2 rounded-lg border border-border bg-surface-recessed pl-3 pr-1.5",
      )}
    >
      <span
        aria-hidden="true"
        className="size-2 shrink-0 rounded-full bg-attention ring-[3px] ring-surface-attention"
      />
      <Icon name="Loading" className="size-3.5 animate-spin" />
    </div>
  );
}
