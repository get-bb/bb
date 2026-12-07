import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
  type CarouselApi,
} from "@bb/shared-ui/carousel";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  ResourceDefinitionSection,
  ResourceListPanel,
  ResourceRow,
  ResourceRowDetailChevron,
} from "@bb/shared-ui/resource-list";
import type { PluginCatalogSearchEntry } from "@/hooks/queries/plugin-catalog-queries";
import { PluginOverviewMarkdown } from "@/components/plugin/management/PluginOverviewMarkdown";
import { ImageLightbox } from "@/components/ui/image-lightbox";
import { getPluginsRoutePath } from "@/lib/route-paths";
import { PluginCardAuthorName } from "./PluginCard";
import { PluginNameTag } from "./PluginNameTag";
import { splitPluginDisplayName } from "@bb/domain/plugin-display-name";
import { catalogEntryDetailKey } from "./installed-plugin-catalog";
import {
  CatalogEntryIconChip,
  formatUrlLabel,
  pluginCatalogCategoryIconName,
  PluginCategoryIcon,
} from "./plugin-ui";
import {
  entriesByMarketplaceAuthor,
  pluginMarketplaceAuthorKey,
} from "./plugin-marketplace-author";
import { isOfficialMarketplace } from "@/lib/official-plugins";

export function PluginMarketplaceByline({
  entry,
}: {
  entry: Pick<
    PluginCatalogSearchEntry,
    "author" | "marketplace" | "publisherLabel" | "category" | "categoryId"
  >;
}) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className="min-w-0 truncate">
        <PluginCardAuthorName entry={entry} />
      </span>
      {entry.category === undefined ||
      pluginCatalogCategoryIconName(entry.categoryId) === undefined ? null : (
        <span className="flex min-w-0 shrink-[100] items-center gap-1">
          <PluginCategoryIcon
            categoryId={entry.categoryId}
            className="size-3"
          />
          <Link
            to={{
              pathname: getPluginsRoutePath(),
              search: new URLSearchParams({
                shelf: `category:${entry.categoryId}`,
              }).toString(),
            }}
            aria-label={`Browse ${entry.category} plugins`}
            className="min-w-0 truncate rounded-sm underline decoration-border underline-offset-2 hover:text-foreground hover:decoration-current focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            {entry.category}
          </Link>
        </span>
      )}
    </span>
  );
}

export function PluginMarketplaceBadges({
  entry,
}: {
  entry: Pick<PluginCatalogSearchEntry, "listings">;
}) {
  if (entry.listings.length < 2) return null;
  return (
    <span className="flex flex-wrap items-center gap-1">
      {entry.listings.map((listing) => (
        <PluginNameTag
          key={listing.marketplace}
          tag={{ label: listing.marketplaceDisplayName, tone: "neutral" }}
        />
      ))}
    </span>
  );
}

export function PluginDetailMetadata({ children }: { children: ReactNode }) {
  return <dl className="grid grid-cols-2 gap-x-6 gap-y-4">{children}</dl>;
}

export function PluginDetailMetadataItem({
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

export function PluginMarketplaceDetailMetadata({
  entry,
}: {
  entry: PluginCatalogSearchEntry;
}) {
  return (
    <>
      {isOfficialMarketplace(entry.marketplace) ? null : (
        <PluginDetailMetadataItem label="Marketplace">
          {entry.marketplaceDisplayName}
        </PluginDetailMetadataItem>
      )}
      {entry.publishedAt === undefined ? null : (
        <PluginDetailMetadataItem label="Listed">
          <time dateTime={entry.publishedAt}>
            {new Date(entry.publishedAt).toLocaleDateString(undefined, {
              month: "short",
              day: "numeric",
              year: "numeric",
            })}
          </time>
        </PluginDetailMetadataItem>
      )}
    </>
  );
}

export function PluginMarketplaceSource({
  entry,
}: {
  entry: Pick<PluginCatalogSearchEntry, "repositoryUrl">;
}) {
  if (entry.repositoryUrl === null) return null;
  return (
    <ResourceDefinitionSection label="Source">
      <a
        href={entry.repositoryUrl}
        target="_blank"
        rel="noreferrer"
        className="inline-flex max-w-full items-center gap-1.5 rounded-sm text-sm text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        {entry.repositoryUrl.startsWith("https://github.com/") ? (
          <Icon
            name="GithubLogo"
            className="size-4.5 shrink-0 fill-current [&_*]:stroke-0"
            aria-hidden
          />
        ) : null}
        <span className="truncate">{formatUrlLabel(entry.repositoryUrl)}</span>
        <Icon name="ExternalLink" className="size-3.5 shrink-0" aria-hidden />
        <span className="sr-only">Opens in a new tab</span>
      </a>
    </ResourceDefinitionSection>
  );
}

