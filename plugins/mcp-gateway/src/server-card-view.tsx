import { useCallback, useEffect, useRef, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Avatar } from "./avatar.js";
import type { rpcContract } from "./server.js";
import type { PreviewOutput, ServerPreview } from "./server-card.js";

type Contract = typeof rpcContract;

export const PREVIEW_PAUSE_MS = 600;

export function addressReady(value: string): boolean {
  try {
    const url = new URL(value.trim());
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      url.hostname !== "" &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
}

function hostOf(value: string): string {
  try {
    return new URL(value).host;
  } catch {
    return value;
  }
}

export function cardNameDiffers(
  liveName: string,
  preview: ServerPreview,
): boolean {
  const live = liveName.trim().toLowerCase();
  const names = [
    preview.name,
    preview.name.split("/").pop() ?? "",
    preview.title ?? "",
  ];
  return !names.some((name) => name !== "" && name.toLowerCase() === live);
}

export function cardNameWarning(
  liveName: string,
  preview: ServerPreview | null,
): string | null {
  if (preview === null || !cardNameDiffers(liveName, preview)) return null;
  return `The server calls itself ${liveName}; its card said ${preview.title ?? preview.name}.`;
}

export function ServerCardPreview({ preview }: { preview: ServerPreview }) {
  const links = [
    preview.website === null
      ? null
      : { label: "Website", href: preview.website },
    preview.repository === null
      ? null
      : { label: "Source", href: preview.repository },
  ].filter((link) => link !== null);
  return (
    <section
      aria-label="Server card"
      className="flex min-w-0 flex-col gap-2 rounded-md border border-border bg-surface-raised px-3 py-2.5"
    >
      <div className="flex min-w-0 items-start gap-3">
        {preview.icon === null ? (
          <Avatar name={preview.title ?? preview.name} />
        ) : (
          <img
            src={preview.icon}
            alt=""
            className="size-8 shrink-0 rounded-md border border-border object-contain"
          />
        )}
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="text-sm font-medium text-foreground">
            {preview.title ?? preview.name}
            {preview.version === null ? null : (
              <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                {preview.version}
              </span>
            )}
          </p>
          {preview.title === null ? null : (
            <p className="break-all font-mono text-xs text-muted-foreground">
              {preview.name}
            </p>
          )}
          {preview.description === null ? null : (
            <p className="text-xs text-foreground">{preview.description}</p>
          )}
          {preview.keyHeaders.length === 0 ? null : (
            <p className="text-xs text-foreground">
              Asks for a key in{" "}
              {preview.keyHeaders.map((header, index) => (
                <span key={header}>
                  {index === 0 ? null : ", "}
                  <code className="font-mono">{header}</code>
                </span>
              ))}
            </p>
          )}
          {links.length === 0 ? null : (
            <p className="flex flex-wrap gap-x-3 text-xs">
              {links.map((link) => (
                <a
                  key={link.label}
                  href={link.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-muted-foreground underline underline-offset-2 hover:text-foreground"
                >
                  {link.label}: {hostOf(link.href)}
                </a>
              ))}
            </p>
          )}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        From the server's own card — bb has not checked it.
        {preview.publishedBy === null
          ? null
          : ` Published by ${preview.publishedBy}.`}
      </p>
    </section>
  );
}

export function useServerCardPreview(address: string): {
  preview: ServerPreview | null;
  settle(): void;
} {
  const rpc = useRpc<Contract>();
  const [shown, setShown] = useState<{
    address: string;
    preview: ServerPreview;
  } | null>(null);
  const asked = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(
    (value: string) => {
      if (timer.current !== null) {
        clearTimeout(timer.current);
        timer.current = null;
      }
      const wanted = value.trim();
      if (!addressReady(wanted) || asked.current === wanted) return;
      asked.current = wanted;
      rpc.call("connections.preview", { url: wanted, reach: "person" }).then(
        (result) => {
          if (asked.current !== wanted) return;
          setShown(
            result.preview === null
              ? null
              : { address: wanted, preview: result.preview },
          );
        },
        () => {
          if (asked.current === wanted) setShown(null);
        },
      );
    },
    [rpc],
  );

  useEffect(() => {
    timer.current = setTimeout(() => load(address), PREVIEW_PAUSE_MS);
    return () => {
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
      asked.current = null;
    };
  }, [address, load]);

  return {
    preview:
      shown !== null && shown.address === address.trim() ? shown.preview : null,
    settle: () => load(address),
  };
}

type Lookup =
  | { kind: "idle" }
  | { kind: "reading" }
  | { kind: "read"; result: PreviewOutput }
  | { kind: "failed" };

export function ShowServerCard({ address }: { address: string }) {
  const rpc = useRpc<Contract>();
  const [lookup, setLookup] = useState<Lookup>({ kind: "idle" });
  const show = async (): Promise<void> => {
    setLookup({ kind: "reading" });
    try {
      const result = await rpc.call("connections.preview", {
        url: address,
        reach: "agent",
      });
      setLookup({ kind: "read", result });
    } catch {
      setLookup({ kind: "failed" });
    }
  };
  if (lookup.kind === "read" && lookup.result.preview !== null) {
    return <ServerCardPreview preview={lookup.result.preview} />;
  }
  if (lookup.kind === "read" || lookup.kind === "failed") {
    return (
      <p className="text-xs text-muted-foreground" role="status">
        {lookup.kind === "read" && lookup.result.skipped === "not_public"
          ? "bb reads the card for an agent's proposal only from a public address, and this one is not public."
          : "bb could not find a card for this server."}
      </p>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={lookup.kind === "reading"}
        onClick={() => void show()}
      >
        {lookup.kind === "reading"
          ? "Reading the server's card…"
          : "Show the server's card"}
      </Button>
      <span className="text-xs text-muted-foreground">
        bb asks {hostOf(address)} for it. Nothing is sent until you press it.
      </span>
    </div>
  );
}
