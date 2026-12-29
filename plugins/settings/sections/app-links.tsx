import { useId } from "react";
import { Button } from "@bb/shared-ui/button";
import { Icon } from "@bb/shared-ui/icon";
import { toast } from "sonner";
import { SettingsWithControl } from "@bb/shared-ui/settings-section";
import { useObserve, useService } from "@get-bb/plugin/app";
import { LocalSettings } from "@get-bb/plugin/bb-only";

export function AppLinksSetting() {
  const listLabelId = useId();
  const { appLinks } = useService(LocalSettings);
  const approvals = useObserve(appLinks.observe());
  const revoke = async (scheme: string) => {
    try {
      await appLinks.revoke(scheme);
    } catch (error) {
      toast.error("Couldn't remove app link approval", {
        description: error instanceof Error ? error.message : "Try again.",
      });
    }
  };
  return (
    <div className="border-border not-first:border-t not-first:pt-5">
      <SettingsWithControl
        label="App links"
        description="BB asks before opening links like linear:// in another app. Approvals stay on this device and aren't synced."
        controlPlacement="below"
      >
        {approvals.data === undefined && approvals.status !== "error" ? (
          <p className="text-xs text-subtle-foreground">Loading…</p>
        ) : approvals.status === "error" ? (
          <p className="text-xs text-destructive-text">
            {approvals.error.message}
          </p>
        ) : approvals.data.length === 0 ? (
          <p className="text-xs text-subtle-foreground">
            No apps are always allowed.
          </p>
        ) : (
          <div className="space-y-1">
            <p
              id={listLabelId}
              className="text-xs font-medium text-subtle-foreground"
            >
              Always allowed
            </p>
            <ul
              aria-labelledby={listLabelId}
              className="divide-y divide-border"
            >
              {approvals.data.map((scheme) => (
                <li
                  key={scheme}
                  className="flex items-center justify-between gap-3 py-1"
                >
                  <span className="min-w-0 truncate font-mono text-sm">
                    {scheme}:
                  </span>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="-mr-2 size-8 shrink-0 text-subtle-foreground"
                    aria-label={`Remove ${scheme} approval`}
                    onClick={() => {
                      void revoke(scheme);
                    }}
                  >
                    <Icon name="Trash2" className="size-4" />
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </SettingsWithControl>
    </div>
  );
}
