import { useState } from "react";
import {
  experimental_Icon as Icon,
  useBbNavigate,
  useRealtime,
  useRpc,
  type StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { rpcContract } from "./server.js";
import {
  pastedCallbackUrl,
  signInCallbackOrigin,
  signInEvent,
  signInLabel,
} from "./settings-text.js";

type Contract = typeof rpcContract;
type Connection = StandardSchemaV1InferOutput<
  Contract["connections.list"]["output"]
>["connections"][number];

type Phase =
  | { kind: "idle" }
  | { kind: "starting" }
  | { kind: "waiting"; url: string; needsPaste: boolean }
  | { kind: "finishing"; url: string; needsPaste: boolean }
  | { kind: "signing-out" };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function SignInRow({
  connection,
  needsSignIn,
  onChanged,
}: {
  connection: Connection;
  needsSignIn: boolean;
  onChanged(): void;
}) {
  const rpc = useRpc<Contract>();
  const navigate = useBbNavigate();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [ownApp, setOwnApp] = useState(false);
  const [asked, setAsked] = useState<{
    message: string;
    redirectUri: string;
  } | null>(null);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [pasting, setPasting] = useState(false);
  const [pasted, setPasted] = useState("");

  useRealtime("sign-in", (payload) => {
    const event = signInEvent(payload);
    if (event === null || event.connectionId !== connection.id) return;
    if (event.outcome === "ended") return;
    setPhase({ kind: "idle" });
    setPasting(false);
    setPasted("");
    setError(event.outcome === "failed" ? event.message : null);
    if (event.outcome === "signed_in") {
      setAsked(null);
      setOwnApp(false);
      setClientId("");
      setClientSecret("");
    }
    onChanged();
  });

  const start = async (): Promise<void> => {
    setPhase({ kind: "starting" });
    setError(null);
    const origin = signInCallbackOrigin(window.location.origin);
    try {
      const started = await rpc.call("connections.signIn", {
        connection: connection.id,
        ...(origin === undefined ? {} : { origin }),
        ...(ownApp && clientId.trim() !== ""
          ? {
              clientId: clientId.trim(),
              ...(clientSecret === "" ? {} : { clientSecret }),
            }
          : {}),
      });
      if (started.status === "needs_client") {
        setAsked({
          message: started.message,
          redirectUri: started.redirectUri,
        });
        setOwnApp(true);
        setPhase({ kind: "idle" });
        return;
      }
      setAsked(null);
      setClientSecret("");
      navigate.openUrl(started.authorizationUrl);
      const needsPaste = origin === undefined;
      setPasting(needsPaste);
      setPhase({ kind: "waiting", url: started.authorizationUrl, needsPaste });
    } catch (startError) {
      setError(errorMessage(startError));
      setPhase({ kind: "idle" });
    }
  };

  const finish = async (): Promise<void> => {
    if (phase.kind !== "waiting") return;
    const callbackUrl = pastedCallbackUrl(pasted);
    if (callbackUrl === null) {
      setError(
        "Copy the whole address from the browser's address bar, starting with http.",
      );
      return;
    }
    const { url, needsPaste } = phase;
    setPhase({ kind: "finishing", url, needsPaste });
    setError(null);
    try {
      await rpc.call("connections.finishSignIn", { callbackUrl });
    } catch (finishError) {
      setError(errorMessage(finishError));
      setPhase((current) =>
        current.kind === "finishing"
          ? { kind: "waiting", url, needsPaste }
          : current,
      );
    }
  };

  const signOut = async (): Promise<void> => {
    setPhase({ kind: "signing-out" });
    setError(null);
    try {
      await rpc.call("connections.signOut", { connection: connection.id });
    } catch (signOutError) {
      setError(errorMessage(signOutError));
    }
    setPhase({ kind: "idle" });
    onChanged();
  };

  const { signIn } = connection;
  if (connection.machine !== null) return null;
  const wantsSignIn = needsSignIn || signIn?.needsMoreAccess === true;
  if (
    signIn === null &&
    !needsSignIn &&
    phase.kind === "idle" &&
    error === null
  )
    return null;
  const busy = phase.kind !== "idle";

  return (
    <div className="border-b border-border py-3 text-sm last:border-b-0">
      <div className="grid grid-cols-[9rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2 sm:grid-cols-[9rem_minmax(0,1fr)_auto]">
        <span className="text-muted-foreground">Sign-in</span>
        <span className="min-w-0 break-words text-foreground">
          {phase.kind === "waiting" || phase.kind === "finishing"
            ? phase.needsPaste
              ? "Finish signing in in the tab that opened, then paste the address it ends on below."
              : "Finish signing in in the tab that opened."
            : signInLabel(
                signIn,
                needsSignIn,
                connection.signInEndedAt !== null,
              )}
        </span>
        <div className="col-start-2 flex flex-wrap items-center gap-2 sm:col-start-3">
          {phase.kind === "waiting" || phase.kind === "finishing" ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={phase.kind === "finishing"}
              onClick={() => {
                setPhase({ kind: "idle" });
                setPasting(false);
              }}
            >
              Cancel
            </Button>
          ) : (
            <>
              {wantsSignIn ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={busy || (ownApp && clientId.trim() === "")}
                  onClick={() => void start()}
                >
                  {phase.kind === "starting"
                    ? "Opening…"
                    : signIn === null
                      ? `Sign in to ${connection.name}`
                      : "Sign in again"}
                  <Icon name="ExternalLink" className="size-3.5" />
                </Button>
              ) : null}
              {signIn === null ? null : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void signOut()}
                >
                  {phase.kind === "signing-out" ? "Signing out…" : "Sign out"}
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      {phase.kind === "waiting" || phase.kind === "finishing" ? (
        <div className="mt-2 space-y-2 pl-[9.75rem] text-xs text-muted-foreground">
          <p>
            <a
              className="text-foreground underline underline-offset-2"
              href={phase.kind === "waiting" ? phase.url : undefined}
              target="_blank"
              rel="noreferrer"
            >
              Open the sign-in page again
            </a>
            {" · "}
            <button
              type="button"
              className="underline underline-offset-2"
              onClick={() => setPasting((current) => !current)}
            >
              It did not come back to bb
            </button>
          </p>
          {pasting ? (
            <form
              className="flex items-end gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void finish();
              }}
            >
              <div className="min-w-0 flex-1 space-y-1.5">
                <Label htmlFor="mcp-sign-in-pasted">
                  Paste the address the browser ended on
                </Label>
                <Input
                  id="mcp-sign-in-pasted"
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
                disabled={phase.kind === "finishing" || pasted.trim() === ""}
              >
                {phase.kind === "finishing" ? "Finishing…" : "Finish"}
              </Button>
            </form>
          ) : null}
        </div>
      ) : wantsSignIn && signIn === null ? (
        <Collapsible
          open={ownApp}
          onOpenChange={setOwnApp}
          className="mt-2 pl-[9.75rem]"
        >
          <CollapsibleTrigger className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Icon
              name={ownApp ? "ChevronDown" : "ChevronRight"}
              className="size-3.5"
            />
            Use my own OAuth app
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-3 space-y-2">
            {asked === null ? null : (
              <p className="break-words text-xs text-muted-foreground">
                {asked.message}
              </p>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="mcp-sign-in-client-id">Client ID</Label>
                <Input
                  id="mcp-sign-in-client-id"
                  spellCheck={false}
                  autoComplete="off"
                  className="font-mono"
                  value={clientId}
                  disabled={busy}
                  onChange={(event) => setClientId(event.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="mcp-sign-in-client-secret">
                  Client secret, if it has one
                </Label>
                <Input
                  id="mcp-sign-in-client-secret"
                  type="password"
                  spellCheck={false}
                  autoComplete="off"
                  className="font-mono"
                  value={clientSecret}
                  disabled={busy}
                  onChange={(event) => setClientSecret(event.target.value)}
                />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              Sealed on this bb server. Never shown again and never sent to an
              agent.
            </p>
          </CollapsibleContent>
        </Collapsible>
      ) : null}

      {error === null ? null : (
        <p
          className="mt-2 break-words pl-[9.75rem] text-xs text-destructive"
          role="alert"
        >
          {error}
        </p>
      )}
    </div>
  );
}
