import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  experimental_Icon as Icon,
  useRpc,
  type StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@/components/ui/confirm-delete-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  SettingsList,
  SettingsListItem,
  SettingsListMessage,
} from "@/components/ui/settings-section";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ImportTab } from "./import/tab.js";
import { ImportHeaders } from "./import/headers.js";
import type { rpcContract } from "./server.js";
import { addressLabel, nameFromAddress } from "./settings-text.js";
import { SignInRow } from "./sign-in-row.js";

type Contract = typeof rpcContract;
type Connection = StandardSchemaV1InferOutput<
  Contract["connections.list"]["output"]
>["connections"][number];
type Probe = StandardSchemaV1InferOutput<
  Contract["connections.test"]["output"]
>;
type ToolList = StandardSchemaV1InferOutput<Contract["tools.list"]["output"]>;

type View =
  | { kind: "list" }
  | { kind: "add"; tab: "remote" | "import" }
  | { kind: "connection"; id: string };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function Avatar({ name }: { name: string }) {
  return (
    <span
      aria-hidden
      className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-surface-raised text-sm font-medium text-muted-foreground"
    >
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}

function Status({
  connection,
  probe,
}: {
  connection: Connection;
  probe: Probe | undefined;
}) {
  const [tone, text] = !connection.enabled
    ? (["bg-transparent border border-muted-foreground", "Off"] as const)
    : probe === undefined
      ? ([
          "bg-muted-foreground/40",
          connection.importedFrom ? "Not tested" : "Checking…",
        ] as const)
      : probe.ok
        ? (["bg-success", "Connected"] as const)
        : probe.reason === "needs_sign_in"
          ? (["bg-warning", "Needs sign-in"] as const)
          : (["bg-warning", "Can't reach"] as const);
  return (
    <span className="flex items-center gap-2 whitespace-nowrap text-sm text-foreground">
      <span aria-hidden className={`size-1.5 rounded-full ${tone}`} />
      {text}
    </span>
  );
}

function probeDetail(probe: Probe | undefined): string {
  if (probe === undefined) return "Checking the server…";
  if (!probe.ok) {
    return probe.reason === "needs_sign_in"
      ? "The server asks you to sign in."
      : probe.error;
  }
  const tools = probe.toolCount === 1 ? "1 tool" : `${probe.toolCount} tools`;
  return `${probe.serverName} ${probe.serverVersion} · protocol ${probe.protocolVersion} · ${tools}`;
}

function AddConnection({
  onCancel,
  onAdded,
}: {
  onCancel(): void;
  onAdded(connection: Connection, probe: Probe): void;
}) {
  const rpc = useRpc<Contract>();
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [withHeader, setWithHeader] = useState(false);
  const [headerName, setHeaderName] = useState("Authorization");
  const [headerValue, setHeaderValue] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const added = await rpc.call("connections.add", {
        url: url.trim(),
        name: name.trim() === "" ? nameFromAddress(url) : name.trim(),
        ...(withHeader && headerValue !== ""
          ? { headers: { [headerName.trim()]: headerValue } }
          : {}),
      });
      onAdded(added.connection, added.probe);
    } catch (addError) {
      setError(errorMessage(addError));
      setBusy(false);
    }
  };

  return (
    <form
      className="flex max-w-xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="mcp-connection-url">Server address</Label>
        <Input
          id="mcp-connection-url"
          type="url"
          required
          autoFocus
          spellCheck={false}
          autoCapitalize="none"
          placeholder="https://mcp.example.com/mcp"
          className="font-mono"
          value={url}
          disabled={busy}
          onChange={(event) => setUrl(event.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          bb checks the address when you add it.
        </p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="mcp-connection-name">Name</Label>
        <Input
          id="mcp-connection-name"
          maxLength={80}
          placeholder={nameFromAddress(url) || "Name"}
          value={name}
          disabled={busy}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <Collapsible open={withHeader} onOpenChange={setWithHeader}>
        <CollapsibleTrigger className="flex items-center gap-1.5 text-sm text-foreground">
          <Icon
            name={withHeader ? "ChevronDown" : "ChevronRight"}
            className="size-3.5 text-muted-foreground"
          />
          Use an API key or header
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-3 space-y-2">
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="mcp-connection-header">Header</Label>
              <Input
                id="mcp-connection-header"
                spellCheck={false}
                className="font-mono"
                value={headerName}
                disabled={busy}
                onChange={(event) => setHeaderName(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="mcp-connection-header-value">Value</Label>
              <div className="relative">
                <Input
                  id="mcp-connection-header-value"
                  type={revealed ? "text" : "password"}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Bearer …"
                  className="pr-10 font-mono"
                  value={headerValue}
                  disabled={busy}
                  onChange={(event) => setHeaderValue(event.target.value)}
                />
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="absolute right-1 top-1/2 size-7 -translate-y-1/2 text-muted-foreground"
                  aria-label={revealed ? "Hide value" : "Show value"}
                  aria-pressed={revealed}
                  onClick={() => setRevealed((current) => !current)}
                >
                  <Icon name={revealed ? "EyeOff" : "Eye"} className="size-4" />
                </Button>
              </div>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Sealed on this bb server. Never shown again and never sent to an
            agent.
          </p>
        </CollapsibleContent>
      </Collapsible>
      {error === null ? null : (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button type="submit" disabled={busy || url.trim() === ""}>
          {busy ? "Adding…" : "Add connection"}
        </Button>
      </div>
    </form>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[9rem_minmax(0,1fr)_auto] items-center gap-3 border-b border-border py-3 text-sm last:border-b-0">
      <span className="text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

function ConnectionPage({
  connection,
  probe,
  onBack,
  onChanged,
  onRemoved,
  onTest,
  onSignInChanged,
}: {
  connection: Connection;
  probe: Probe | undefined;
  onBack(): void;
  onChanged(connection: Connection): void;
  onRemoved(): void;
  onTest(): Promise<void>;
  onSignInChanged(): void;
}) {
  const rpc = useRpc<Contract>();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [loaded, setLoaded] = useState<{
    key: string;
    listing: ToolList;
  } | null>(null);
  const toolsKey = `${connection.id}:${probe === undefined ? "" : JSON.stringify(probe)}`;
  const tools = loaded?.key === toolsKey ? loaded.listing : null;
  const [replacing, setReplacing] = useState(false);
  const [headerName, setHeaderName] = useState("Authorization");
  const [headerValue, setHeaderValue] = useState("");

  const run = async (key: string, work: () => Promise<void>): Promise<void> => {
    setBusy(key);
    setError(null);
    try {
      await work();
    } catch (workError) {
      setError(errorMessage(workError));
    } finally {
      setBusy(null);
    }
  };
  const update = (
    key: string,
    change: { enabled?: boolean; headers?: Record<string, string> },
  ): Promise<void> =>
    run(key, async () => {
      const result = await rpc.call("connections.update", {
        connection: connection.id,
        update: change,
      });
      onChanged(result.connection);
    });

  useEffect(() => {
    let active = true;
    if (!connection.enabled) return;
    rpc
      .call("tools.list", { connection: connection.id })
      .then((listing) => {
        if (active) setLoaded({ key: toolsKey, listing });
      })
      .catch((listError: unknown) => {
        if (active) {
          setLoaded({
            key: toolsKey,
            listing: {
              tools: [],
              failed: [
                { connection: connection.slug, error: errorMessage(listError) },
              ],
            },
          });
        }
      });
    return () => {
      active = false;
    };
  }, [rpc, connection.id, connection.slug, connection.enabled, toolsKey]);

  return (
    <div className="flex flex-col gap-4">
      <div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2 text-muted-foreground"
          onClick={onBack}
        >
          <Icon name="ArrowLeft" className="size-3.5" />
          Connections
        </Button>
      </div>
      <div className="flex items-center gap-3">
        <Avatar name={connection.name} />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-base font-semibold text-foreground">
            {connection.name}
          </h3>
          <p className="truncate font-mono text-xs text-muted-foreground">
            {addressLabel(connection.url)}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy !== null}
          onClick={() => void run("test", onTest)}
        >
          {busy === "test" ? "Testing…" : "Test"}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy !== null}
          onClick={() => setConfirming(true)}
        >
          Remove
        </Button>
      </div>

      <Tabs defaultValue="overview">
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="tools">Tools</TabsTrigger>
        </TabsList>
        <TabsContent value="overview">
          <div>
            <Detail label="Status">
              <div className="min-w-0">
                <Status connection={connection} probe={probe} />
                {connection.enabled ? (
                  <p className="mt-0.5 break-words text-xs text-muted-foreground">
                    {connection.importedFrom && !probe
                      ? "Use Test to check this server."
                      : probeDetail(probe)}
                  </p>
                ) : null}
              </div>
              <span />
            </Detail>
            <Detail label="On for agents">
              <span className="text-foreground">
                {connection.enabled
                  ? "Every agent in bb can use it."
                  : "No agent can use it."}
              </span>
              <Switch
                aria-label={`${connection.name} on for agents`}
                checked={connection.enabled}
                disabled={busy !== null}
                onCheckedChange={(enabled) =>
                  void update("enabled", { enabled })
                }
              />
            </Detail>
            <SignInRow
              connection={connection}
              needsSignIn={
                connection.enabled &&
                probe?.ok === false &&
                probe.reason === "needs_sign_in"
              }
              onChanged={onSignInChanged}
            />
            {connection.importedFrom && (
              <ImportHeaders connection={connection} onChanged={onChanged} />
            )}
            <Detail label="Request headers">
              <span className="min-w-0 break-words font-mono text-xs text-foreground">
                {connection.headerNames.length === 0
                  ? "None"
                  : connection.headerNames.join(", ")}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy !== null}
                onClick={() => setReplacing((current) => !current)}
              >
                {replacing ? "Cancel" : "Replace"}
              </Button>
            </Detail>
            {replacing ? (
              <form
                className="flex flex-col gap-2 border-b border-border py-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  void update("headers", {
                    headers:
                      headerValue === ""
                        ? {}
                        : { [headerName.trim()]: headerValue },
                  }).then(() => {
                    setReplacing(false);
                    setHeaderValue("");
                  });
                }}
              >
                <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] items-end gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="mcp-replace-header">Header</Label>
                    <Input
                      id="mcp-replace-header"
                      spellCheck={false}
                      className="font-mono"
                      value={headerName}
                      onChange={(event) => setHeaderName(event.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="mcp-replace-header-value">Value</Label>
                    <Input
                      id="mcp-replace-header-value"
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                      className="font-mono"
                      value={headerValue}
                      onChange={(event) => setHeaderValue(event.target.value)}
                    />
                  </div>
                  <Button type="submit" size="sm" disabled={busy !== null}>
                    Save
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  This replaces every stored header. Leave the value empty to
                  send none.
                </p>
              </form>
            ) : null}
            <Detail label="Short name">
              <span className="min-w-0 text-xs text-muted-foreground">
                <span className="font-mono text-foreground">
                  {connection.slug}
                </span>{" "}
                · the start of every tool name, as in{" "}
                <span className="font-mono">{connection.slug}__tool</span>
              </span>
              <span />
            </Detail>
          </div>
        </TabsContent>
        <TabsContent value="tools">
          <SettingsList label="Tools">
            {!connection.enabled ? (
              <SettingsListMessage>
                Turn the connection on to see its tools.
              </SettingsListMessage>
            ) : tools === null ? (
              <SettingsListMessage>Loading the tools…</SettingsListMessage>
            ) : tools.failed.length > 0 ? (
              <SettingsListMessage>
                {tools.failed[0]?.error ?? "The server could not be reached."}
              </SettingsListMessage>
            ) : tools.tools.length === 0 ? (
              <SettingsListMessage>
                This server offers no tools.
              </SettingsListMessage>
            ) : (
              tools.tools.map((tool) => (
                <SettingsListItem
                  key={tool.name}
                  title={<span className="font-mono text-sm">{tool.name}</span>}
                  description={tool.description ?? tool.title ?? undefined}
                />
              ))
            )}
          </SettingsList>
        </TabsContent>
      </Tabs>

      {error === null ? null : (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}

      <ConfirmDeleteDialog open={confirming} onOpenChange={setConfirming}>
        <ConfirmDeleteDialogContent
          title={`Remove ${connection.name}?`}
          description="Agents lose its tools at once. Its stored headers are deleted."
          confirmLabel="Remove"
          pending={busy === "remove"}
          onCancel={() => setConfirming(false)}
          onConfirm={() =>
            void run("remove", async () => {
              await rpc.call("connections.remove", {
                connection: connection.id,
              });
              setConfirming(false);
              onRemoved();
            })
          }
        />
      </ConfirmDeleteDialog>
    </div>
  );
}

export function ConnectionsSettings() {
  const rpc = useRpc<Contract>();
  const [connections, setConnections] = useState<Connection[] | null>(null);
  const [probes, setProbes] = useState<Record<string, Probe>>({});
  const [view, setView] = useState<View>({ kind: "list" });
  const [error, setError] = useState<string | null>(null);
  const active = useRef(true);
  const [importBusy, setImportBusy] = useState(false);
  const [notice, setNotice] = useState("");

  const test = useCallback(
    async (connection: Connection): Promise<void> => {
      setProbes(({ [connection.id]: _dropped, ...rest }) => rest);
      let probe: Probe;
      try {
        probe = await rpc.call("connections.test", {
          connection: connection.id,
        });
      } catch (testError) {
        probe = {
          ok: false,
          reason: "unreachable",
          error: errorMessage(testError),
        };
      }
      if (active.current) {
        setProbes((current) => ({ ...current, [connection.id]: probe }));
      }
      if (
        !probe.ok &&
        probe.reason === "needs_sign_in" &&
        connection.signIn !== null
      ) {
        const listing = await rpc
          .call("connections.list", null)
          .catch(() => null);
        if (listing !== null && active.current) {
          setConnections(listing.connections);
        }
      }
    },
    [rpc],
  );

  const load = useCallback((): void => {
    rpc
      .call("connections.list", null)
      .then((listing) => {
        if (!active.current) return;
        setConnections(listing.connections);
        for (const connection of listing.connections) {
          if (connection.enabled) void test(connection);
        }
      })
      .catch((listError: unknown) => {
        if (active.current) setError(errorMessage(listError));
      });
  }, [rpc, test]);

  useEffect(() => {
    active.current = true;
    load();
    return () => {
      active.current = false;
    };
  }, [load]);

  if (view.kind === "add") {
    return (
      <div className="flex max-w-xl flex-col gap-3">
        <h3 className="text-base font-semibold text-foreground">
          Add connection
        </h3>
        <Tabs defaultValue={view.tab}>
          <TabsList>
            <TabsTrigger disabled={importBusy} value="remote">
              Remote server
            </TabsTrigger>
            <TabsTrigger value="import">Import</TabsTrigger>
          </TabsList>
          <TabsContent value="remote">
            <AddConnection
              onCancel={() => setView({ kind: "list" })}
              onAdded={(connection, probe) => {
                setConnections((current) => [...(current ?? []), connection]);
                setProbes((current) => ({
                  ...current,
                  [connection.id]: probe,
                }));
                setView({ kind: "connection", id: connection.id });
              }}
            />
          </TabsContent>
          <TabsContent value="import">
            <ImportTab
              busy={importBusy}
              setBusy={setImportBusy}
              onCancel={() => setView({ kind: "list" })}
              onImported={(result) => {
                setConnections((current) => [
                  ...(current ?? []),
                  ...result.added.map((entry) => entry.connection),
                ]);
                setNotice(
                  [
                    `Imported ${result.added.length}.`,
                    ...result.added
                      .filter((e) => e.needsValues.length)
                      .map(
                        (e) =>
                          `${e.connection.name}: re-enter ${e.needsValues.join(", ")}.`,
                      ),
                    ...result.skipped.map((e) => `Skipped: ${e.reason}`),
                  ].join(" "),
                );
                setView({ kind: "list" });
              }}
            />
          </TabsContent>
        </Tabs>
      </div>
    );
  }

  const open =
    view.kind === "connection"
      ? connections?.find((connection) => connection.id === view.id)
      : undefined;
  if (open !== undefined) {
    return (
      <ConnectionPage
        connection={open}
        probe={probes[open.id]}
        onBack={() => setView({ kind: "list" })}
        onTest={() => test(open)}
        onSignInChanged={load}
        onChanged={(changed) => {
          setConnections(
            (current) =>
              current?.map((connection) =>
                connection.id === changed.id ? changed : connection,
              ) ?? null,
          );
          if (changed.enabled) void test(changed);
        }}
        onRemoved={() => {
          setConnections(
            (current) =>
              current?.filter((connection) => connection.id !== open.id) ??
              null,
          );
          setView({ kind: "list" });
        }}
      />
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {notice && (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setNotice("");
            setView({ kind: "add", tab: "import" });
          }}
        >
          Import
        </Button>
        <Button
          type="button"
          onClick={() => {
            setNotice("");
            setView({ kind: "add", tab: "remote" });
          }}
        >
          <Icon name="Plus" className="size-4" />
          Add connection
        </Button>
      </div>
      <SettingsList label="Connections">
        {connections === null ? (
          <SettingsListMessage>
            {error ?? "Loading the connections…"}
          </SettingsListMessage>
        ) : connections.length === 0 ? (
          <SettingsListMessage>
            No connections yet. Add an MCP server and every agent in bb can use
            its tools.
          </SettingsListMessage>
        ) : (
          connections.map((connection) => (
            <SettingsListItem
              key={connection.id}
              leading={<Avatar name={connection.name} />}
              title={connection.name}
              description={
                <span className="font-mono text-xs">
                  {addressLabel(connection.url)}
                </span>
              }
              control={
                <div className="flex items-center gap-3">
                  <Status
                    connection={connection}
                    probe={probes[connection.id]}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7 text-muted-foreground"
                    aria-label={`Open ${connection.name}`}
                    onClick={() =>
                      setView({ kind: "connection", id: connection.id })
                    }
                  >
                    <Icon name="ChevronRight" className="size-4" />
                  </Button>
                </div>
              }
            />
          ))
        )}
      </SettingsList>
    </div>
  );
}
