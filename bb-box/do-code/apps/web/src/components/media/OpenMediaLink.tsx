import { DownloadIcon, ExternalLinkIcon } from "~/lib/icons";

import { resolveExternalWebLinkHost } from "../chat/externalLinkContextMenu";
import { Button } from "@astryxdesign/core/Button";
import { resolveProtocolRelativeMediaUrl } from "./mediaContent";

export function OpenMediaLink(props: {
  readonly originalUrl?: string | undefined;
  readonly src?: string | null | undefined;
  readonly fileName?: string | undefined;
  readonly className?: string | undefined;
}) {
  const originalUrl =
    resolveExternalWebLinkHost(props.originalUrl) !== null
      ? props.originalUrl
      : undefined;
  const source = originalUrl ?? props.src;
  if (!source) return null;
  const url = resolveProtocolRelativeMediaUrl(source);
  let isBlob = false;
  try {
    const protocol = new URL(url).protocol;
    if (protocol !== "http:" && protocol !== "https:" && protocol !== "blob:")
      return null;
    isBlob = protocol === "blob:";
  } catch {
    return null;
  }
  const label = originalUrl
    ? "Open original"
    : isBlob
      ? "Download video"
      : "Open in browser";
  return (
    <Button
      label={label}
      size="sm"
      variant="secondary"
      icon={
        isBlob ? (
          <DownloadIcon className="size-4" />
        ) : (
          <ExternalLinkIcon className="size-4" />
        )
      }
      href={url}
      {...(isBlob ? {} : { target: "_blank" })}
      rel="noopener noreferrer"
      // Button passes native attributes to its anchor; `download` is not in its props type.
      {...((isBlob ? { download: props.fileName || true } : {}) as Record<
        string,
        unknown
      >)}
      {...(props.className ? { className: props.className } : {})}
    />
  );
}
