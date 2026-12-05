import { Button } from "@bb/shared-ui/button";
import { useState } from "react";
import { toast } from "sonner";
import { CURATED_PLUGIN_MARKETPLACE_NAME } from "@bb/server-contract";
import { splitPluginDisplayName } from "@bb/domain/plugin-display-name";
import { RadioGroup, RadioGroupItem } from "@bb/shared-ui/radio-group";
import {
  ResourceDefinitionSection,
  ResourceDetailPage,
  ResourceDetailStack,
  ResourceOverflowMenu,
  type ResourceOverflowMenuItem,
} from "@bb/shared-ui/resource-list";
import { PluginNameTag } from "./PluginNameTag";
import { PluginCardAuthorAvatar } from "./PluginCard";
import {
  CatalogEntryIconChip,
  pluginInstallCountPresentation,
} from "./plugin-ui";
import {
  PluginMarketplaceByline,
  PluginMoreFromAuthorSection,
  PluginMarketplaceListingSections,
} from "./PluginMarketplaceListing";
import { PluginCatalogInstallControl } from "./PluginCatalogInstallControl";
import {
  useCatalogEntryInstallJob,
  useCancelPluginInstallJob,
  type ActivePluginInstallJob,
} from "./install-jobs";
import { catalogEntryInstallBlocker } from "./installed-plugin-catalog";
import type { PluginCatalogSearchEntry } from "./data";
import {
  PluginBannerBar,
  PluginBannerOpenButton,
} from "./plugin-detail-banner";
function pluginMarketplaceUrl({
  marketplace,
  entryId,
}: {
  marketplace: string | null;
  entryId: string | null;
}): string | null {
  if (marketplace !== CURATED_PLUGIN_MARKETPLACE_NAME || entryId === null) {
    return null;
  }
  return `https://getbb.app/marketplace/${encodeURIComponent(entryId)}`;
}

function copyMarketplaceLinkItems(
  url: string | null,
): ResourceOverflowMenuItem[] {
  if (url === null) return [];
  return [
    {
      label: "Copy marketplace link",
      icon: "Copy",
      onSelect: () =>
        void navigator.clipboard.writeText(url).then(
          () => toast.success("Marketplace link copied"),
          () => toast.error("Failed to copy marketplace link."),
        ),
    },
  ];
}

function PluginListingPicker({
  entry,
  selectedMarketplace,
  onSelect,
}: {
  entry: PluginCatalogSearchEntry;
  selectedMarketplace: string;
  onSelect: (marketplace: string) => void;
}) {
  return (
    <ResourceDefinitionSection label="Install from">
      <RadioGroup
        value={selectedMarketplace}
        onValueChange={onSelect}
        aria-label={`Marketplace to install ${entry.displayName} from`}
      >
        {entry.listings.map((listing) => {
          const id = `plugin-listing-${listing.marketplace}`;
          return (
            <label
              key={listing.marketplace}
              htmlFor={id}
              className="flex min-w-0 cursor-pointer items-start gap-2.5"
            >
              <RadioGroupItem
                id={id}
                value={listing.marketplace}
                className="mt-0.5 shrink-0"
              />
              <span className="min-w-0 space-y-0.5">
                <span className="block text-sm text-foreground">
                  {listing.marketplaceDisplayName}
                </span>
                <span className="block break-all font-mono text-2xs text-subtle-foreground">
                  {listing.source}
                </span>
              </span>
            </label>
          );
        })}
      </RadioGroup>
    </ResourceDefinitionSection>
  );
}

export function selectedListingEntry(
  entry: PluginCatalogSearchEntry,
  marketplace: string,
): PluginCatalogSearchEntry {
  const listing = entry.listings.find(
    (candidate) => candidate.marketplace === marketplace,
  );
  if (listing === undefined || listing.marketplace === entry.marketplace) {
    return entry;
  }
  return {
    ...entry,
    entryId: listing.entryId,
    marketplace: listing.marketplace,
    marketplaceDisplayName: listing.marketplaceDisplayName,
    publisherLabel: listing.publisherLabel,
    official: listing.official,
    source: listing.source,
  };
}

