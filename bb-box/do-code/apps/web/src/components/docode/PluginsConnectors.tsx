/**
 * Do Code's own: the workspace's connectors (`plugins/connectors/contract.ts`): remote MCP
 * servers whose tools become the agent's. One is added by its address, with a token for a
 * service that issues one; the token is written and never read back.
 */
import { Button } from "@astryxdesign/core/Button";
import { Link } from "@astryxdesign/core/Link";
import { ListItem } from "@astryxdesign/core/List";
import { Switch } from "@astryxdesign/core/Switch";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useState } from "react";

import { api, errorMessage, useApiQuery } from "./api";
import {
  SettingsEmptyRow,
  SettingsError,
  SettingsList,
  SettingsSection,
} from "./DoCodeSettingsPage";
import { ConfirmDialog } from "./PluginsConfirmDialog";
import type { WorkspaceSummary } from "./workspaces";

interface Connector {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly enabled: boolean;
  readonly status: "connected" | "needs_auth" | "error";
  readonly error: string | null;
  readonly tools: ReadonlyArray<{ readonly name: string }>;
}

interface ConnectorOutcome {
  readonly connector: Connector;
  /** Where to send the person when the service wants a sign-in. */
  readonly authorizationUrl?: string;
}

function statusLine(connector: Connector): string {
  if (connector.status === "connected") {
    const tools = connector.tools.length;
    return `Connected, ${tools === 1 ? "1 tool" : `${tools} tools`}`;
  }
  if (connector.status === "needs_auth") return "Needs a sign-in to the service";
  return `Not connected: ${connector.error ?? "the service did not answer"}`;
}

export function PluginsConnectors({ workspace }: { readonly workspace: WorkspaceSummary }) {
  const workspaceId = workspace.id;
  const connectors = useApiQuery(`connectors:${workspaceId}`, (signal) =>
    api.get<{ connectors: Connector[] }>("/connectors", { query: { workspaceId }, signal }),
  );
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signIn, setSignIn] = useState<{ name: string; url: string } | null>(null);
  const [removing, setRemoving] = useState<Connector | null>(null);
  const list = connectors.data?.connectors ?? [];

  const took = async (work: Promise<ConnectorOutcome>) => {
    setBusy(true);
    setError(null);
    setSignIn(null);
    let took = false;
    try {
      const outcome = await work;
      if (outcome.authorizationUrl !== undefined) {
        setSignIn({ name: outcome.connector.name, url: outcome.authorizationUrl });
      }
      await connectors.reload();
      took = true;
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setBusy(false);
    return took;
  };

  const add = async () => {
    const added = await took(
      api.post<ConnectorOutcome>("/connectors", {
        workspaceId,
        name: name.trim(),
        url: url.trim(),
        ...(token.trim() === "" ? {} : { token: token.trim() }),
      }),
    );
    if (added) {
      setName("");
      setUrl("");
      setToken("");
    }
  };

  return (
    <SettingsSection title="Connectors (MCP servers)">
      {connectors.data === undefined ? (
        <SettingsEmptyRow>
          {connectors.error ? connectors.error.message : "Loading connectors"}
        </SettingsEmptyRow>
      ) : list.length === 0 ? (
        <SettingsEmptyRow>
          No connectors. Add a service's MCP server and its tools become the agent's.
        </SettingsEmptyRow>
      ) : (
        <SettingsList>
          {list.map((connector) => (
            <ListItem
              key={connector.id}
              data-connector={connector.name}
              label={connector.name}
              description={
                <span className="flex min-w-0 flex-col">
                  <span className="truncate font-mono">{connector.url}</span>
                  <span
                    data-connector-status={connector.status}
                    className={
                      connector.status === "error"
                        ? "break-words text-destructive-foreground"
                        : undefined
                    }
                  >
                    {statusLine(connector)}
                  </span>
                </span>
              }
              endContent={
                <span className="flex items-center gap-1">
                  {connector.status === "connected" ? null : (
                    <Button
                      size="sm"
                      variant="ghost"
                      label={`Connect again ${connector.name}`}
                      isDisabled={busy}
                      onClick={() =>
                        void took(
                          api.post<ConnectorOutcome>(`/connectors/${connector.id}/connect`, {
                            workspaceId,
                          }),
                        )
                      }
                    >
                      Connect again
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    label={`Remove ${connector.name}`}
                    onClick={() => setRemoving(connector)}
                  >
                    Remove
                  </Button>
                  <Switch
                    size="sm"
                    label={`${connector.name} on for this workspace's threads`}
                    isLabelHidden
                    value={connector.enabled}
                    onChange={(enabled) => {
                      setError(null);
                      api.patch(`/connectors/${connector.id}`, { workspaceId, enabled }).then(
                        () => connectors.reload(),
                        (cause: unknown) => setError(errorMessage(cause)),
                      );
                    }}
                  />
                </span>
              }
            />
          ))}
        </SettingsList>
      )}
      <form
        className="grid gap-3 px-3 py-3 sm:px-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() && url.trim() && !busy) void add();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-[10rem_1fr_12rem]">
          <TextInput
            size="sm"
            label="Name"
            autoComplete="off"
            placeholder="Linear"
            value={name}
            onChange={setName}
          />
          <TextInput
            size="sm"
            label="MCP server address"
            autoComplete="off"
            placeholder="https://mcp.example.com/mcp"
            value={url}
            onChange={setUrl}
          />
          <TextInput
            type="password"
            size="sm"
            label="Access token"
            autoComplete="off"
            hasSpellCheck={false}
            placeholder="Optional"
            value={token}
            onChange={setToken}
          />
        </div>
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">
            The token is kept by the server and never shown again. Leave it empty for a service that
            signs you in itself.
          </p>
          <Button
            type="submit"
            size="sm"
            variant="primary"
            label="Add connector"
            isLoading={busy}
            isDisabled={!name.trim() || !url.trim()}
          />
        </div>
      </form>
      {signIn === null ? null : (
        <p className="px-3 pb-3 text-sm text-muted-foreground sm:px-4">
          {signIn.name} wants you to sign in.{" "}
          <Link href={signIn.url} target="_blank" rel="noreferrer noopener">
            Sign in to {signIn.name}
          </Link>
        </p>
      )}
      <SettingsError>{error}</SettingsError>
      <ConfirmDialog
        open={removing !== null}
        title={`Remove the connector ${removing?.name ?? ""}?`}
        description="Its tools are taken from this workspace's threads, and its token or sign-in is deleted with it."
        action="Remove"
        onConfirm={async () => {
          if (removing === null) return;
          await api.delete(`/connectors/${removing.id}`, { query: { workspaceId } });
          await connectors.reload();
        }}
        onClose={() => setRemoving(null)}
      />
    </SettingsSection>
  );
}
