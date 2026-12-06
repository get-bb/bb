import { Link } from "react-router-dom";
import type { ProviderInfo } from "@bb/domain";
import { Button } from "@bb/shared-ui/button";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import { PluginIcon } from "@/components/plugin/PluginIcon";
import { getSettingsTargetPath } from "@/components/settings/settings-sections";
import { BbLogo } from "@/components/ui/bb-logo";
import type { SplitIntentProps } from "@/lib/define-split";
import { getProviderIconInfo, ProviderIconMark } from "@/lib/provider-icon";
import {
  sidebarUpdateButtonLabel,
  type SidebarBbUpdate,
  type SidebarUpdateModel,
  type SidebarUpdateRow,
} from "./sidebar-update-model";

const UPDATE_CARD_ICON_CLASS = "size-3.5 max-md:pointer-coarse:size-4";

const UPDATE_CARD_LINK_CLASS = cn(
  "shrink-0 cursor-pointer text-foreground underline decoration-muted-foreground/60 underline-offset-3 hover:decoration-current",
  "max-md:pointer-coarse:-my-3 max-md:pointer-coarse:py-3",
);

const UPDATE_CARD_BUTTON_CLASS =
  "mt-3 h-7 w-full max-md:pointer-coarse:mt-4 max-md:pointer-coarse:h-9";

export function sidebarUpdateAllLabel(model: SidebarUpdateModel): string {
  if (model.startableCount === 0) return "Updating…";
  if (model.retryOnly) return "Try again";
  const startable = model.rows.filter((row) =>
    row.kind === "provider" ? row.start !== null : row.startable,
  );
  const count = startable.length;
  const hasProviders = startable.some((row) => row.kind === "provider");
  const hasPlugins = startable.some((row) => row.kind === "plugin");
  const noun =
    hasProviders && hasPlugins
      ? "CLIs and plugins"
      : hasProviders
        ? count === 1
          ? "agent CLI"
          : "agent CLIs"
        : count === 1
          ? "plugin"
          : "plugins";
  return `Update ${String(count)} ${noun}`;
}

export interface SidebarUpdateCardProps {
  model: SidebarUpdateModel;
  providers: readonly ProviderInfo[] | null;
  restartPending: boolean;
  restartIntentProps: SplitIntentProps;
  onDetails: () => void;
  onUpdateAll: () => void;
  onRestartBb: () => void;
  onSkip: () => void;
}

export function SidebarUpdateCard({
  model,
  providers,
  restartPending,
  restartIntentProps,
  onDetails,
  onUpdateAll,
  onRestartBb,
  onSkip,
}: SidebarUpdateCardProps) {
  return (
    <>
      <div className="mb-3 flex items-center gap-3 text-muted-foreground max-md:pointer-coarse:mb-4">
        <span className="min-w-0 flex-1 truncate">
          {sidebarUpdateButtonLabel(model)}
        </span>
        <Link
          to={getSettingsTargetPath({ section: "updates" })}
          onClick={onDetails}
          className={UPDATE_CARD_LINK_CLASS}
        >
          Details
        </Link>
        {model.updating ? null : (
          <button
            type="button"
            onClick={onSkip}
            className={UPDATE_CARD_LINK_CLASS}
          >
            Skip
          </button>
        )}
      </div>
      {model.bb === null ? null : (
        <SidebarBbUpdateSection
          bb={model.bb}
          restartPending={restartPending}
          restartIntentProps={restartIntentProps}
          onRestart={onRestartBb}
        />
      )}
      {model.bb !== null && model.rows.length > 0 ? (
        <div className="-mx-3 my-3 border-t border-border max-md:pointer-coarse:-mx-4" />
      ) : null}
      {model.rows.length === 0 ? null : (
        <>
          <ul className="space-y-0.5" aria-label="Updates">
            {model.rows.map((row) => (
              <SidebarUpdateRowItem
                key={row.key}
                row={row}
                providers={providers}
              />
            ))}
          </ul>
          <Button
            size="sm"
            className={UPDATE_CARD_BUTTON_CLASS}
            disabled={model.startableCount === 0}
            onClick={onUpdateAll}
          >
            {sidebarUpdateAllLabel(model)}
          </Button>
        </>
      )}
    </>
  );
}