interface DetailProps {
  entry: PluginCatalogSearchEntry;
  onInstall: (entry: PluginCatalogSearchEntry) => void;
  onManage?: (id: string) => void;
  onUninstall?: (entry: PluginCatalogSearchEntry) => void;
  catalogEntries: readonly PluginCatalogSearchEntry[];
  onOpenPlugin: (pluginId: string) => void;
}
export function CatalogPluginDetail(props: DetailProps) {
  const installJob = useCatalogEntryInstallJob(props.entry);
  const { mutate: cancelInstall } = useCancelPluginInstallJob();
  return (
    <CatalogPluginDetailView
      {...props}
      installJob={installJob}
      cancelInstall={cancelInstall}
    />
  );
}
export function CatalogPluginDetailView({
  entry,
  onInstall,
  onUninstall,
  onManage,
  catalogEntries,
  onOpenPlugin,
  installJob,
  cancelInstall,
}: DetailProps & {
  installJob: ActivePluginInstallJob | null;
  cancelInstall: (id: string) => void;
}) {
  const presentation = pluginInstallCountPresentation(entry);
  const count = presentation?.tone === "count" ? presentation : undefined;
  const installBlocker = catalogEntryInstallBlocker(entry);

  const [selectedMarketplace, setSelectedMarketplace] = useState(
    entry.marketplace,
  );
  const overflowItems = copyMarketplaceLinkItems(pluginMarketplaceUrl(entry));
  const entryTitle = splitPluginDisplayName(entry.displayName);
  return (
    <ResourceDetailPage
      maxWidthClassName="max-w-5xl"
      leading={<CatalogEntryIconChip entry={entry} compact />}
      leadingClassName="size-6"
      title={entryTitle.name}
      titleMeta={
        entryTitle.tag ? <PluginNameTag tag={entryTitle.tag} /> : undefined
      }
      metadataLeading={<PluginCardAuthorAvatar entry={entry} />}
      metadata={<PluginMarketplaceByline entry={entry} />}
      actions={
        <>
          {entry.installed ? (
            <>
              <PluginCatalogInstallControl
                displayName={entry.displayName}
                installed
                included={entry.source.startsWith("builtin:")}
                count={count}
                onUninstall={onUninstall && (() => onUninstall(entry))}
              />
              {onManage && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => onManage(entry.pluginId)}
                >
                  Manage
                </Button>
              )}
            </>
          ) : (
            <PluginCatalogInstallControl
              displayName={entry.displayName}
              installed={false}
              showLabel
              disabled={installBlocker !== null}
              unavailableReason={installBlocker}
              count={count}
              onInstall={() =>
                onInstall(selectedListingEntry(entry, selectedMarketplace))
              }
              installJob={installJob}
              onCancelInstall={cancelInstall}
            />
          )}
        </>
      }
      overflowMenu={
        overflowItems.length === 0 ? undefined : (
          <ResourceOverflowMenu
            label={`${entry.displayName} actions`}
            items={overflowItems}
          />
        )
      }
    >
      <ResourceDetailStack>
        <PluginMarketplaceListingSections entry={entry} />
        {entry.listings.length > 1 ? (
          <PluginListingPicker
            entry={entry}
            selectedMarketplace={selectedMarketplace}
            onSelect={setSelectedMarketplace}
          />
        ) : null}
        <PluginMoreFromAuthorSection
          entry={entry}
          catalogEntries={catalogEntries}
          onOpenPlugin={onOpenPlugin}
        />
      </ResourceDetailStack>
    </ResourceDetailPage>
  );
}

export function CatalogPluginDetailBanner({
  entry,
  onOpenPlugin,
}: {
  entry: PluginCatalogSearchEntry;
  onOpenPlugin: (pluginId: string) => void;
}) {
  if (entry.incompatibleReason !== null) {
    return (
      <PluginBannerBar
        tone="warning"
        icon="AlertTriangle"
        title="Update bb to install this plugin"
        detail={entry.incompatibleReason}
      />
    );
  }
  if (entry.conflictingInstallSource === null) return null;
  return (
    <PluginBannerBar
      tone="warning"
      icon="AlertTriangle"
      title="Another plugin uses this ID"
      detail={`remove the installed “${entry.pluginId}” to install this one.`}
      action={
        <PluginBannerOpenButton
          label="View installed plugin"
          onClick={() => onOpenPlugin(entry.pluginId)}
        />
      }
    />
  );
}
