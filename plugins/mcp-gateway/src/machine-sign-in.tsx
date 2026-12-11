import { useState } from "react";
import {
  useRpc,
  type StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { KeyArea, KeyField } from "./key-field.js";
import { ServerChoice, firstPick } from "./server-choice.js";
import type { ServerChoiceView } from "./server-choice.js";
import type { rpcContract } from "./server.js";
import { machineLabel, machineSetupProblem } from "./settings-text.js";

type Contract = typeof rpcContract;
type Connection = StandardSchemaV1InferOutput<
  Contract["connections.list"]["output"]
>["connections"][number];

type Kind = "secret" | "key";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function MachineSignIn({
  connection,
  offered,
  onChanged,
}: {
  connection: Connection;
  offered: boolean;
  onChanged(): void;
}) {
  const rpc = useRpc<Contract>();
  const { machine } = connection;
  const [editing, setEditing] = useState(false);
  const [clientId, setClientId] = useState("");
  const [kind, setKind] = useState<Kind>("secret");
  const [secret, setSecret] = useState("");
  const [privateKey, setPrivateKey] = useState("");
  const [busy, setBusy] = useState<"saving" | "forgetting" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [choice, setChoice] = useState<ServerChoiceView | null>(null);
  const [picked, setPicked] = useState<string | null>(null);

  if (machine === null && !offered && !editing) return null;

  const close = (): void => {
    setEditing(false);
    setClientId("");
    setSecret("");
    setPrivateKey("");
    setKind("secret");
  };

  const open = (): void => {
    setClientId(machine?.clientId ?? "");
    setKind(machine?.kind ?? "secret");
    setSecret("");
    setPrivateKey("");
    setError(null);
    setChoice(null);
    setPicked(null);
    setEditing(true);
    void rpc
      .call("connections.authorizationServers", { connection: connection.id })
      .then((found) => {
        const [only] = found.options;
        if (found.options.length < 2 && found.previous === null) return;
        const view: ServerChoiceView = {
          ...found,
          message:
            found.previous === null
              ? `${connection.name} lets bb sign in at ${found.options.length} authorization servers. Choose one for the machine sign-in.`
              : found.options.length === 1 && only !== undefined
                ? `${connection.name} now signs in at ${only.label} instead of ${found.previous.label}.`
                : `${connection.name} no longer signs in at ${found.previous.label}. Choose where bb signs in.`,
        };
        setChoice(view);
        setPicked(firstPick(view));
      })
      .catch(() => undefined);
  };

  const value = kind === "secret" ? secret : privateKey;
  const ready =
    clientId.trim() !== "" &&
    value.trim() !== "" &&
    (choice === null || picked !== null);

  const save = async (): Promise<void> => {
    setBusy("saving");
    setError(null);
    try {
      const result = await rpc.call("connections.setClientCredentials", {
        connection: connection.id,
        clientId: clientId.trim(),
        ...(kind === "secret" ? { secret } : { privateKey }),
        ...(choice !== null && picked !== null
          ? { authorizationServer: picked }
          : {}),
      });
      close();
      setError(machineSetupProblem(connection.name, result));
    } catch (saveError) {
      setError(errorMessage(saveError));
    }
    setBusy(null);
    onChanged();
  };

  const forget = async (): Promise<void> => {
    setBusy("forgetting");
    setError(null);
    try {
      await rpc.call("connections.signOut", { connection: connection.id });
    } catch (forgetError) {
      setError(errorMessage(forgetError));
    }
    setBusy(null);
    close();
    onChanged();
  };

  const refused = machine?.refusedAt ?? null;

  return (
    <div className="border-b border-border py-3 text-sm last:border-b-0">
      <div className="grid grid-cols-[9rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2 sm:grid-cols-[9rem_minmax(0,1fr)_auto]">
        <span className="text-muted-foreground">Machine sign-in</span>
        <span className="min-w-0 break-words text-foreground">
          {machine === null ? "Not set up" : machineLabel(machine)}
        </span>
        <div className="col-start-2 flex flex-wrap items-center gap-2 sm:col-start-3">
          {editing ? null : (
            <Button
              type="button"
              size="sm"
              variant={refused === null ? "outline" : "default"}
              disabled={busy !== null}
              onClick={open}
            >
              {machine === null ? "Set up" : "Change credentials"}
            </Button>
          )}
          {machine === null ? null : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy !== null}
              onClick={() => void forget()}
            >
              {busy === "forgetting" ? "Forgetting…" : "Forget"}
            </Button>
          )}
        </div>
      </div>

      {editing ? (
        <form
          aria-label="Machine sign-in"
          className="mt-3 space-y-3 sm:pl-[9.75rem]"
          onSubmit={(event) => {
            event.preventDefault();
            if (ready) void save();
          }}
        >
          <p className="text-xs text-muted-foreground">
            For a server that signs in bb itself with OAuth client credentials.
            A machine sign-in acts for bb, not for a person: every agent that
            can use this connection (see Who can use it) acts with these
            credentials.
          </p>
          <div className="space-y-1.5">
            <Label htmlFor="mcp-machine-client-id">Client ID</Label>
            <Input
              id="mcp-machine-client-id"
              spellCheck={false}
              autoComplete="off"
              className="font-mono"
              value={clientId}
              disabled={busy !== null}
              onChange={(event) => setClientId(event.target.value)}
            />
          </div>
          <RadioGroup
            aria-label="How bb proves it is the client"
            className="flex flex-wrap gap-4"
            value={kind}
            disabled={busy !== null}
            onValueChange={(next) => {
              if (next === "secret" || next === "key") setKind(next);
            }}
          >
            <div className="flex items-center gap-2">
              <RadioGroupItem id="mcp-machine-kind-secret" value="secret" />
              <Label htmlFor="mcp-machine-kind-secret">Client secret</Label>
            </div>
            <div className="flex items-center gap-2">
              <RadioGroupItem id="mcp-machine-kind-key" value="key" />
              <Label htmlFor="mcp-machine-kind-key">Private key</Label>
            </div>
          </RadioGroup>
          {kind === "secret" ? (
            <KeyField
              id="mcp-machine-secret"
              name="Client secret"
              hideLabel
              description={null}
              placeholder="Client secret"
              value={secret}
              disabled={busy !== null}
              onChange={setSecret}
            />
          ) : (
            <KeyArea
              id="mcp-machine-key"
              name="Private key"
              hideLabel
              description="An unencrypted PKCS#8 PEM for an EC (P-256, P-384, P-521) or RSA key. bb signs a short assertion with it for each token."
              placeholder="-----BEGIN PRIVATE KEY-----"
              value={privateKey}
              disabled={busy !== null}
              onChange={setPrivateKey}
            />
          )}
          {choice === null ? null : (
            <ServerChoice
              id={`mcp-machine-server-${connection.id}`}
              choice={choice}
              value={picked}
              disabled={busy !== null}
              onChange={setPicked}
            />
          )}
          <p className="text-xs text-muted-foreground">
            Sealed on this bb server. Never shown again and never sent to an
            agent.
          </p>
          <div className="flex items-center gap-2">
            <Button type="submit" size="sm" disabled={busy !== null || !ready}>
              {busy === "saving" ? "Signing in…" : "Save and sign in"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy !== null}
              onClick={close}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : null}

      {error === null ? null : (
        <p
          className="mt-2 break-words text-xs text-destructive sm:pl-[9.75rem]"
          role="alert"
        >
          {error}
        </p>
      )}
    </div>
  );
}
