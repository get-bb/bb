import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@get-bb/plugin/experimental-ui";
import type { PendingInteractionProps } from "@get-bb/plugin/ui";
import { Navigate } from "@get-bb/plugin";
import { useEvent, useService } from "@get-bb/plugin/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { McpGateway } from "./contract.js";
import {
  pastedCallbackUrl,
  reasonSentence,
  signInCallbackOrigin,
  signInEvent,
} from "./settings-text.js";
import { ServerChoice, firstPick } from "./server-choice.js";
import type { ServerChoiceView } from "./server-choice.js";
import { signInCardPayloadSchema } from "./sign-in-card.js";
import { ORGANIZATION_ID } from "./oauth/sign-in-ids.js";

type Phase = "idle" | "starting" | "waiting" | "finishing" | "done";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function SignInCard({
  interaction,
  submit,
  cancel,
}: PendingInteractionProps) {
  const parsed = useMemo(
    () => signInCardPayloadSchema.safeParse(interaction.payload),
    [interaction.payload],
  );
  const rpc = useService(McpGateway);
  const navigate = useService(Navigate);
  const [phase, setPhase] = useState<Phase>("idle");
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsClient, setNeedsClient] = useState<string | null>(null);
  const [needsPaste, setNeedsPaste] = useState(false);
  const [pasting, setPasting] = useState(false);
  const [pasted, setPasted] = useState("");
  const [choice, setChoice] = useState<ServerChoiceView | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const payload = parsed.success ? parsed.data : null;
  const connectionId = payload?.connectionId ?? null;

  const done = async (): Promise<void> => {
    setPhase("done");
    try {
      await submit({ signedIn: true });
    } catch (submitError) {
      setError(errorMessage(submitError));
      setPhase("idle");
    }
  };

  const finish = useRef(done);
  useEffect(() => {
    finish.current = done;
  });
  const need = payload?.need ?? null;

  useEvent(McpGateway, "signInChanged", (event) => {
    const parsedEvent = signInEvent(event);
    const watched = need === "organization" ? ORGANIZATION_ID : connectionId;
    if (parsedEvent === null || parsedEvent.connectionId !== watched) return;
    if (parsedEvent.outcome === "signed_in") void done();
    else if (parsedEvent.outcome === "failed") {
      setError(parsedEvent.message);
      setPasting(false);
      setPasted("");
      setPhase("idle");
    }
  });

  useEffect(() => {
    if (need !== "organization") return;
    let current = true;
    void rpc
      .organizationStatus({})
      .then((status) => {
        if (current && status.signedIn) void finish.current();
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [need, rpc]);

  useEffect(() => {
    if (connectionId === null || need !== "sign_in") return;
    let current = true;
    void rpc
      .connectionsList()
      .then(({ connections }) => {
        const found = connections.find((entry) => entry.id === connectionId);
        if (
          current &&
          found?.signIn !== null &&
          found?.signIn !== undefined &&
          !found.signIn.needsMoreAccess
        )
          void finish.current();
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [connectionId, need, rpc]);

  if (payload === null) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          This sign-in request is invalid.
        </p>
        <Button
          variant="outline"
          onClick={() => void cancel().catch(() => undefined)}
        >
          Dismiss
        </Button>
      </div>
    );
  }

  const start = async (): Promise<void> => {
    setPhase("starting");
    setError(null);
    const origin = signInCallbackOrigin(window.location.origin);
    try {
      if (payload.need === "organization") {
        const opened = await rpc.organizationSignIn(
          origin === undefined ? {} : { origin },
        );
        setUrl(opened.authorizationUrl);
        setNeedsPaste(origin === undefined);
        setPasting(origin === undefined);
        navigate.openUrl(opened.authorizationUrl);
        setPhase("waiting");
        return;
      }
      const started = await rpc.connectionsSignIn({
        connection: payload.connectionId,
        ...(origin === undefined ? {} : { origin }),
        ...(choice !== null && picked !== null
          ? { authorizationServer: picked }
          : {}),
      });
      if (started.status === "choose_server") {
        setChoice(started);
        setPicked(firstPick(started));
        setPhase("idle");
        return;
      }
      if (started.status === "needs_client") {
        setNeedsClient(started.message);
        setPhase("idle");
        return;
      }
      if (started.status === "signed_in") {
        await done();
        return;
      }
      setUrl(started.authorizationUrl);
      const fallback = origin === undefined;
      setNeedsPaste(fallback);
      setPasting(fallback);
      navigate.openUrl(started.authorizationUrl);
      setPhase("waiting");
    } catch (startError) {
      setError(errorMessage(startError));
      setPhase("idle");
    }
  };

  const finishPasted = async (): Promise<void> => {
    if (phase !== "waiting") return;
    const callbackUrl = pastedCallbackUrl(pasted);
    if (callbackUrl === null) {
      setError(
        "Copy the whole address from the browser's address bar, starting with http.",
      );
      return;
    }
    setPhase("finishing");
    setError(null);
    try {
      await rpc.connectionsFinishSignIn({ callbackUrl });
    } catch (finishError) {
      setError(errorMessage(finishError));
      setPhase((current) => (current === "finishing" ? "waiting" : current));
    }
  };

  const waiting = phase === "waiting" || phase === "finishing";
  const busy =
    phase === "starting" || phase === "finishing" || phase === "done";
  const organization = payload.organization ?? null;
  const title =
    payload.need === "more_access"
      ? `${payload.name} needs more access`
      : organization !== null
        ? `Sign in to your organization (${organization.label})`
        : `Sign in to ${payload.name}`;

  return (
    <div className="space-y-3 text-sm">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="flex size-5 items-center justify-center rounded bg-muted text-2xs font-medium text-foreground">
          {payload.name.charAt(0).toUpperCase()}
        </span>
        <span className="truncate">{payload.name}</span>
        <span className="truncate font-mono">{payload.address}</span>
      </div>
      <div className="space-y-1">
        <p className="font-medium text-foreground">{title}</p>
        <p className="text-muted-foreground">
          {reasonSentence(payload.reason) === ""
            ? ""
            : `${reasonSentence(payload.reason)} `}
          {organization === null
            ? "bb keeps the token; the agent never sees it."
            : `One sign-in covers ${organization.covers === 1 ? "this connection" : `${organization.covers} connections`}. bb keeps what it gets; the agent never sees it.`}
        </p>
      </div>

      {waiting ? (
        <div className="space-y-2 text-xs text-muted-foreground">
          <p>
            {needsPaste
              ? "Finish signing in in the tab that opened, then paste the address it ends on below."
              : "Finish signing in in the tab that opened."}
          </p>
          <p>
            <a
              className="text-foreground underline underline-offset-2"
              href={url ?? undefined}
              target="_blank"
              rel="noreferrer"
            >
              Open the sign-in page again
            </a>
            {" · "}
            <button
              type="button"
              className="underline underline-offset-2"
              onClick={() => setPasting((value) => !value)}
            >
              It did not come back to bb
            </button>
          </p>
          {pasting ? (
            <form
              className="flex items-end gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void finishPasted();
              }}
            >
              <div className="min-w-0 flex-1 space-y-1.5">
                <Label htmlFor={`mcp-sign-in-pasted-${interaction.id}`}>
                  Paste the address the browser ended on
                </Label>
                <Input
                  id={`mcp-sign-in-pasted-${interaction.id}`}
                  spellCheck={false}
                  autoComplete="off"
                  className="font-mono"
                  value={pasted}
                  onChange={(event) => setPasted(event.target.value)}
                />
              </div>
              <Button
                type="submit"
                size="sm"
                disabled={phase === "finishing" || pasted.trim() === ""}
              >
                {phase === "finishing" ? "Finishing…" : "Finish"}
              </Button>
            </form>
          ) : null}
        </div>
      ) : null}

      {choice === null || waiting ? null : (
        <ServerChoice
          id={`mcp-sign-in-card-server-${interaction.id}`}
          choice={choice}
          value={picked}
          disabled={busy}
          onChange={setPicked}
        />
      )}

      {needsClient === null ? null : (
        <div className="space-y-1 text-xs text-muted-foreground">
          <p className="break-words">{needsClient}</p>
          <button
            type="button"
            className="text-foreground underline underline-offset-2"
            onClick={() => navigate.toSettings()}
          >
            Use your own OAuth app in Settings
          </button>
        </div>
      )}

      {error === null ? null : (
        <p className="break-words text-xs text-destructive" role="alert">
          {error}
        </p>
      )}

      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={phase === "done"}
          onClick={() => void cancel().catch(() => undefined)}
        >
          Not now
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={busy || (choice !== null && picked === null && !waiting)}
          onClick={() => void start()}
        >
          {phase === "starting"
            ? "Opening…"
            : phase === "done"
              ? "Signed in"
              : waiting
                ? "Start again"
                : payload.need === "more_access"
                  ? "Sign in again"
                  : organization !== null
                    ? `Sign in with ${organization.label}`
                    : `Sign in to ${payload.name}`}
          <Icon name="ExternalLink" className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}
