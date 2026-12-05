import { PluginNameTag } from "@/components/plugin/management/PluginNameTag";
import { splitPluginDisplayName } from "@bb/domain/plugin-display-name";
import { useSyncExternalStore, type ReactNode } from "react";
import {
  ResourceActionButton,
  ResourceActivitySection,
  ResourceDefinitionSection,
  ResourceDetailPage,
  ResourceDetailReleaseSection,
  ResourceDetailStack,
  ResourceListState,
  ResourceOverflowMenu,
  type ResourceOverflowMenuItem,
} from "@bb/shared-ui/resource-list";
import { Switch } from "@bb/shared-ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@bb/shared-ui/tooltip";
import { formatHomePathForDisplay } from "@bb/shared-ui/lib/utils";
import { Icon } from "@bb/shared-ui/icon";
import { Link, useNavigate } from "react-router-dom";
import {
  pluginRuntimeStatusPresentation,
  pluginHasUpdateSurfaces,
  reviewableRangeUpgrade,
} from "@/components/plugin/management/plugin-status";
import {
  PluginDetailReleaseControl,
  PluginDetailReleaseStatus,
} from "@/components/plugin/management/PluginUpdatesCard";
import {
  formatAbsoluteDate,
  PluginLogo,
} from "@/components/plugin/management/plugin-ui";
import {
  PluginHealthBanner,
  PluginIncludes,
  PluginSchedules,
  PluginServices,
} from "@/components/tools/PluginCapabilities";
import {
  usePluginSource,
  usePluginUpdateCheck,
} from "@/hooks/queries/plugin-catalog-queries";
import type { PluginListItem } from "@/hooks/queries/plugin-settings-queries";
import {
  getPluginFrontendDiagnostics,
  subscribePluginFrontendDiagnostics,
  type PluginFrontendDiagnostic,
} from "@/lib/plugin-frontend";
import { usePluginSlotKind } from "@/lib/plugin-slots";
import { useClipboardCopy } from "@/lib/clipboard";
import { getSettingsTargetPath } from "@/components/settings/settings-sections";

export function pluginIsLocalSource(plugin: PluginListItem): boolean {
  return plugin.source.startsWith("path:");
}

export function pluginRemovalLabel(plugin: PluginListItem): string {
  return pluginIsLocalSource(plugin) ? "Remove from bb" : "Uninstall";
}

export function pluginRemovalDescription(plugin: PluginListItem): string {
  return pluginIsLocalSource(plugin)
    ? `Remove "${plugin.id}" from bb and delete its settings, secrets, stored files, and schedules? Its source files stay on disk. To move it to another directory, install the new path instead; that keeps its settings.`
    : `Uninstall "${plugin.id}" and delete its managed files, settings, secrets, stored files, and schedules?`;
}

function PluginLocalSource({
  path,
  notice,
  openDisabled,
  onOpen,
}: {
  path: string;
  notice: string | null;
  openDisabled: boolean;
  onOpen: () => void;
}) {
  const { copied, copy } = useClipboardCopy({
    text: path,
    errorMessage: "Failed to copy path.",
  });

  return (
    <ResourceDefinitionSection label="Source">
      <div className="flex min-w-0 items-center gap-3">
        <Icon
          name="Folder"
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden
        />
        <div className="min-w-0 flex-1">
          <TooltipProvider delayDuration={250}>
            <Tooltip>
              <TooltipTrigger asChild>
                <span
                  tabIndex={0}
                  className="block truncate rounded-sm font-mono text-xs text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  {formatHomePathForDisplay(path)}
                </span>
              </TooltipTrigger>
              <TooltipContent className="max-w-sm break-all">
                {path}
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <ResourceActionButton
            label="Open source"
            icon="ExternalLink"
            disabled={openDisabled}
            disabledReason={openDisabled ? "No editor configured" : undefined}
            onClick={onOpen}
          />
          <ResourceActionButton
            label={`Copy plugin path: ${path}`}
            tooltipLabel={copied ? "Copied" : "Copy path"}
            icon={copied ? "Check" : "Copy"}
            onClick={() => void copy()}
          />
        </div>
      </div>
      {notice === null ? null : (
        <p
          className="mt-2 flex items-start gap-1.5 text-2xs leading-snug text-subtle-foreground"
          data-testid="plugin-source-notice"
        >
          <Icon name="Info" className="mt-0.5 size-3 shrink-0" aria-hidden />
          <span className="min-w-0 break-words">{notice}</span>
        </p>
      )}
    </ResourceDefinitionSection>
  );
}

