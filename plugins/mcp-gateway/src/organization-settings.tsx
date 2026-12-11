import { useCallback, useEffect, useRef, useState } from "react";
import {
  experimental_Icon as Icon,
  useBbNavigate,
  useRealtime,
  useRpc,
  type StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ORGANIZATION_ID } from "./oauth/sign-in-ids.js";
import type { rpcContract } from "./server.js";
import { signInEvent } from "./settings-text.js";

type Contract = typeof rpcContract;
type Status = StandardSchemaV1InferOutput<
  Contract["organization.status"]["output"]
>;

type Phase =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "starting" }
  | { kind: "waiting"; url: string }
  | { kind: "signing-out" }
  | { kind: "forgetting" };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function when(at: number): string {
  return new Date(at).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export function organizationState(status: Status): string {
  if (!status.configured) return "Not set up";
  const label = status.label ?? "";
  if (status.signedIn)
    return `Signed in${status.email === null ? "" : ` as ${status.email}`} at ${label}${status.renews ? " · renews by itself" : " · sign in again when it ends"}`;
  if (status.endedAt !== null)
    return `The sign-in to ${label} ended on ${when(status.endedAt)}. Sign in again.`;
  return `Not signed in at ${label}`;
}

export function OrganizationSignIn({ onChanged }: { onChanged(): void }) {
  const rpc = useRpc<Contract>();
  const navigate = useBbNavigate();
  const [status, setStatus] = useState<Status | null>(null);
  const [editing, setEditing] = useState(false);
  const [issuer, setIssuer] = useState("");
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const active = useRef(true);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const next = await rpc.call("organization.status", {
        origin: window.location.origin,
      });
      if (active.current) setStatus(next);
    } catch (statusError) {
      if (active.current) setError(errorMessage(statusError));
    }
  }, [rpc]);

  useEffect(() => {
    active.current = true;
    void rpc
      .call("organization.status", { origin: window.location.origin })
      .then(
        (next) => {
          if (active.current) setStatus(next);
        },
        (statusError: unknown) => {
          if (active.current) setError(errorMessage(statusError));
        },
      );
    return () => {
      active.current = false;
    };
  }, [rpc]);

  useRealtime("sign-in", (payload) => {
    const event = signInEvent(payload);
    if (event === null || event.connectionId !== ORGANIZATION_ID) return;
    setPhase({ kind: "idle" });
    setError(event.outcome === "failed" ? event.message : null);
    void refresh();
    if (event.outcome === "signed_in") onChanged();
  });

  if (status === null) return null;
  const busy = phase.kind !== "idle" && phase.kind !== "waiting";
  const label = status.label ?? "";

  const open = (): void => {
    setIssuer(status.issuer ?? "");
    setClientId(status.clientId ?? "");
    setSecret("");
    setError(null);
    setEditing(true);
  };

  const signIn = async (): Promise<void> => {
    setPhase({ kind: "starting" });
    setError(null);
    try {
      const started = await rpc.call("organization.signIn", {
        origin: window.location.origin,
      });
      navigate.openUrl(started.authorizationUrl);
      setPhase({ kind: "waiting", url: started.authorizationUrl });
    } catch (startError) {
      setError(errorMessage(startError));
      setPhase({ kind: "idle" });
    }
  };

  const save = async (): Promise<void> => {
    setPhase({ kind: "saving" });
    setError(null);
    try {
      const next = await rpc.call("organization.set", {
        issuer: issuer.trim(),
        clientId: clientId.trim(),
        ...(secret === "" ? {} : { clientSecret: secret }),
        origin: window.location.origin,
      });
      setStatus(next);
      setEditing(false);
      setSecret("");
      onChanged();
    } catch (saveError) {
      setError(errorMessage(saveError));
    }
    setPhase({ kind: "idle" });
  };

  const leave = async (kind: "signing-out" | "forgetting"): Promise<void> => {
    setPhase({ kind });
    setError(null);
    try {
      const next = await rpc.call(
        kind === "forgetting" ? "organization.forget" : "organization.signOut",
        { origin: window.location.origin },
      );
      setStatus(next);
      onChanged();
    } catch (leaveError) {
      setError(errorMessage(leaveError));
    }
    setPhase({ kind: "idle" });
  };

  return (
    <section
      aria-labelledby="mcp-organization-title"
      className="rounded-lg border border-border bg-card px-4 py-3 text-sm"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 grow basis-60 space-y-0.5">
          <h4
            id="mcp-organization-title"
            className="font-medium text-foreground"
          >
            Organization sign-in
          </h4>
          <p className="break-words text-foreground">
            {phase.kind === "waiting"
              ? "Finish signing in in the tab that opened."
              : organizationState(status)}
          </p>
          <p className="text-xs text-muted-foreground">
            {status.configured
              ? `${status.connections === 1 ? "1 connection signs" : `${status.connections} connections sign`} in through it. Client ID ${status.clientId ?? ""}${status.hasSecret ? " with a secret" : ""}.`
              : "Sign in once with your organization's identity provider, and bb gets the tokens for servers your organization manages."}
          </p>
        </div>
        {editing ? null : (
          <div className="flex flex-wrap items-center gap-2">
            {phase.kind === "waiting" ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setPhase({ kind: "idle" })}
              >
                Cancel
              </Button>
            ) : status.configured && !status.signedIn ? (
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => void signIn()}
              >
                {phase.kind === "starting"
                  ? "Opening…"
                  : `Sign in with ${label}`}
                <Icon name="ExternalLink" className="size-3.5" />
              </Button>
            ) : null}
            {status.configured && status.signedIn ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void leave("signing-out")}
              >
                {phase.kind === "signing-out" ? "Signing out…" : "Sign out"}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={open}
            >
              {status.configured ? "Change" : "Set up"}
            </Button>
            {status.configured ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void leave("forgetting")}
              >
                {phase.kind === "forgetting" ? "Forgetting…" : "Forget"}
              </Button>
            ) : null}
          </div>
        )}
      </div>

      {phase.kind === "waiting" ? (
        <p className="mt-2 text-xs text-muted-foreground">
          <a
            className="text-foreground underline underline-offset-2"
            href={phase.url}
            target="_blank"
            rel="noreferrer"
          >
            Open the sign-in page again
          </a>
        </p>
      ) : null}

      {editing ? (
        <form
          aria-label="Organization sign-in"
          className="mt-3 space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (issuer.trim() !== "" && clientId.trim() !== "") void save();
          }}
        >
          <p className="text-xs text-muted-foreground">
            Your organization's admin registers bb at its identity provider
            (Okta, Microsoft Entra ID and others) as an OpenID Connect app, with
            this redirect address, and decides which servers bb may use.
          </p>
          <div className="space-y-1.5">
            <Label htmlFor="mcp-organization-redirect">Redirect address</Label>
            <Input
              id="mcp-organization-redirect"
              readOnly
              className="font-mono"
              value={status.redirectUri}
              onFocus={(event) => event.target.select()}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mcp-organization-issuer">Issuer</Label>
            <Input
              id="mcp-organization-issuer"
              spellCheck={false}
              autoComplete="off"
              className="font-mono"
              placeholder="https://acme.okta.com"
              value={issuer}
              disabled={busy}
              onChange={(event) => setIssuer(event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mcp-organization-client-id">Client ID</Label>
            <Input
              id="mcp-organization-client-id"
              spellCheck={false}
              autoComplete="off"
              className="font-mono"
              value={clientId}
              disabled={busy}
              onChange={(event) => setClientId(event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mcp-organization-secret">
              Client secret, if it has one
            </Label>
            <Input
              id="mcp-organization-secret"
              type="password"
              spellCheck={false}
              autoComplete="off"
              className="font-mono"
              placeholder={
                status.hasSecret ? "Leave empty to keep the secret bb has" : ""
              }
              value={secret}
              disabled={busy}
              onChange={(event) => setSecret(event.target.value)}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            Sealed on this bb server, with what bb gets from the sign-in. Never
            shown again and never sent to an agent.
          </p>
          <div className="flex items-center gap-2">
            <Button
              type="submit"
              size="sm"
              disabled={busy || issuer.trim() === "" || clientId.trim() === ""}
            >
              {phase.kind === "saving" ? "Checking…" : "Save"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => setEditing(false)}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : null}

      {error === null ? null : (
        <p className="mt-2 break-words text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