const SCREENSHOT_ROW_HEIGHT = 420;

function PluginScreenshotGallery({
  entry,
}: {
  entry: PluginCatalogSearchEntry;
}) {
  const [api, setApi] = useState<CarouselApi>();
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  useEffect(() => {
    if (api === undefined) return;
    const updateSelection = () => setSelectedIndex(api.selectedScrollSnap());
    updateSelection();
    api.on("select", updateSelection);
    api.on("reInit", updateSelection);
    return () => {
      api.off("select", updateSelection);
      api.off("reInit", updateSelection);
    };
  }, [api]);
  if (entry.screenshots.length === 0) return null;
  const screenshotAlt = (index: number) =>
    `${entry.displayName} screenshot ${index + 1}`;
  const lightboxSrc =
    lightboxIndex === null ? undefined : entry.screenshots[lightboxIndex];
  return (
    <>
      <Carousel
        setApi={setApi}
        opts={{ align: "start", containScroll: "trimSnaps" }}
        aria-label={`${entry.displayName} screenshots`}
        className={cn("w-full", entry.screenshots.length > 1 && "px-11")}
      >
        <CarouselContent
          className="-ml-3 items-center"
          style={{ minHeight: `${SCREENSHOT_ROW_HEIGHT}px` }}
        >
          {entry.screenshots.map((screenshot, index) => (
            <CarouselItem key={screenshot} className="basis-auto pl-3">
              <button
                type="button"
                aria-label={`Open ${screenshotAlt(index)}`}
                className="block cursor-zoom-in rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                onClick={() => setLightboxIndex(index)}
              >
                <img
                  src={screenshot}
                  alt={screenshotAlt(index)}
                  referrerPolicy="no-referrer"
                  loading="lazy"
                  className="h-auto w-auto rounded-md border border-border object-contain"
                  style={{
                    maxHeight: `${SCREENSHOT_ROW_HEIGHT}px`,
                    maxWidth: `${SCREENSHOT_ROW_HEIGHT * 2}px`,
                  }}
                />
              </button>
            </CarouselItem>
          ))}
        </CarouselContent>
        {entry.screenshots.length > 1 ? (
          <>
            <CarouselPrevious className="left-0 size-8" />
            <CarouselNext className="right-0 size-8" />
          </>
        ) : null}
      </Carousel>
      {entry.screenshots.length > 1 ? (
        <div
          className="flex justify-center gap-1.5"
          aria-label={`Screenshot ${selectedIndex + 1} of ${entry.screenshots.length}`}
          role="status"
        >
          {entry.screenshots.map((screenshot, index) => (
            <span
              key={screenshot}
              aria-hidden
              className={cn(
                "h-1 rounded-full transition-[width,background-color]",
                index === selectedIndex
                  ? "w-4 bg-foreground/70"
                  : "w-2 bg-border",
              )}
            />
          ))}
        </div>
      ) : null}
      {lightboxIndex !== null && lightboxSrc !== undefined ? (
        <ImageLightbox
          imageSrc={lightboxSrc}
          imageAlt={screenshotAlt(lightboxIndex)}
          imageReferrerPolicy="no-referrer"
          title={`${entry.displayName} screenshots`}
          hasMultipleImages={entry.screenshots.length > 1}
          previousDisabled={lightboxIndex === 0}
          nextDisabled={lightboxIndex === entry.screenshots.length - 1}
          onPrevious={() => setLightboxIndex(lightboxIndex - 1)}
          onNext={() => setLightboxIndex(lightboxIndex + 1)}
          onClose={() => setLightboxIndex(null)}
        />
      ) : null}
    </>
  );
}

