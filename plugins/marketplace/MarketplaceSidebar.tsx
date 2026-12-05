import {
  getInstalledPluginsRoutePath,
  getMarketplaceRoutePath,
} from "@bb/client-core";
import { Button } from "@bb/shared-ui/button";
import { cn } from "@bb/shared-ui/lib/utils";
import { PROJECT_LIST_ACTION_BUTTON_CLASS } from "@bb/shared-ui/sidebar-row-classes";
import { UrlLink } from "@get-bb/plugin-sdk/app";

const pages = [
  { label: "Browse plugins", href: getMarketplaceRoutePath(), active: true },
  {
    label: "Installed plugins",
    href: getInstalledPluginsRoutePath(),
    active: false,
  },
];

export function MarketplaceSidebar() {
  return (
    <div className="mt-1 space-y-0.5">
      {pages.map(({ label, href, active }) => (
        <Button
          key={href}
          asChild
          variant="ghost"
          size="sm"
          className={cn(
            PROJECT_LIST_ACTION_BUTTON_CLASS,
            "w-full",
            active && "bg-sidebar-accent text-sidebar-foreground",
          )}
        >
          <UrlLink href={href} aria-current={active ? "page" : undefined}>
            <span className="min-w-0 flex-1 truncate text-left">{label}</span>
          </UrlLink>
        </Button>
      ))}
    </div>
  );
}
