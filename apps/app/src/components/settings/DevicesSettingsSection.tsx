import type { AccessCredential, AccessPairing } from "@bb/sdk/browser";
import { Button } from "@bb/shared-ui/button";
import { Icon } from "@bb/shared-ui/icon";
import { Pill } from "@bb/shared-ui/pill";
import { Switch } from "@bb/shared-ui/switch";
import { cn } from "@bb/shared-ui/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { pairingLink } from "@/components/access/pairing-code";
import { CopyButton } from "@/components/ui/copy-button";
import {
  SettingsRow,
  SettingsRowList,
  SettingsSection,
  SettingsWithControl,
} from "@bb/shared-ui/settings-section";
import { getHttpErrorMessage, asHttpError } from "@/lib/http-error";
import { formatRelativeTime } from "@/lib/relative-time";
import {
  accessCredentialsQueryKey,
  invalidateAccessCredentials,
} from "@/hooks/cache-owners/access-credentials-cache-owner";
import { invalidateSystemConfig } from "@/hooks/cache-owners/system-cache-effects";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { sdk } from "@/lib/sdk";

function errorText(error: unknown): string {
  const httpError = asHttpError(error);
  return (
    (httpError === null ? null : getHttpErrorMessage(httpError)) ??
    "Request failed."
  );
}

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

function qrCodeDataUrl(value: string): Promise<string> {
  return import("qrcode").then((QRCode) =>
    QRCode.toDataURL(value, { margin: 1, width: 320 }),
  );
}

function QrCodeImage({ value, alt }: { value: string; alt: string }) {
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void qrCodeDataUrl(value).then(
      (url) => {
        if (!cancelled) setDataUrl(url);
      },
      () => {
        if (!cancelled) setDataUrl(null);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [value]);
  if (dataUrl === null) return <div className="size-40" />;
  return (
    <img
      src={dataUrl}
      alt={alt}
      className="size-40 rounded-md border border-border"
    />
  );
}

function formatRemaining(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function isLoopbackOrigin(origin: string): boolean {
  const { hostname } = new URL(origin);
  return (
    hostname === "localhost" ||
    hostname === "[::1]" ||
    /^127(?:\.\d{1,3}){3}$/u.test(hostname)
  );
}

function usePairingLinkOrigin(): string | null {
  const serverUrl = useSystemConfig().data?.serverUrl ?? null;
  if (!isLoopbackOrigin(window.location.origin)) return window.location.origin;
  return serverUrl !== null && !isLoopbackOrigin(serverUrl)
    ? new URL(serverUrl).origin
    : null;
}

function PairingPanel({
  pairing,
  minting,
  onRenew,
}: {
  pairing: AccessPairing;
  minting: boolean;
  onRenew: () => void;
}) {
  const now = useNow(1000);
  const remainingMs = pairing.expiresAt - now;
  const expired = remainingMs <= 0;
  const linkOrigin = usePairingLinkOrigin();
  const link =
    linkOrigin === null ? null : pairingLink(linkOrigin, pairing.code);
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
      {link !== null && (
        <div
          className={cn(
            "shrink-0 self-center",
            expired && "opacity-40 saturate-0",
          )}
        >
          <QrCodeImage value={link} alt="QR code to sign another device in" />
        </div>
      )}
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex max-w-xs items-center gap-1 rounded-lg border border-border py-1 pl-3.5 pr-1">
          <span
            aria-label="Pairing code"
            className={cn(
              "min-w-0 flex-1 truncate font-mono text-base font-medium tracking-widest",
              expired && "text-muted-foreground line-through",
            )}
          >
            {pairing.code}
          </span>
          {!expired && (
            <CopyButton text={pairing.code} label="Copy pairing code" />
          )}
        </div>
        {expired ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={minting}
            onClick={onRenew}
          >
            {minting ? "Making a code…" : "New code"}
          </Button>
        ) : (
          <p role="timer" className="text-xs text-subtle-foreground">
            {link === null
              ? "Enter it on the other device"
              : "Scan it or enter it on the other device"}{" "}
            · expires in {formatRemaining(remainingMs)}
          </p>
        )}
      </div>
    </div>
  );
}