function SidebarBbUpdateSection({
  bb,
  restartPending,
  restartIntentProps,
  onRestart,
}: {
  bb: SidebarBbUpdate;
  restartPending: boolean;
  restartIntentProps: SplitIntentProps;
  onRestart: () => void;
}) {
  return (
    <section aria-label="bb update">
      <div className="flex items-center gap-1.5 max-md:pointer-coarse:gap-2">
        <BbLogo className={UPDATE_CARD_ICON_CLASS} />
        <span className="text-sm font-medium max-md:pointer-coarse:text-base">
          {bb.version === null ? "bb update" : `bb ${bb.version}`}
        </span>
        {bb.currentVersion === null || bb.version === null ? null : (
          <span className="truncate font-mono text-muted-foreground">
            from {bb.currentVersion}
          </span>
        )}
      </div>
      <div className="mt-2 flex items-center gap-1.5 text-muted-foreground max-md:pointer-coarse:gap-2">
        <Icon
          name={bb.restarting ? "Loading" : "Clock"}
          className={cn(
            "size-3 shrink-0 max-md:pointer-coarse:size-3.5",
            bb.restarting && "animate-spin",
          )}
        />
        <span className="min-w-0 flex-1 truncate">
          {bb.restarting
            ? "Restarting into the update…"
            : bb.installsWhenIdle
              ? "Installs itself when you're idle"
              : "Installs when bb restarts"}
        </span>
      </div>
      {!bb.canRestart || bb.restarting ? null : (
        <Button
          {...restartIntentProps}
          variant="outline"
          size="sm"
          className={UPDATE_CARD_BUTTON_CLASS}
          disabled={restartPending}
          onClick={onRestart}
        >
          {bb.version === null
            ? "Restart bb now"
            : `Restart into bb ${bb.version} now`}
        </Button>
      )}
    </section>
  );
}

function SidebarUpdateRowItem({
  row,
  providers,
}: {
  row: SidebarUpdateRow;
  providers: readonly ProviderInfo[] | null;
}) {
  return (
    <li
      data-update-row={row.key}
      data-state={row.state}
      className={cn(
        "flex h-6 items-center gap-2 max-md:pointer-coarse:h-8",
        row.state === "failed" && "text-muted-foreground",
      )}
    >
      <span
        className={cn(
          UPDATE_CARD_ICON_CLASS,
          "flex shrink-0 items-center justify-center",
        )}
      >
        {row.kind === "provider" ? (
          <SidebarProviderMark
            providerId={row.provider}
            providers={providers}
          />
        ) : (
          <PluginIcon
            pluginId={row.pluginId}
            icon={row.icon}
            fallbackIcon="Plug02"
            className={UPDATE_CARD_ICON_CLASS}
          />
        )}
      </span>
      <span className="min-w-0 truncate">{row.label}</span>
      <span className="ml-auto flex shrink-0 items-center gap-1 text-muted-foreground tabular-nums">
        {row.state === "updating" ? (
          <>
            <Icon name="Loading" className="size-3 animate-spin" />
            Updating
          </>
        ) : row.state === "failed" ? (
          "Failed · try again"
        ) : (
          row.detail
        )}
      </span>
    </li>
  );
}

function SidebarProviderMark({
  providerId,
  providers,
}: {
  providerId: string;
  providers: readonly ProviderInfo[] | null;
}) {
  const provider =
    providers?.find((candidate) => candidate.id === providerId) ?? null;
  const iconInfo = getProviderIconInfo("agent", providerId, provider);
  if (iconInfo === undefined) return null;
  return provider === null ? (
    <iconInfo.icon className={UPDATE_CARD_ICON_CLASS} />
  ) : (
    <ProviderIconMark
      provider={provider}
      icon={iconInfo.icon}
      className={UPDATE_CARD_ICON_CLASS}
    />
  );
}
