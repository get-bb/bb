import type { ReactNode } from "react";
import { cn } from "@bb/shared-ui/lib/utils";
import { Skeleton } from "@bb/shared-ui/skeleton";
import { PluginDisplayName } from "./PluginNameTag";
import {
  ResourceBrowseCard,
  ResourceBrowseGrid,
} from "@bb/shared-ui/resource-list";
import type { PluginCatalogSearchEntry } from "@/hooks/queries/plugin-catalog-queries";
import { PluginAuthorAvatar } from "./PluginAuthorAvatar";
import { PluginAuthorLink } from "./PluginAuthorLink";
import { pluginAuthorGithub } from "./plugin-marketplace-author";
import { isOfficialMarketplace } from "@/lib/official-plugins";

export function PluginCardGrid({ children }: { children: ReactNode }) {
  return (
    <ResourceBrowseGrid className="w-full grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-2">
      {children}
    </ResourceBrowseGrid>
  );
}

export function PluginCardSkeleton() {
  return (
    <div
      aria-hidden
      className="grid h-full min-h-36 w-full grid-rows-[auto_1fr_auto] gap-y-2 rounded-xl border border-border bg-card p-3"
    >
      <div className="flex min-w-0 items-center gap-3">
        <Skeleton className="size-6 shrink-0 rounded-md" />
        <Skeleton className="h-3.5 w-32 max-w-full" />
      </div>
      <div className="min-h-[2lh] space-y-1.5 self-center text-sm">
        <Skeleton className="h-3 w-full" />
        <Skeleton className="h-3 w-4/5" />
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2">
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-3 w-10" />
      </div>
    </div>
  );
}

interface PluginCardProps {
  title: string;
  titleDetail?: ReactNode;
  description: ReactNode;
  descriptionLines?: 2 | 3 | "expandable";
  density?: "default" | "compact";
  disabled?: boolean;
  leading: ReactNode;
  byline: ReactNode;
  footerAction: ReactNode;
  openLabel: string;
  onOpen: (trigger: HTMLButtonElement) => void;
}

export function PluginCard({
  byline,
  footerAction,
  density = "default",
  ...props
}: PluginCardProps) {
  const compact = density === "compact";
  return (
    <ResourceBrowseCard
      {...props}
      className={
        compact
          ? "h-full min-h-0 grid-cols-[minmax(0,1fr)_0px] gap-x-0 gap-y-2 rounded-lg px-3.5 py-2.5"
          : "h-full min-h-36 grid-cols-[minmax(0,1fr)_0px] gap-x-0 gap-y-2 rounded-xl p-3"
      }
      leadingClassName="size-6"
      descriptionAlign={compact ? "start" : "center"}
      description={
        <span className={cn("block", !compact && "min-h-[2lh]")}>
          {props.description}
        </span>
      }
      title={
        <PluginDisplayName
          displayName={props.title}
          nameClassName="line-clamp-2 whitespace-normal"
        />
      }
      footer={
        <div
          className={cn(
            "flex min-w-0 items-center justify-between gap-2 border-t border-border/60 text-xs text-subtle-foreground",
            compact ? "pt-1" : "pt-2",
          )}
        >
          <span className="min-w-0 truncate">{byline}</span>
          <span className="pointer-events-auto shrink-0">{footerAction}</span>
        </div>
      }
    />
  );
}

interface PluginAuthorBylineProps {
  name: string;
  github: string | null;
  official?: boolean;
  children: ReactNode;
}

export function PluginAuthorByline({
  name,
  github,
  official,
  children,
}: PluginAuthorBylineProps) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <PluginAuthorAvatar
        name={name}
        github={github}
        official={official}
        size="detail"
      />
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
}

interface PluginCardAuthorProps {
  entry: Pick<
    PluginCatalogSearchEntry,
    "author" | "marketplace" | "publisherLabel"
  >;
}

function pluginCardAuthorName(entry: PluginCardAuthorProps["entry"]): string {
  return isOfficialMarketplace(entry.marketplace)
    ? "BB Official"
    : (entry.author?.name ?? entry.publisherLabel);
}

export function PluginCardAuthorAvatar({ entry }: PluginCardAuthorProps) {
  return (
    <PluginAuthorAvatar
      name={pluginCardAuthorName(entry)}
      github={pluginAuthorGithub(entry.author)}
      official={isOfficialMarketplace(entry.marketplace)}
      size="detail"
    />
  );
}

export function PluginCardAuthorName({ entry }: PluginCardAuthorProps) {
  const name = pluginCardAuthorName(entry);
  return entry.author === null ? (
    name
  ) : (
    <PluginAuthorLink
      entry={entry}
      className="pointer-events-auto relative z-10 rounded-sm underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      {name}
    </PluginAuthorLink>
  );
}

export function PluginCardAuthor({ entry }: PluginCardAuthorProps) {
  return (
    <PluginAuthorByline
      name={pluginCardAuthorName(entry)}
      github={pluginAuthorGithub(entry.author)}
      official={isOfficialMarketplace(entry.marketplace)}
    >
      <PluginCardAuthorName entry={entry} />
    </PluginAuthorByline>
  );
}
