import { Ui } from "@get-bb/plugin";
import { useService } from "@get-bb/plugin/app";
import { useEffect, useRef, useState } from "react";
import { Share, type ChatImage } from "../contract";

export function Photo({
  threadId,
  image,
  tile,
}: {
  threadId: string;
  image: ChatImage;
  tile: boolean;
}) {
  const share = useService(Share);
  const button = useRef<HTMLButtonElement>(null);
  const [src, setSrc] = useState<string>();
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { id, name, width, height } = image;
  useEffect(() => {
    let live = true;
    function load() {
      share.image({ threadId, id }).then(
        ({ mime, content }) => {
          if (live) setSrc("data:" + mime + ";base64," + content);
        },
        () => {
          if (live) setFailed(true);
        },
      );
    }
    let observer: IntersectionObserver | undefined;
    if (typeof IntersectionObserver === "undefined" || !button.current) load();
    else {
      observer = new IntersectionObserver(
        (entries) => {
          if (!entries.some((entry) => entry.isIntersecting)) return;
          observer?.disconnect();
          load();
        },
        { rootMargin: "240px" },
      );
      observer.observe(button.current);
    }
    return () => {
      live = false;
      observer?.disconnect();
    };
  }, [id, share, threadId, attempt]);
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={(failed ? "Retry " : "Open ") + name}
        className="relative block w-full overflow-hidden rounded-sm bg-muted text-xs text-muted-foreground enabled:cursor-zoom-in"
        style={{
          aspectRatio: tile
            ? "1"
            : String(Math.max(0.7, Math.min(2.5, width / height))),
        }}
        disabled={!src && !failed}
        onClick={() => {
          if (failed) {
            setFailed(false);
            setSrc(undefined);
            setAttempt((n) => n + 1);
          } else setOpen(true);
        }}
      >
        {failed ? (
          "Retry image"
        ) : src ? (
          <img
            src={src}
            alt={name}
            className={
              tile
                ? "absolute inset-0 size-full object-cover"
                : "absolute inset-0 size-full object-contain"
            }
            onError={() => setFailed(true)}
          />
        ) : null}
      </button>
      {open && src && (
        <Ui.ImageLightbox
          imageSrc={src}
          imageAlt={name}
          title={name}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
