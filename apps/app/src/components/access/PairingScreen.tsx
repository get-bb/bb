import type { BbDesktopRenewServerSessionResult } from "@bb/desktop-contract";
import { Button } from "@bb/shared-ui/button";
import { Input } from "@bb/shared-ui/input";
import { useMutation } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { PAIR_ROUTE_PATH, type AccessSignOutReason } from "@/lib/access-state";
import { getBbDesktopInfo } from "@/lib/bb-desktop";
import { getNativeShell, type NativeShell } from "@/lib/native-shell";
import {
  RECOMMENDED_MOBILE_APP,
  mobileAppInstall,
} from "@/lib/native-shell/mobile-app-update";
import { z } from "zod";
import {
  formatPairingCodeInput,
  isCompletePairingCode,
  pairingCodeFromHash,
} from "./pairing-code";
import { pairingErrorMessage, redeemPairingCode } from "./redeem-pairing";

interface PairingScreenProps {
  reason: AccessSignOutReason;
}

function returnPath(): string {
  const { pathname, search } = window.location;
  return pathname === PAIR_ROUTE_PATH ? "/" : `${pathname}${search}`;
}

const renewedSessionSchema = z.object({ renewed: z.boolean() });

function renewNativeShellSession(shell: NativeShell): Promise<boolean> {
  return shell
    .request("renew-session", {})
    .then((result) => renewedSessionSchema.parse(result).renewed);
}

function NativeShellSignIn({ shell }: { shell: NativeShell }) {
  const [renewFailed, setRenewFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void renewNativeShellSession(shell).then(
      (renewed) => {
        if (cancelled) return;
        if (renewed) window.location.replace(returnPath());
        else setRenewFailed(true);
      },
      () => {
        if (!cancelled) setRenewFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [shell]);
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm space-y-1 rounded-lg border border-border bg-card p-5">
        <h1 className="text-base font-semibold">
          {renewFailed ? "Sign in again from the app" : "Reconnecting to bb…"}
        </h1>
        {renewFailed && (
          <p className="text-sm text-subtle-foreground">
            This phone isn't signed in to this bb anymore. Open the app's
            Settings → Servers and choose Sign in again.
          </p>
        )}
      </div>
    </main>
  );
}

type RenewDesktopSession = () => Promise<BbDesktopRenewServerSessionResult>;

const DESKTOP_SESSION_RETRY_DELAY_MS = 10_000;
const DESKTOP_RENEWAL_RELOAD_KEY = "bb.desktop-session-renewal-reload";
const DESKTOP_RENEWAL_RELOAD_GUARD_MS = 60_000;

function desktopSessionRenewer(): RenewDesktopSession | null {
  const desktop = getBbDesktopInfo();
  if (desktop?.renewServerSession === undefined) return null;
  return desktop.renewServerSession.bind(desktop);
}

function reloadedAfterRenewalMomentsAgo(): boolean {
  try {
    const reloadedAt = Number(
      window.sessionStorage.getItem(DESKTOP_RENEWAL_RELOAD_KEY),
    );
    return Date.now() - reloadedAt < DESKTOP_RENEWAL_RELOAD_GUARD_MS;
  } catch {
    return false;
  }
}

function rememberRenewalReload(): void {
  try {
    window.sessionStorage.setItem(
      DESKTOP_RENEWAL_RELOAD_KEY,
      String(Date.now()),
    );
  } catch {}
}

function DesktopReconnecting({
  renew,
  onSignedOut,
}: {
  renew: RenewDesktopSession;
  onSignedOut: () => void;
}) {
  const [retrying, setRetrying] = useState(false);
  useEffect(() => {
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const attempt = (): void => {
      void renew()
        .then(
          (result) => result.outcome,
          () => "failed" as const,
        )
        .then((outcome) => {
          if (cancelled) return;
          if (outcome === "failed") {
            setRetrying(true);
            retryTimer = setTimeout(attempt, DESKTOP_SESSION_RETRY_DELAY_MS);
          } else if (
            outcome === "signed-out" ||
            reloadedAfterRenewalMomentsAgo()
          ) {
            onSignedOut();
          } else {
            rememberRenewalReload();
            window.location.replace(returnPath());
          }
        });
    };
    attempt();
    return () => {
      cancelled = true;
      if (retryTimer !== null) clearTimeout(retryTimer);
    };
  }, [renew, onSignedOut]);
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm space-y-1 rounded-lg border border-border bg-card p-5">
        <h1 className="text-base font-semibold">Reconnecting to bb…</h1>
        {retrying && (
          <>
            <p className="text-sm text-subtle-foreground">
              This computer can't reach this bb yet. bb keeps trying.
            </p>
            <Button
              variant="link"
              className="h-auto px-0"
              onClick={onSignedOut}
            >
              Sign in with a code instead
            </Button>
          </>
        )}
      </div>
    </main>
  );
}

