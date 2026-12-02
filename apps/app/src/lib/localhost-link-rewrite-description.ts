import { rewriteLocalhostLinkHref } from "@bb/client-core";
import { getUiLocale } from "./ui-i18n";

const EXAMPLE_HREF = "http://localhost:3000/";

export function localhostLinkRewriteDescription(
  currentHostname: string | undefined,
): string | null {
  if (currentHostname === undefined) {
    return null;
  }

  const rewrittenHref = rewriteLocalhostLinkHref({
    currentHostname,
    enabled: true,
    href: EXAMPLE_HREF,
  });
  if (rewrittenHref === EXAMPLE_HREF) {
    return null;
  }

  if (getUiLocale() === "ja") {
    return `有効にすると、localhostのURLは、bbを開くのと同じホストまたはIPアドレスを使用するように書き換えられます。例: ${EXAMPLE_HREF} → ${rewrittenHref}`;
  }
  return `When enabled, localhost URLs are rewritten to use the same host or IP address you use to open BB. For example: ${EXAMPLE_HREF} → ${rewrittenHref}`;
}
