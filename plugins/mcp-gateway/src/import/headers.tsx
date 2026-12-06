import { useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { rpcContract } from "../server.js";
import type { Connection } from "../service.js";

export function ImportHeaders({
  connection,
  onChanged,
}: {
  connection: Connection;
  onChanged(connection: Connection): void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [missing, setMissing] = useState<string[]>([]);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void rpc
      .call("imports.needsValues", { connection: connection.id })
      .then((names) => {
        if (active) setMissing(names);
      })
      .catch(() => {
        if (active) setError("Could not check which keys to re-enter.");
      });
    return () => {
      active = false;
    };
  }, [rpc, connection]);
  const names = [...missing, ...connection.headerNames];
  const save = async (form: HTMLFormElement): Promise<void> => {
    setBusy(true);
    setError("");
    const data = new FormData(form);
    try {
      const { connection: updated } = await rpc.call("connections.update", {
        connection: connection.id,
        update: {
          headers: Object.fromEntries(
            names.map((name) => [name, String(data.get(name) ?? "")]),
          ),
        },
      });
      setEditing(false);
      setMissing([]);
      onChanged(updated);
    } catch {
      setError("Could not save the headers.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {missing.length > 0 && (
        <div className="space-y-2 border-b border-border py-3">
          <p className="text-sm font-medium">Needs a key</p>
          <p className="text-xs text-muted-foreground">
            Re-enter {missing.join(", ")}. No values were copied from{" "}
            {connection.importedFrom?.agent}.
          </p>
          {editing ? (
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                void save(e.currentTarget);
              }}
            >
              {names.map((name) => (
                <Label key={name} className="block">
                  {name}
                  <Input
                    name={name}
                    type="password"
                    autoComplete="off"
                    required
                    disabled={busy}
                  />
                </Label>
              ))}
              {connection.headerNames.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  This replaces all stored headers. Re-enter each value.
                </p>
              )}
              <Button
                size="sm"
                variant="ghost"
                type="button"
                disabled={busy}
                onClick={() => setEditing(false)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={busy}>
                Save headers
              </Button>
            </form>
          ) : (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setEditing(true)}
            >
              Enter values
            </Button>
          )}
        </div>
      )}
    </>
  );
}