function DesktopSignIn({
  renew,
  ...props
}: PairingScreenProps & { renew: RenewDesktopSession }) {
  const [showCodeForm, setShowCodeForm] = useState(false);
  const showCode = useCallback(() => setShowCodeForm(true), []);
  return showCodeForm ? (
    <CodePairingScreen {...props} />
  ) : (
    <DesktopReconnecting renew={renew} onSignedOut={showCode} />
  );
}

export function PairingScreen(props: PairingScreenProps) {
  const shell = getNativeShell();
  const [renewDesktopSession] = useState(desktopSessionRenewer);
  if (shell?.handshake.deviceAccess === "sign-in") {
    return <NativeShellSignIn shell={shell} />;
  }
  return renewDesktopSession === null ? (
    <CodePairingScreen {...props} />
  ) : (
    <DesktopSignIn {...props} renew={renewDesktopSession} />
  );
}

function CodePairingScreen({ reason }: PairingScreenProps) {
  const mobileApp = mobileAppInstall(getNativeShell()?.handshake ?? null, true);
  const [code, setCode] = useState(() =>
    window.location.pathname === PAIR_ROUTE_PATH
      ? (pairingCodeFromHash(window.location.hash) ?? "")
      : "",
  );
  const redeem = useMutation({
    mutationFn: (pairingCode: string) =>
      redeemPairingCode(pairingCode, getBbDesktopInfo()),
    meta: { showErrorToast: false },
    onSuccess: () => window.location.replace(returnPath()),
  });
  const autoSubmitted = useRef(false);

  useEffect(() => {
    if (autoSubmitted.current) return;
    autoSubmitted.current = true;
    if (window.location.hash.length > 0) {
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${window.location.search}`,
      );
    }
    if (isCompletePairingCode(code)) redeem.mutate(code);
  }, [code, redeem]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (isCompletePairingCode(code)) redeem.mutate(code);
  };

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4">
      <form
        onSubmit={submit}
        className="w-full max-w-sm space-y-4 rounded-lg border border-border bg-card p-5"
      >
        <div className="space-y-1">
          <h1 className="text-base font-semibold">Sign in to this bb</h1>
          <p className="text-sm text-subtle-foreground">
            On the server machine run <code>bb access pair</code>, or open
            Settings → Devices on a device that is already signed in, then enter
            the code.
          </p>
          {reason === "credential_requires_https" && (
            <p className="text-sm text-subtle-foreground">
              This browser signed in over HTTPS, so it can't use that sign-in on
              this plain HTTP address. Open the HTTPS address, or sign in again
              here.
            </p>
          )}
          {mobileApp?.updateNeeded === true && (
            <p className="text-sm text-subtle-foreground">
              {RECOMMENDED_MOBILE_APP.updateReason}{" "}
              <a
                href={mobileApp.downloadUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2"
              >
                Get the latest app
              </a>{" "}
              and it signs in for you, or enter a code below.
            </p>
          )}
        </div>
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">Pairing code</span>
          <Input
            autoFocus
            autoCapitalize="characters"
            autoComplete="one-time-code"
            spellCheck={false}
            placeholder="XXXXX-XXXXX"
            className="font-mono tracking-widest"
            value={code}
            onChange={(event) =>
              setCode(formatPairingCodeInput(event.target.value))
            }
          />
        </label>
        {redeem.isError && (
          <p role="alert" className="text-sm text-destructive">
            {pairingErrorMessage(redeem.error)}
          </p>
        )}
        <Button
          type="submit"
          className="w-full"
          disabled={!isCompletePairingCode(code) || redeem.isPending}
        >
          {redeem.isPending ? "Signing in…" : "Sign in"}
        </Button>
      </form>
    </main>
  );
}
