import { useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { KeyField, keyPlaceholder, keyProblem } from "../key-field.js";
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
  const [values, setValues] = useState<Record<string, string>>({});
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
  const save = async (): Promise<void> => {
    for (const name of missing) {
      const problem = keyProblem(name, values[name] ?? "");
      if (problem !== null) {
        setError(problem);
        return;
      }
    }
    setBusy(true);
    setError("");
    try {
      const { connection: updated } = await rpc.call(
        "connections.setHeaderValues",
        {
          connection: connection.id,
          values: Object.fromEntries(
            missing.map((name) => [name, values[name] ?? ""]),
          ),
        },
      );
      setEditing(false);
      setMissing([]);
      setValues({});
      onChanged(updated);
    } catch {
      setError("Could not save the keys.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {error && (
        <p role="alert" className="text-xs text-destructive-text">
          {error}
        </p>
      )}
      {missing.length > 0 && (
        <div className="space-y-2 border-b border-border py-3">
          <p className="text-sm font-medium">Needs a key</p>
          <p className="text-xs text-muted-foreground">
            Re-enter {missing.join(", ")}. No values were copied from{" "}
            {connection.importedFrom?.agent}. Each value goes to{" "}
            {new URL(connection.url).host} only; no agent sees it.
          </p>
          {editing ? (
            <form
              className="space-y-2"
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              {missing.map((name) => (
                <KeyField
                  key={name}
                  id={`mcp-import-key-${connection.id}-${name}`}
                  name={name}
                  hideLabel={false}
                  description={null}
                  placeholder={keyPlaceholder(name)}
                  value={values[name] ?? ""}
                  disabled={busy}
                  onChange={(value) =>
                    setValues((current) => ({ ...current, [name]: value }))
                  }
                />
              ))}
              <div className="flex justify-end gap-2">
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
                  Save
                </Button>
              </div>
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
