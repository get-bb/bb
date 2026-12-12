import { defineComponent } from "@get-bb/plugin-sdk/next";
import { fileOpener, type FileOpenerProps } from "@get-bb/plugin-sdk/next/app";
import { useEffect, useMemo, useState } from "react";
import { ActivityMotion } from "@/components/ui/activity-motion";
import { experimental_Icon as Icon } from "@get-bb/plugin-sdk/app";
import { loadPdfBlob, resolvePdfUrl } from "./pdf-source.js";

type PreviewState =
  | { status: "loading" }
  | { status: "ready"; frameLoaded: boolean; url: string }
  | { status: "error"; message: string };

function PdfFileOpener({ path, source, Original }: FileOpenerProps) {
  const [reloadNonce, setReloadNonce] = useState(0);
  const [state, setState] = useState<PreviewState>({ status: "loading" });
  const url = useMemo(
    () => resolvePdfUrl(path, source),
    // oxlint-disable-next-line react/exhaustive-deps
    [
      path,
      source.environmentId,
      source.hostId,
      source.kind,
      source.projectId,
      source.threadId,
    ],
  );

  useEffect(() => {
    if (url === null) return;

    const controller = new AbortController();
    let objectUrl: string | null = null;
    setState({ status: "loading" });

    void loadPdfBlob(url, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setState({ status: "ready", frameLoaded: false, url: objectUrl });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          status: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      });

    return () => {
      controller.abort();
      if (objectUrl !== null) URL.revokeObjectURL(objectUrl);
    };
  }, [reloadNonce, url]);

  if (url === null) return <Original />;

  if (state.status === "error") {
    return (
      <div className="flex h-full min-h-0 items-center justify-center p-6">
        <div className="max-w-md space-y-3 text-center" role="alert">
          <p className="text-sm text-destructive">
            Failed to load PDF: {state.message}
          </p>
          <button
            type="button"
            className="inline-flex h-8 items-center justify-center rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            onClick={() => setReloadNonce((current) => current + 1)}
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (state.status === "loading") {
    return (
      <div
        className="flex h-full min-h-0 items-center justify-center gap-2 text-sm text-muted-foreground"
        role="status"
        aria-label={`Loading ${path}`}
      >
        <ActivityMotion
          motion="spin"
          icon="Spinner"
          iconClassName="size-4"
          aria-hidden
        />
        Loading PDF…
      </div>
    );
  }

  return (
    <div className="relative h-full min-h-0 overflow-hidden bg-background">
      {state.frameLoaded ? null : (
        <div
          className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-background text-sm text-muted-foreground"
          role="status"
          aria-label={`Rendering ${path}`}
        >
          <ActivityMotion
            motion="spin"
            icon="Spinner"
            iconClassName="size-4"
            aria-hidden
          />
          Rendering PDF…
        </div>
      )}
      <iframe
        src={state.url}
        title={path}
        className="block h-full w-full border-0"
        onLoad={() => {
          setState((current) =>
            current.status === "ready"
              ? { ...current, frameLoaded: true }
              : current,
          );
        }}
        onError={() => {
          setState({
            status: "error",
            message: "The browser could not open the PDF viewer.",
          });
        }}
      />
    </div>
  );
}

export default defineComponent({
  runtime: "app",
  inject: ["slots"],
  apply(ctx) {
    ctx.slots.register(fileOpener, {
      id: "pdf",
      title: "PDF viewer",
      extensions: ["pdf"],
      component: PdfFileOpener,
    });
  },
});