function pluginHealthBannerState(
  plugin: PluginListItem,
  frontendDiagnostic: PluginFrontendDiagnostic | undefined,
): { plugin: PluginListItem } | null {
  if (!plugin.enabled) return null;
  if (pluginRuntimeStatusPresentation(plugin) !== null) return { plugin };

  if (pluginFrontendDiagnosticRequiresFailureBanner(frontendDiagnostic)) {
    return {
      plugin: {
        ...plugin,
        status: "error",
        statusDetail: null,
      },
    };
  }
  return null;
}

export function pluginFrontendDiagnosticRequiresFailureBanner(
  diagnostic: PluginFrontendDiagnostic | undefined,
): boolean {
  return diagnostic?.status === "failed";
}

export function PluginDetailBanners({
  plugin,
  configurationPath,
}: {
  plugin: PluginListItem;
  configurationPath?: string;
}) {
  const frontendDiagnostics = useSyncExternalStore(
    subscribePluginFrontendDiagnostics,
    getPluginFrontendDiagnostics,
    getPluginFrontendDiagnostics,
  );
  const frontendDiagnostic = frontendDiagnostics.get(plugin.id);
  const banner = pluginHealthBannerState(plugin, frontendDiagnostic);
  return banner === null ? null : (
    <PluginHealthBanner
      plugin={banner.plugin}
      configurationPath={configurationPath}
      runtimeStatus={pluginRuntimeStatusPresentation(banner.plugin)}
    />
  );
}

function PluginDetailMetadataItem({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0 space-y-1">
      <dt className="text-2xs font-medium text-subtle-foreground">{label}</dt>
      <dd className="min-w-0 text-xs text-foreground">{children}</dd>
    </div>
  );
}

