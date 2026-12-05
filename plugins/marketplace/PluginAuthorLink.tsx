import { UrlLink } from "@get-bb/plugin-sdk/app";
import { useContext, type ReactNode } from "react";
import type { PluginCatalogSearchEntry } from "./data";
import { marketplaceHref, PanelLocation } from "./navigation";
import { pluginMarketplaceAuthorKey } from "./plugin-marketplace-author";

export function PluginAuthorLink({
  entry,
  className,
  children,
}: {
  entry: Pick<PluginCatalogSearchEntry, "author" | "marketplace">;
  className?: string;
  children: ReactNode;
}) {
  const search = new URLSearchParams(
    useContext(PanelLocation).experimental_search,
  );
  search.delete("view");
  search.delete("listing");
  const authorKey = pluginMarketplaceAuthorKey(entry);
  if (authorKey === null) return <>{children}</>;
  return (
    <UrlLink
      href={marketplaceHref(
        "author/" + encodeURIComponent(authorKey),
        search.toString(),
      )}
      className={className}
    >
      {children}
    </UrlLink>
  );
}
