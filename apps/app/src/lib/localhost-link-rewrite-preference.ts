import { getDefaultStore, useAtom } from "jotai";
import {
  REWRITE_LOCALHOST_LINKS_DEFAULT,
  REWRITE_LOCALHOST_LINKS_STORAGE_KEY,
  rewriteLocalhostLinkHref,
} from "@bb/client-core";
import { createBooleanPreferenceAtom } from "./browser-storage";

export { rewriteLocalhostLinkHref } from "@bb/client-core";

const rewriteLocalhostLinksPreferenceAtom = createBooleanPreferenceAtom(
  REWRITE_LOCALHOST_LINKS_STORAGE_KEY,
  REWRITE_LOCALHOST_LINKS_DEFAULT,
);

export function useRewriteLocalhostLinksPreference() {
  return useAtom(rewriteLocalhostLinksPreferenceAtom);
}

export function rewriteLocalhostLinkForCurrentPage(href: string): string {
  return (
    rewriteLocalhostLinkHref({
      currentHostname:
        typeof window === "undefined" ? undefined : window.location.hostname,
      enabled: getDefaultStore().get(rewriteLocalhostLinksPreferenceAtom),
      href,
    }) ?? href
  );
}
