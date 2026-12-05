import { pluginInstallBadge } from "@bb/domain/plugin-install-badge";
import { PluginBrandIcon } from "@bb/shared-ui/plugin-icon";

import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import { ResourceIconFrame } from "@bb/shared-ui/resource-list";
const PLUGIN_INSTALL_COUNT_FORMATTER = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});

export type PluginInstallCountPresentation = {
  display: string;
  accessibleLabel: string;
  tone: "count" | "new" | "builtin";
};

export function pluginInstallCountPresentation(
  entry: Parameters<typeof pluginInstallBadge>[0],
  now: number = Date.now(),
): PluginInstallCountPresentation | undefined {
  const badge = pluginInstallBadge(entry, now);
  if (badge === null) return undefined;
  if (badge.kind === "builtin") {
    return {
      display: "Built in",
      accessibleLabel: "Built in",
      tone: "builtin",
    };
  }
  if (badge.kind === "new") {
    return { display: "New", accessibleLabel: "New", tone: "new" };
  }
  return countPresentation(badge.installs);
}

function countPresentation(installs: number): PluginInstallCountPresentation {
  return {
    display: PLUGIN_INSTALL_COUNT_FORMATTER.format(installs),
    accessibleLabel: `${installs.toLocaleString()} ${installs === 1 ? "install" : "installs"}`,
    tone: "count",
  };
}

export const NEW_TEXT_STYLE = { color: "var(--file-accent)" } as const;

const PLUGIN_CATEGORY_ACCENT_TOKENS: Record<string, string> = {
  "themes-and-appearance": "--file-accent",
  "thread-management": "--file-accent",
  "thread-content": "--file-accent",
  "memory-and-context": "--success",
  security: "--warning",
  "agents-and-providers": "--success",
  environments: "--attention",
  "token-usage-and-limits": "--warning",
  notifications: "--warning",
  "code-and-reviews": "--pr-merged",
  "file-viewers-and-editors": "--pr-merged",
  "cloud-and-remote": "--attention",
  "command-line": "--attention",
  utilities: "--attention",
  "plugin-development": "--pr-merged",
  "tasks-and-workflows": "--success",
};

function neutral(percent: number): string {
  return `color-mix(in oklch, var(--ink) ${percent}%, var(--canvas))`;
}

function pluginCatalogCategoryAccentToken(
  categoryId: string | undefined,
): string | undefined {
  return categoryId === undefined
    ? undefined
    : PLUGIN_CATEGORY_ACCENT_TOKENS[categoryId];
}

const PLUGIN_CATEGORY_ICONS: Record<string, string> = {
  "themes-and-appearance": "Palette",
  "thread-management": "ListView",
  "thread-content": "MessageSquare",
  "memory-and-context": "Brain",
  security: "Lock",
  "agents-and-providers": "Bot",
  environments: "Laptop",
  "token-usage-and-limits": "ChartColumn",
  notifications: "BellDot",
  "code-and-reviews": "GitPullRequest",
  "file-viewers-and-editors": "FileText",
  "cloud-and-remote": "Cloud",
  "command-line": "Terminal",
  utilities: "Toolbox",
  "plugin-development": "Puzzle",
  "tasks-and-workflows": "Workflow",
};

export function pluginCatalogCategoryIconName(
  categoryId: string | undefined,
): string | undefined {
  return categoryId === undefined
    ? undefined
    : PLUGIN_CATEGORY_ICONS[categoryId];
}

export function PluginCategoryIcon({
  categoryId,
  className,
}: {
  categoryId: string | undefined;
  className?: string;
}) {
  const iconName = pluginCatalogCategoryIconName(categoryId);
  const accentToken = pluginCatalogCategoryAccentToken(categoryId);
  if (iconName === undefined || accentToken === undefined) return null;
  return (
    <Icon
      name={iconName}
      className={cn("shrink-0", className)}
      style={{
        color: `color-mix(in oklab, var(${accentToken}) 75%, var(--ink))`,
      }}
      aria-hidden
    />
  );
}

export function CatalogEntryIcon({
  entry,
  className,
}: {
  entry: {
    displayName: string;
    icon: string | null;
    iconUrl: string | null;
    iconTinted: boolean;
  };
  className: string;
}) {
  return (
    <span
      aria-hidden="true"
      data-catalog-entry-icon-glyph=""
      className={cn("grid shrink-0 place-items-center", className)}
    >
      <PluginBrandIcon
        icon={entry.icon}
        iconUrl={entry.iconUrl}
        iconTinted={entry.iconTinted}
        className="size-full"
      />
    </span>
  );
}

export function CatalogEntryIconChip({
  entry,
  className,
  compact = false,
}: {
  entry: {
    displayName: string;
    icon: string | null;
    iconUrl: string | null;
    iconTinted: boolean;
  };
  className?: string;
  compact?: boolean;
}) {
  return (
    <ResourceIconFrame
      className={cn(
        compact ? "size-6 rounded border" : "size-10 rounded-md border",
        className,
      )}
      style={{
        background: neutral(5),
        borderColor: neutral(14),
        color: neutral(55),
      }}
    >
      {() => (
        <CatalogEntryIcon
          entry={entry}
          className={compact ? "size-4" : "size-6"}
        />
      )}
    </ResourceIconFrame>
  );
}

export function formatAbsoluteDate(epochMs: number): string {
  return new Date(epochMs).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function formatUrlLabel(url: string): string {
  return url.replace(/^https?:\/\//u, "").replace(/\/+$/u, "");
}

export function FullTrustWarning() {
  return (
    <p
      className="flex items-start gap-1.5 text-2xs leading-snug text-subtle-foreground"
      data-testid="full-trust-warning"
    >
      <Icon name="Lock" className="mt-0.5 size-3 shrink-0" />
      <span>
        Plugins run as full-trust code with access to your computer. Only
        install from sources you trust.
      </span>
    </p>
  );
}