export function PluginOverviewLead({ description }: { description: string }) {
  return (
    <p
      className="text-sm leading-relaxed text-foreground"
      data-plugin-summary=""
    >
      {description}
    </p>
  );
}

export function PluginMarketplaceOverview({
  entry,
}: {
  entry: PluginCatalogSearchEntry;
}) {
  return (
    <section className="space-y-6" data-resource-detail-section="overview">
      <PluginScreenshotGallery
        key={catalogEntryDetailKey(entry)}
        entry={entry}
      />
      <div className="max-w-prose space-y-4">
        <PluginOverviewLead description={entry.description} />
        {entry.overview === undefined ? null : (
          <>
            <hr className="border-t border-border" />
            <h2 className="text-sm font-medium text-foreground">Overview</h2>
            <PluginOverviewMarkdown markdown={entry.overview} />
          </>
        )}
      </div>
    </section>
  );
}

export function PluginMarketplaceListingSections({
  entry,
}: {
  entry: PluginCatalogSearchEntry;
}) {
  return (
    <>
      <PluginMarketplaceOverview entry={entry} />
      <PluginMarketplaceSource entry={entry} />
      {isOfficialMarketplace(entry.marketplace) &&
      entry.publishedAt === undefined ? null : (
        <ResourceDefinitionSection label="Details">
          <PluginDetailMetadata>
            <PluginMarketplaceDetailMetadata entry={entry} />
          </PluginDetailMetadata>
        </ResourceDefinitionSection>
      )}
    </>
  );
}

export function PluginMoreFromAuthorSection({
  entry,
  catalogEntries,
  onOpenPlugin,
}: {
  entry: PluginCatalogSearchEntry;
  catalogEntries: readonly PluginCatalogSearchEntry[];
  onOpenPlugin: (pluginId: string) => void;
}) {
  const authorKey = pluginMarketplaceAuthorKey(entry);
  const moreEntries = useMemo(
    () =>
      authorKey === null
        ? []
        : entriesByMarketplaceAuthor(catalogEntries, authorKey)
            .filter(
              (candidate) =>
                candidate.compatible &&
                (candidate.marketplace !== entry.marketplace ||
                  candidate.entryId !== entry.entryId),
            )
            .sort(
              (left, right) =>
                left.displayName.localeCompare(right.displayName) ||
                left.entryId.localeCompare(right.entryId),
            )
            .slice(0, 4),
    [authorKey, catalogEntries, entry.entryId, entry.marketplace],
  );
  if (moreEntries.length === 0) return null;
  return (
    <ResourceDefinitionSection label="More from this author">
      <ResourceListPanel className="py-0">
        {moreEntries.map((candidate) => {
          const title = splitPluginDisplayName(candidate.displayName);
          return (
            <ResourceRow
              key={`${candidate.marketplace}/${candidate.entryId}`}
              leading={<CatalogEntryIconChip entry={candidate} />}
              title={title.name}
              titleMeta={
                title.tag ? <PluginNameTag tag={title.tag} /> : undefined
              }
              description={candidate.description || undefined}
              trailingVisual={<ResourceRowDetailChevron />}
              openLabel={`Open ${candidate.displayName} details`}
              onOpen={() => onOpenPlugin(catalogEntryDetailKey(candidate))}
            />
          );
        })}
      </ResourceListPanel>
    </ResourceDefinitionSection>
  );
}
