import { useState } from "react";
import { Button } from "@bb/shared-ui/button";
import { COARSE_POINTER_ICON_SIZE_CLASS } from "@bb/shared-ui/coarse-pointer-sizing";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@bb/shared-ui/dropdown-menu";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  SettingsSection,
  SettingsWithControl,
} from "@bb/shared-ui/settings-section";
import {
  SETTINGS_COMPACT_DROPDOWN_TRIGGER_CLASS,
  SETTINGS_DROPDOWN_CONTENT_CLASS,
} from "@bb/shared-ui/settings-dropdown";
import { Navigate } from "@get-bb/plugin";
import { useObserve, useService } from "@get-bb/plugin/app";
import {
  LocalSettings,
  type OpenTarget,
  type OpenTargetChoice,
  type OpenTargets,
} from "@get-bb/plugin/bb-only";
import { Icon as AppIcon, showErrorToast } from "@get-bb/plugin/ui";
import { PluginChoiceSection } from "../shared/plugin-choices";

const LOCAL_EDITOR_INTEGRATION_DOCS_URL =
  "https://github.com/get-bb/bb/blob/main/docs/multiple-devices.md#open-bb-from-another-browser";

function OpenTargetIcon({ target }: { target: OpenTarget }) {
  return target.imageUrl !== null ? (
    <img
      alt=""
      className="size-5 shrink-0 rounded-sm"
      draggable={false}
      src={target.imageUrl}
    />
  ) : (
    <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
      <AppIcon name={target.icon} className="!size-3.5" aria-hidden />
    </span>
  );
}

function OpenTargetControl({
  choice: { options, selected },
  emptyDescription,
  label,
  onChoose,
}: {
  choice: OpenTargetChoice;
  emptyDescription: string;
  label: string;
  onChoose: (id: string) => void;
}) {
  return (
    <SettingsWithControl label={label}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            className={SETTINGS_COMPACT_DROPDOWN_TRIGGER_CLASS}
            aria-label={label}
          >
            <span className="flex min-w-0 items-center gap-2">
              {selected ? <OpenTargetIcon target={selected} /> : null}
              <span className="min-w-0 truncate">
                {selected?.label ?? "Unavailable"}
              </span>
            </span>
            <Icon
              name="ChevronDown"
              className="size-3.5 text-muted-foreground"
            />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className={SETTINGS_DROPDOWN_CONTENT_CLASS}
        >
          {options.length === 0 ? (
            <div
              role="note"
              className="px-2 py-[0.3125rem] text-xs leading-snug text-foreground"
            >
              {emptyDescription}
            </div>
          ) : (
            options.map((target) => (
              <DropdownMenuItem
                key={target.id}
                onSelect={() => onChoose(target.id)}
              >
                <OpenTargetIcon target={target} />
                <span className="min-w-0 truncate">{target.label}</span>
                <Icon
                  name="Check"
                  className={cn(
                    "ml-auto",
                    selected?.id !== target.id && "opacity-0",
                    COARSE_POINTER_ICON_SIZE_CLASS,
                  )}
                />
              </DropdownMenuItem>
            ))
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </SettingsWithControl>
  );
}

async function requestLocalOpenTargetAccess(
  onRequestAccess: () => Promise<boolean>,
  setPending: (pending: boolean) => void,
): Promise<void> {
  setPending(true);
  try {
    await onRequestAccess();
  } catch (error) {
    showErrorToast({
      error,
      fallbackMessage: "Failed to connect to bb on this device",
    });
  } finally {
    setPending(false);
  }
}

export function DefaultAppsSection({
  targets,
  onChoose,
  onOpenUrl,
  onRequestAccess,
}: {
  targets: OpenTargets | undefined;
  onChoose: (kind: "directory" | "file", id: string) => void;
  onOpenUrl: (url: string) => void;
  onRequestAccess: () => Promise<boolean>;
}) {
  const [accessRequestPending, setAccessRequestPending] = useState(false);

  if (targets === undefined || targets.access === "unavailable") return null;

  const handleRequestAccess = () =>
    requestLocalOpenTargetAccess(onRequestAccess, setAccessRequestPending);

  if (!targets.connected) {
    const accessDenied = targets.access === "denied";
    const accessAvailable = targets.access === "available";
    const descriptionText = accessDenied
      ? "Your browser blocked access to bb on this device. Allow local network access for this site in browser settings, then reload bb."
      : accessAvailable
        ? "bb couldn’t connect to its local editor helper. Make sure the bb desktop app or CLI is running on this device, then retry. If it is already running, a remote browser origin may need to be configured."
        : "Connect this browser to bb on this device so it can discover installed editors. bb only contacts the local helper after you choose Enable; your browser may ask for local network access.";
    const buttonLabel = accessRequestPending
      ? accessAvailable
        ? "Retrying…"
        : "Enabling…"
      : accessDenied
        ? "Blocked"
        : accessAvailable
          ? "Retry"
          : "Enable";

    return (
      <SettingsSection title="Default apps">
        <SettingsWithControl
          label="Local editor integration"
          description={
            <>
              {descriptionText}{" "}
              <a
                href={LOCAL_EDITOR_INTEGRATION_DOCS_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-0.5 rounded-sm underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                onClick={(event) => {
                  event.preventDefault();
                  onOpenUrl(LOCAL_EDITOR_INTEGRATION_DOCS_URL);
                }}
              >
                Setup guide
                <Icon
                  name="ExternalLink"
                  className="size-3 shrink-0"
                  aria-hidden
                />
              </a>
            </>
          }
        >
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={accessRequestPending || accessDenied}
            onClick={() => void handleRequestAccess()}
          >
            {buttonLabel}
          </Button>
        </SettingsWithControl>
      </SettingsSection>
    );
  }

  return (
    <SettingsSection title="Default apps">
      <div className="space-y-5">
        <OpenTargetControl
          label="Directory default"
          emptyDescription="No local app can open directories."
          choice={targets.directory}
          onChoose={(id) => onChoose("directory", id)}
        />
        <OpenTargetControl
          label="File default"
          emptyDescription="No local app can open files."
          choice={targets.file}
          onChoose={(id) => onChoose("file", id)}
        />
      </div>
    </SettingsSection>
  );
}

export default function FilesSettings() {
  const { openTargets } = useService(LocalSettings);
  const navigate = useService(Navigate);
  return (
    <>
      <DefaultAppsSection
        targets={useObserve(openTargets.observe()).data}
        onChoose={openTargets.choose}
        onOpenUrl={(url) => navigate.openUrl(url)}
        onRequestAccess={openTargets.requestAccess}
      />
      <PluginChoiceSection
        group="fileOpeners"
        title="File openers"
        description="Automatically use matching plugins, or choose a viewer for each file type. Right-click a file link for a one-off choice."
      />
    </>
  );
}