export function PluginDetail({
  isLoading,
  plugin,
  pending,
  openSourceDisabled,
  onToggle,
  onEdit,
  onOpenSource,
  onDelete,
  marketplacePath,
  onConfigure,
  configurationPath,
}: {
  isLoading: boolean;
  plugin: PluginListItem | null;
  pending: boolean;
  openSourceDisabled: boolean;
  onToggle: (plugin: PluginListItem) => void;
  onEdit: (plugin: PluginListItem) => void;
  onOpenSource: (plugin: PluginListItem) => void;
  onDelete: (plugin: PluginListItem) => void;
  marketplacePath?: string;
  onConfigure?: () => void;
  configurationPath?: string;
}) {
  const navigate = useNavigate();
  const settingsSections = usePluginSlotKind("settingsSections");
  const sourceQuery = usePluginSource(plugin?.id ?? "", {
    enabled: plugin !== null && !plugin.source.startsWith("builtin:"),
  });
  usePluginUpdateCheck(plugin?.id ?? null, {
    enabled: plugin !== null && pluginHasUpdateSurfaces(plugin),
  });
  if (isLoading) {
    return (
      <ResourceListState
        state="loading"
        message="Loading plugins"
        layout="detail"
        maxWidthClassName="max-w-5xl"
      />
    );
  }

  if (plugin === null) {
    return (
      <ResourceListState
        state="empty"
        message="Plugin not found."
        layout="detail"
        maxWidthClassName="max-w-5xl"
      />
    );
  }

  const hasUpdateManagement = pluginHasUpdateSurfaces(plugin);
  const canEditSource = pluginIsLocalSource(plugin);
  const updatesWithBb = plugin.source.startsWith("builtin:");
  const installedAt = sourceQuery.data?.installedAt ?? null;
  const installedValue = updatesWithBb
    ? "Updates with bb"
    : installedAt !== null
      ? formatAbsoluteDate(installedAt)
      : sourceQuery.isPending
        ? "Loading…"
        : "Install date unavailable";
  const hasReleaseControl =
    hasUpdateManagement &&
    (plugin.updateState.availableVersion !== null ||
      reviewableRangeUpgrade(plugin) !== null);
  const hasReleaseUpdate =
    hasUpdateManagement &&
    (plugin.updateState.availableVersion !== null ||
      plugin.updateState.blockedVersion !== null ||
      plugin.updateState.rangeUpgrade !== null ||
      plugin.updateState.lastFailure !== null);
  const hasConfiguration =
    plugin.hasSettings ||
    settingsSections.some((section) => section.pluginId === plugin.id);

  const pluginName = plugin.name ?? plugin.id;
  const pluginTitle = splitPluginDisplayName(pluginName);
  const overflowItems: ResourceOverflowMenuItem[] = [
    ...(canEditSource
      ? [
          {
            label: "Edit",
            icon: "Edit" as const,
            disabled: pending,
            onSelect: () => onEdit(plugin),
          },
        ]
      : []),
    {
      label: pluginRemovalLabel(plugin),
      icon: "Trash2" as const,
      tone: "destructive" as const,
      disabled: pending || plugin.provenance === "builtin",
      disabledReason:
        plugin.provenance === "builtin"
          ? "Included with BB; disable this plugin instead."
          : undefined,
      onSelect: () => onDelete(plugin),
    },
  ];
  return (
    <ResourceDetailPage
      maxWidthClassName="max-w-5xl"
      leading={<PluginLogo plugin={plugin} className="size-4" />}
      title={pluginTitle.name}
      titleMeta={
        pluginTitle.tag ? <PluginNameTag tag={pluginTitle.tag} /> : undefined
      }
      metadata={
        marketplacePath === undefined ? undefined : (
          <Link
            to={marketplacePath}
            className="inline-flex items-center gap-1.5 rounded-sm text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <Icon name="Puzzle" className="size-3.5" aria-hidden />
            View in marketplace
          </Link>
        )
      }
      actions={
        hasConfiguration ? (
          <ResourceActionButton
            label={`${pluginName} settings`}
            tooltipLabel="Settings"
            icon="Settings"
            onClick={() => {
              if (onConfigure) {
                onConfigure();
                return;
              }
              void navigate(getSettingsTargetPath({ pluginId: plugin.id }));
            }}
          />
        ) : undefined
      }
      lifecycleControl={
        <Switch
          checked={plugin.enabled}
          disabled={pending}
          aria-label={`${plugin.enabled ? "Disable" : "Enable"} ${pluginName}`}
          onCheckedChange={() => onToggle(plugin)}
        />
      }
      overflowMenu={
        <ResourceOverflowMenu
          label={`${pluginName} actions`}
          items={overflowItems}
        />
      }
    >
      <ResourceDetailStack>
        <section
          className="max-w-prose"
          data-resource-detail-section="overview"
        >
          <p
            className="text-sm leading-relaxed text-foreground"
            data-plugin-summary=""
          >
            {plugin.description ?? "This plugin does not describe itself."}
          </p>
        </section>
        {canEditSource ? (
          <PluginLocalSource
            path={plugin.rootDir}
            notice={plugin.sourceNotice}
            openDisabled={pending || openSourceDisabled}
            onOpen={() => onOpenSource(plugin)}
          />
        ) : null}
        <ResourceDetailReleaseSection
          label="Details"
          actions={
            hasReleaseControl ? (
              <PluginDetailReleaseControl plugin={plugin} />
            ) : undefined
          }
        >
          <dl className="grid grid-cols-2 gap-x-6 gap-y-4">
            <PluginDetailMetadataItem
              label={updatesWithBb ? "Delivery" : "Installed"}
            >
              {installedValue}
            </PluginDetailMetadataItem>
            <PluginDetailMetadataItem label="Version">
              <span className="font-mono">{plugin.version}</span>
            </PluginDetailMetadataItem>
            {plugin.offeredBy === null ? null : (
              <PluginDetailMetadataItem label="Installed by">
                {plugin.offeredBy.installedBy === "source"
                  ? `${plugin.offeredBy.sourceName}, automatically`
                  : `You, from ${plugin.offeredBy.sourceName}`}
              </PluginDetailMetadataItem>
            )}
          </dl>
          {hasReleaseUpdate ? (
            <div className="space-y-1">
              <p className="text-2xs font-medium text-subtle-foreground">
                Update
              </p>
              <PluginDetailReleaseStatus plugin={plugin} />
            </div>
          ) : null}
        </ResourceDetailReleaseSection>
        <PluginIncludes plugin={plugin} configurationPath={configurationPath} />
        {plugin.services.length > 0 ? (
          <ResourceActivitySection label="Background services">
            <PluginServices plugin={plugin} />
          </ResourceActivitySection>
        ) : null}
        {plugin.schedules.length > 0 ? (
          <ResourceActivitySection label="Scheduled jobs">
            <PluginSchedules plugin={plugin} />
          </ResourceActivitySection>
        ) : null}
      </ResourceDetailStack>
    </ResourceDetailPage>
  );
}