function CredentialRow({
  credential,
  now,
  revoking,
  onRevoke,
}: {
  credential: AccessCredential;
  now: number;
  revoking: boolean;
  onRevoke: () => void;
}) {
  return (
    <li className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm">{credential.label}</span>
          {credential.current && (
            <Pill variant="secondary" size="sm">
              This device
            </Pill>
          )}
        </div>
        <p className="truncate text-xs text-subtle-foreground">
          {credential.origin.replace(/^[a-z][a-z0-9+.-]*:\/\//iu, "")} · used{" "}
          {formatRelativeTime({ timestamp: credential.lastUsedAt, now })}
        </p>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={revoking}
        onClick={onRevoke}
      >
        {credential.current ? "Sign out" : "Revoke"}
      </Button>
    </li>
  );
}

function SignInInfo() {
  return (
    <aside
      aria-label="Why require sign-in?"
      className="flex items-start gap-3 rounded-lg border border-border bg-muted/40 px-4 py-3"
    >
      <Icon
        name="Info"
        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
      />
      <div className="min-w-0 space-y-2">
        <h2 className="text-sm font-medium">Why require sign-in?</h2>
        <p className="text-xs leading-snug text-subtle-foreground/75">
          Anyone who can reach bb&apos;s address gets full access to your
          projects and agents. That&apos;s fine while only this computer can
          reach it. Before you open bb to other devices, through the Local
          network route, Tailscale or a proxy, turn on Require sign-in. Each
          browser, phone or computer then signs in once with a pairing code.
          This computer never has to.
        </p>
        <p className="text-xs leading-snug text-subtle-foreground/75">
          While it&apos;s on, two things need an update:
        </p>
        <ul className="list-disc space-y-1 pl-4 text-xs leading-snug text-subtle-foreground/75">
          <li>
            Only the latest bb mobile app can connect with a server URL. Older
            versions still connect through bb connect.
          </li>
          <li>
            Marketplace plugins that call bb&apos;s API directly instead of
            through the plugin SDK are refused until their authors update them.
          </li>
        </ul>
      </div>
    </aside>
  );
}

export function DevicesSettingsSection() {
  const queryClient = useQueryClient();
  const now = useNow(60_000);
  const requireSignIn = useSystemConfig().data?.requireSignIn ?? false;
  const change = useMutation({
    mutationFn: (enabled: boolean) =>
      sdk.experimental_access.setRequireSignIn({ enabled }),
    meta: { errorMessage: "Could not change whether bb requires sign-in." },
    onSuccess: () => {
      invalidateSystemConfig({ queryClient });
      invalidateAccessCredentials(queryClient);
    },
  });
  const checked = change.isPending ? change.variables : requireSignIn;
  const credentials = useQuery({
    queryKey: accessCredentialsQueryKey,
    queryFn: ({ signal }) =>
      sdk.experimental_access.listCredentials({ signal }),
  });
  const [pairing, setPairing] = useState<AccessPairing | null>(null);
  const mint = useMutation({
    mutationFn: () => sdk.experimental_access.createPairing(),
    meta: { errorMessage: "Could not make a pairing code." },
    onSuccess: setPairing,
  });
  const revoke = useMutation({
    mutationFn: (credential: AccessCredential) =>
      sdk.experimental_access.revokeCredential({ id: credential.id }),
    meta: { errorMessage: "Could not revoke that device." },
    onSuccess: (_result, credential) => {
      if (credential.current) {
        window.location.reload();
        return;
      }
      invalidateAccessCredentials(queryClient);
    },
  });

  const list = credentials.data?.credentials ?? [];

  return (
    <>
      <SignInInfo />
      <SettingsSection title="Sign-in">
        <SettingsRowList>
          <SettingsRow>
            <SettingsWithControl
              label="Require sign-in"
              description={
                checked
                  ? "Other devices sign in with a pairing code."
                  : "Off: anyone who can reach bb can use it."
              }
            >
              <Switch
                checked={checked}
                aria-label="Require sign-in"
                onCheckedChange={(enabled) => change.mutate(enabled)}
              />
            </SettingsWithControl>
          </SettingsRow>
          <SettingsRow className="block">
            <SettingsWithControl
              label="Sign in another device"
              description="A one-time code, valid for 10 minutes."
            >
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={mint.isPending}
                onClick={() => mint.mutate()}
              >
                {mint.isPending
                  ? "Making a code…"
                  : pairing === null
                    ? "Get a code"
                    : "New code"}
              </Button>
            </SettingsWithControl>
            {pairing !== null && (
              <div className="mt-3">
                <PairingPanel
                  pairing={pairing}
                  minting={mint.isPending}
                  onRenew={() => mint.mutate()}
                />
              </div>
            )}
          </SettingsRow>
        </SettingsRowList>
      </SettingsSection>
      <SettingsSection
        title="Signed-in devices"
        description={
          checked
            ? undefined
            : "Revoking takes effect once sign-in is required."
        }
      >
        {credentials.isPending ? (
          <p className="text-sm text-subtle-foreground" role="status">
            Loading…
          </p>
        ) : credentials.isError ? (
          <p className="text-sm text-destructive" role="alert">
            {errorText(credentials.error)}
          </p>
        ) : list.length === 0 ? (
          <p className="text-sm text-subtle-foreground">
            No other devices are signed in.
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {list.map((credential) => (
              <CredentialRow
                key={credential.id}
                credential={credential}
                now={now}
                revoking={
                  revoke.isPending && revoke.variables?.id === credential.id
                }
                onRevoke={() => revoke.mutate(credential)}
              />
            ))}
          </ul>
        )}
      </SettingsSection>
    </>
  );
}
