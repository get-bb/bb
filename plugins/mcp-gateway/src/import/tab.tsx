import { useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import type { rpcContract } from "../server.js";
import { addressLabel } from "../settings-text.js";
import type { ImportApplied, ImportScan } from "./contract.js";
import type { ImportMachines } from "./plugin.js";
import { commandLine } from "../stdio/spec.js";

interface Actions {
  onCancel(): void;
  onImported(result: ImportApplied): void;
  busy: boolean;
  setBusy(value: boolean): void;
}

export function ImportTab(actions: Actions) {
  const rpc = useRpc<typeof rpcContract>();
  const [machines, setMachines] = useState<ImportMachines | null>(null);
  const [error, setError] = useState("");
  const [hostId, setHostId] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void rpc
      .call("imports.machines", null)
      .then((list) => {
        if (active) {
          setMachines(list);
          setHostId(list.defaultId);
        }
      })
      .catch(() => {
        if (active) setError("Could not list the machines.");
      });
    return () => {
      active = false;
    };
  }, [rpc]);
  return (
    <div className="flex flex-col gap-3">
      <Label>
        Found on
        <select
          aria-label="Found on"
          className="ml-2 rounded-md border border-input bg-background p-1"
          value={hostId ?? ""}
          disabled={actions.busy || !machines?.defaultId}
          onChange={(e) => setHostId(e.target.value)}
        >
          {hostId === null && (
            <option value="">
              {machines === null ? "Loading…" : "No online machines"}
            </option>
          )}
          {machines?.machines.map((m) => (
            <option key={m.id} value={m.id} disabled={m.status !== "connected"}>
              {m.name}
              {m.status !== "connected" ? " (offline)" : ""}
            </option>
          ))}
        </select>
      </Label>
      {error && <p role="alert">{error}</p>}
      {hostId === null ? (
        <Button variant="ghost" onClick={actions.onCancel}>
          Cancel
        </Button>
      ) : (
        <MachineScan key={hostId} hostId={hostId} {...actions} />
      )}
    </div>
  );
}

function MachineScan({
  hostId,
  onCancel,
  onImported,
  busy,
  setBusy,
}: Actions & { hostId: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const [path, setPath] = useState("");
  const [query, setQuery] = useState<{ projectPath: string | null }>({
    projectPath: null,
  });
  const [scan, setScan] = useState<ImportScan | null>(null);
  const [keys, setKeys] = useState<string[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void rpc
      .call("imports.scan", { hostId, ...query })
      .then((result) => {
        if (!active) return;
        setScan(result);
        setKeys(
          result.found
            .filter((e) => e.importable)
            .slice(0, 50)
            .map((e) => e.key),
        );
      })
      .catch((e: unknown) => {
        if (active)
          setError(
            e instanceof Error ? e.message : "Could not scan this machine.",
          );
      });
    return () => {
      active = false;
    };
  }, [rpc, hostId, query]);
  const apply = async (): Promise<void> => {
    setBusy(true);
    setError("");
    try {
      onImported(await rpc.call("imports.apply", { hostId, ...query, keys }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Import failed.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <details className="text-xs text-muted-foreground">
        <summary>Include a project directory</summary>
        <form
          className="mt-2 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setScan(null);
            setKeys([]);
            setError("");
            setQuery({ projectPath: path.trim() || null });
          }}
        >
          <Input
            aria-label="Project directory"
            placeholder="Absolute path on this machine"
            value={path}
            disabled={busy}
            onChange={(e) => setPath(e.target.value)}
          />
          <Button variant="outline" type="submit" disabled={busy}>
            Scan
          </Button>
        </form>
      </details>
      <div className="divide-y divide-border rounded-lg border border-border">
        {scan?.found.map((entry) => (
          <label key={entry.key} className="flex items-center gap-3 px-3 py-2">
            <Checkbox
              aria-label={entry.name}
              disabled={
                busy ||
                !entry.importable ||
                (keys.length >= 50 && !keys.includes(entry.key))
              }
              checked={keys.includes(entry.key)}
              onCheckedChange={(checked) =>
                setKeys((current) =>
                  checked === true
                    ? [...current, entry.key]
                    : current.filter((k) => k !== entry.key),
                )
              }
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">
                {entry.name}
              </span>
              <span className="block truncate text-xs text-muted-foreground">
                {entry.agent} ·{" "}
                {entry.url
                  ? addressLabel(entry.url)
                  : entry.command
                    ? commandLine({ command: entry.command, args: entry.args })
                    : entry.transport === "stdio"
                      ? "Local command"
                      : "Address withheld"}
              </span>
            </span>
            <span
              className="text-xs text-muted-foreground"
              title={entry.reason ?? entry.needsValues.join(", ")}
            >
              {entry.existing
                ? "Already connected"
                : (entry.reason ??
                  (entry.transport === "stdio"
                    ? entry.needsValues.length
                      ? "Values to enter, asks before it runs"
                      : "Asks before it runs"
                    : entry.needsValues.length
                      ? "Key to re-enter"
                      : ""))}
            </span>
          </label>
        ))}
        {!scan?.found.length && (
          <p className="p-3 text-sm text-muted-foreground">
            {scan
              ? "No server definitions found."
              : error || "Looking for servers…"}
          </p>
        )}
      </div>
      {scan?.unreadable.map((file) => (
        <p className="break-all text-xs text-muted-foreground" key={file.path}>
          {file.path}: {file.error}
        </p>
      ))}
      {keys.length >= 50 && (
        <p className="text-xs text-muted-foreground">
          Import up to 50 at a time.
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        bb copies the definition only. Nothing runs and no token or environment
        value is copied: a command runs only after you approve it. Your agents'
        own settings stay as they are.
      </p>
      {error && scan && <p role="alert">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button disabled={busy || !keys.length} onClick={() => void apply()}>
          {busy ? "Importing…" : "Import " + keys.length}
        </Button>
      </div>
    </>
  );
}
