import { createContext, useContext, useEffect, useState } from "react";
import { fetchWithAppSurface } from "@bb/app-kit/app-surface";

export const MarkdownLocalImageRecheckContext = createContext<number | null>(
  null,
);

interface CheckedLocalImage {
  entityTag: string;
  src: string;
  version: string | null;
}

export function useRecheckedLocalImageSrc(
  src: string,
  isLocalImage: boolean,
): string {
  const recheckKey = useContext(MarkdownLocalImageRecheckContext);
  const [checked, setChecked] = useState<CheckedLocalImage | null>(null);
  const enabled = isLocalImage && recheckKey !== null && src !== "";
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void fetchWithAppSurface(src, {
      method: "HEAD",
      signal: controller.signal,
    })
      .then((response) => {
        const entityTag = response.ok ? response.headers.get("etag") : null;
        if (entityTag === null) return;
        setChecked((previous) => {
          if (previous?.src !== src) {
            return { entityTag, src, version: null };
          }
          if (previous.entityTag === entityTag) return previous;
          return {
            entityTag,
            src,
            version: entityTag.replace(/[^\w-]/gu, ""),
          };
        });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [enabled, recheckKey, src]);
  const version = checked?.src === src ? checked.version : null;
  if (version === null) return src;
  return `${src}${src.includes("?") ? "&" : "?"}v=${version}`;
}
