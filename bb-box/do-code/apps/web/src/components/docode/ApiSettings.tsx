/**
 * Do Code's own: how a program on someone's own server works with the workspace
 * (`plugins/remote/contract.ts`, `docs/plugin-api.md`). It calls in with an API token, which
 * acts as the person who made it, and is called back with signed webhooks, which are the
 * owner's to set up. A token's secret and a
 * webhook's signing secret are shown once, when they are made.
 */
import { CheckIcon, CopyIcon } from "~/lib/icons";
import { useState } from "react";

import { Button } from "@astryxdesign/core/Button";
import { CheckboxInput } from "@astryxdesign/core/CheckboxInput";
import { ListItem } from "@astryxdesign/core/List";
import { Selector } from "@astryxdesign/core/Selector";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { api, errorMessage, useApiQuery } from "./api";
import {
  DoCodeSettingsPage,
  SettingsEmptyRow,
  SettingsError,
  SettingsList,
  SettingsNote,
  SettingsSection,
} from "./DoCodeSettingsPage";
import { ConfirmDialog } from "./PluginsConfirmDialog";
import type { DoCodeMe } from "./me";
import { usePeople } from "./people/store";
import { servesDoor } from "~/served";

type TokenScope = "read" | "write";

interface ApiToken {
  readonly id: string;
  readonly name: string;
  readonly scope: TokenScope;
  readonly createdBy: string;
  readonly createdAt: number;
  readonly expiresAt: number | null;
  readonly lastUsedAt: number | null;
}

interface Webhook {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly events: ReadonlyArray<string>;
  readonly createdAt: number;
  /** Switched off after too many deliveries failed in a row. */
  readonly disabled: boolean;
  readonly last: { readonly at: number; readonly status: string } | null;
}

interface Delivery {
  readonly id: string;
  readonly status: "pending" | "delivered" | "failed";
  readonly attempts: number;
  readonly error?: string;
}

const SCOPE_LABEL: Record<TokenScope, string> = {
  read: "Read only",
  write: "Read and write",
};

/** The events a webhook can ask for (`WEBHOOK_EVENTS`); `ping` is what Test sends. */
const EVENTS: ReadonlyArray<{ id: string; label: string }> = [
  { id: "thread.created", label: "A thread was started" },
  { id: "thread.status", label: "A thread came to rest" },
];

const day = (at: number) =>
  new Date(at).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });

/** A secret shown once: one line to select or copy, and the sentence that says it is the only time. */
function ShownOnce({
  label,
  secret,
  children,
  onDone,
}: {
  readonly label: string;
  readonly secret: string;
  readonly children: string;
  readonly onDone: () => void;
}) {
  const [copyError, setCopyError] = useState<string | null>(null);
  const { copyToClipboard, isCopied: copied } = useCopyToClipboard<void>({
    onCopy: () => setCopyError(null),
    onError: () =>
      setCopyError("Could not copy. Select the line and copy it yourself."),
  });
  return (
    <div className="grid gap-2 bg-muted/40 px-3 py-3 sm:px-4" data-shown-once>
      <Text type="body">{children}</Text>
      <div className="flex items-center gap-2">
        <SecretLine label={label} value={secret} />
        <CopyButton
          copied={copied}
          onCopy={() => copyToClipboard(secret, undefined)}
        />
        <Button size="sm" variant="primary" label="Done" onClick={onDone} />
      </div>
      {copyError === null ? null : (
        <p role="alert" className="text-xs text-destructive-foreground">
          {copyError}
        </p>
      )}
    </div>
  );
}

/** A value to read or copy, in a read-only field that selects itself when focused. */
function SecretLine({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string;
}) {
  return (
    <TextInput
      isReadOnly
      size="sm"
      label={label}
      isLabelHidden
      containerClassName="min-w-0 flex-1"
      controlClassName="font-mono"
      value={value}
      onFocus={(event) => (event.currentTarget as HTMLInputElement).select()}
    />
  );
}

/** Copy, which says "Copied" for a moment once it has. */
function CopyButton({
  copied,
  onCopy,
}: {
  readonly copied: boolean;
  readonly onCopy: () => void;
}) {
  return (
    <Button
      size="sm"
      label={copied ? "Copied" : "Copy"}
      icon={
        copied ? (
          <CheckIcon className="size-4" />
        ) : (
          <CopyIcon className="size-4" />
        )
      }
      onClick={onCopy}
    />
  );
}

function Tokens({ state }: { readonly state: DoCodeMe }) {
  const { members } = usePeople();
  const tokens = useApiQuery("tokens", (signal) =>
    api.get<{ tokens: ApiToken[] }>("/tokens", { signal }),
  );
  const [name, setName] = useState("");
  const [scope, setScope] = useState<TokenScope>("read");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<{ token: ApiToken; secret: string } | null>(
    null,
  );
  const [revoking, setRevoking] = useState<ApiToken | null>(null);
  const list = tokens.data?.tokens ?? [];
  const who = (userId: string) =>
    userId === state.me?.id
      ? "you"
      : (members.find((member) => member.id === userId)?.name ??
        "someone no longer here");

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      setMade(
        await api.post<{ token: ApiToken; secret: string }>("/tokens", {
          name: name.trim(),
          scope,
        }),
      );
      setName("");
      await tokens.reload();
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setBusy(false);
  };

  return (
    <SettingsSection title="API tokens">
      {tokens.data === undefined ? (
        <SettingsEmptyRow>
          {tokens.error ? tokens.error.message : "Loading tokens"}
        </SettingsEmptyRow>
      ) : list.length === 0 ? (
        <SettingsEmptyRow>No tokens.</SettingsEmptyRow>
      ) : (
        <SettingsList density="compact">
          {list.map((token) => (
            <ListItem
              key={token.id}
              data-token={token.name}
              label={token.name}
              description={`${SCOPE_LABEL[token.scope]}. Made by ${who(token.createdBy)} on ${day(token.createdAt)}. ${
                token.lastUsedAt === null
                  ? "Never used"
                  : `Last used ${day(token.lastUsedAt)}`
              }${token.expiresAt === null ? "" : `. Expires ${day(token.expiresAt)}`}`}
              endContent={
                <Button
                  size="sm"
                  variant="ghost"
                  label={`Revoke ${token.name}`}
                  onClick={() => setRevoking(token)}
                >
                  Revoke
                </Button>
              }
            />
          ))}
        </SettingsList>
      )}
      {made === null ? null : (
        <ShownOnce
          label="New API token"
          secret={made.secret}
          onDone={() => setMade(null)}
        >
          {`This is the token "${made.token.name}". Copy it now: it is shown this once and cannot be read again.`}
        </ShownOnce>
      )}
      <form
        className="grid gap-3 px-3 py-3 sm:grid-cols-[1fr_11rem_auto] sm:items-end sm:px-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() && !busy) void create();
        }}
      >
        <TextInput
          size="sm"
          label="Token name"
          autoComplete="off"
          placeholder="What will use it, for example Build server"
          value={name}
          onChange={(value) => setName(value.slice(0, 80))}
        />
        <Selector
          presentation="adaptive"
          size="sm"
          label="It may"
          value={scope}
          options={[
            { value: "read", label: SCOPE_LABEL.read },
            { value: "write", label: SCOPE_LABEL.write },
          ]}
          onChange={(value) => {
            if (value === "read" || value === "write") setScope(value);
          }}
        />
        <Button
          type="submit"
          size="sm"
          variant="primary"
          label="Create token"
          isLoading={busy}
          isDisabled={!name.trim()}
        />
      </form>
      <SettingsError>{error}</SettingsError>
      <ConfirmDialog
        open={revoking !== null}
        title={`Revoke the token ${revoking?.name ?? ""}?`}
        description="Whatever uses it is refused from now on. This cannot be undone."
        action="Revoke"
        onConfirm={async () => {
          if (revoking === null) return;
          await api.delete(`/tokens/${revoking.id}`);
          if (made?.token.id === revoking.id) setMade(null);
          await tokens.reload();
        }}
        onClose={() => setRevoking(null)}
      />
    </SettingsSection>
  );
}

function Webhooks({ state }: { readonly state: DoCodeMe }) {
  // Only the owner may read the list: a member asks for nothing and is told why.
  const webhooks = useApiQuery(state.isOwner ? "webhooks" : null, (signal) =>
    api.get<{ webhooks: Webhook[] }>("/webhooks", { signal }),
  );
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<ReadonlyArray<string>>(
    EVENTS.map((event) => event.id),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<{ webhook: Webhook; secret: string } | null>(
    null,
  );
  const [tested, setTested] = useState<
    Readonly<Record<string, Delivery | "sending">>
  >({});
  const [removing, setRemoving] = useState<Webhook | null>(null);
  const list = webhooks.data?.webhooks ?? [];
  const reason = state.ownerOnlyReason;

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      setMade(
        await api.post<{ webhook: Webhook; secret: string }>("/webhooks", {
          name: name.trim(),
          url: url.trim(),
          // `ping` is what Test sends, so every webhook asks for it.
          events: [...events, "ping"],
        }),
      );
      setName("");
      setUrl("");
      await webhooks.reload();
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setBusy(false);
  };

  const test = async (webhook: Webhook) => {
    setError(null);
    setTested((previous) => ({ ...previous, [webhook.id]: "sending" }));
    try {
      const { delivery } = await api.post<{ delivery: Delivery }>(
        `/webhooks/${webhook.id}/test`,
        {},
      );
      setTested((previous) => ({ ...previous, [webhook.id]: delivery }));
      await webhooks.reload();
    } catch (cause) {
      setTested((previous) => withoutKey(previous, webhook.id));
      setError(errorMessage(cause));
    }
  };

  const testLine = (
    outcome: Delivery | "sending" | undefined,
  ): string | null => {
    if (outcome === undefined) return null;
    if (outcome === "sending") return "Sending a test";
    if (outcome.status === "delivered") return "The test was delivered.";
    if (outcome.status === "pending") {
      return `The test was not delivered${outcome.error ? ` (${outcome.error})` : ""}; it will be sent again.`;
    }
    return `The test failed${outcome.error ? `: ${outcome.error}` : "."}`;
  };

  return (
    <SettingsSection title="Webhooks">
      {!state.isOwner ? (
        <SettingsEmptyRow>
          Only the owner can see and change the webhooks.
        </SettingsEmptyRow>
      ) : webhooks.data === undefined ? (
        <SettingsEmptyRow>
          {webhooks.error ? webhooks.error.message : "Loading webhooks"}
        </SettingsEmptyRow>
      ) : list.length === 0 ? (
        <SettingsEmptyRow>No webhooks.</SettingsEmptyRow>
      ) : (
        <SettingsList density="compact">
          {list.map((webhook) => {
            const line = testLine(tested[webhook.id]);
            const failed =
              typeof tested[webhook.id] === "object" &&
              line !== "The test was delivered.";
            return (
              <ListItem
                key={webhook.id}
                data-webhook={webhook.name}
                align="start"
                label={webhook.name}
                description={
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate font-mono">{webhook.url}</span>
                    <span>
                      {webhook.events.includes("*")
                        ? "Every event"
                        : webhook.events
                            .filter((event) => event !== "ping")
                            .map(
                              (event) =>
                                EVENTS.find((one) => one.id === event)?.label ??
                                event,
                            )
                            .join(", ") || "Tests only"}
                      {". "}
                      {webhook.disabled
                        ? "Switched off after too many failed deliveries"
                        : webhook.last === null
                          ? "Nothing sent yet"
                          : `Last delivery ${webhook.last.status}, ${new Date(webhook.last.at).toLocaleString()}`}
                    </span>
                    {line === null ? null : (
                      <span
                        role="status"
                        data-webhook-test
                        className={
                          failed
                            ? "break-words text-destructive-foreground"
                            : "text-foreground"
                        }
                      >
                        {line}
                      </span>
                    )}
                  </span>
                }
                endContent={
                  <span className="flex items-center gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      label={`Test ${webhook.name}`}
                      isLoading={tested[webhook.id] === "sending"}
                      onClick={() => void test(webhook)}
                    >
                      Test
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      label={`Remove ${webhook.name}`}
                      onClick={() => setRemoving(webhook)}
                    >
                      Remove
                    </Button>
                  </span>
                }
              />
            );
          })}
        </SettingsList>
      )}
      {made === null ? null : (
        <ShownOnce
          label="Webhook signing secret"
          secret={made.secret}
          onDone={() => setMade(null)}
        >
          {`This is the signing secret of "${made.webhook.name}". Copy it now: it is shown this once. Each request carries an x-docode-signature header made with it.`}
        </ShownOnce>
      )}
      <form
        className="grid gap-3 px-3 py-3 sm:px-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() && url.trim() && !busy && reason === null)
            void create();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-[12rem_1fr]">
          <TextInput
            size="sm"
            label="Webhook name"
            autoComplete="off"
            placeholder="Build server"
            isDisabled={reason !== null}
            value={name}
            onChange={(value) => setName(value.slice(0, 80))}
          />
          <TextInput
            size="sm"
            label="URL to POST to"
            autoComplete="off"
            placeholder="https://example.com/do-code"
            isDisabled={reason !== null}
            value={url}
            onChange={setUrl}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <Text type="supporting" color="secondary">
              Send when
            </Text>
            {EVENTS.map((event) => (
              <CheckboxInput
                key={event.id}
                size="sm"
                label={event.label}
                value={events.includes(event.id)}
                isDisabled={reason !== null}
                onChange={(checked) =>
                  setEvents((previous) =>
                    checked
                      ? [
                          ...previous.filter((one) => one !== event.id),
                          event.id,
                        ]
                      : previous.filter((one) => one !== event.id),
                  )
                }
              />
            ))}
          </div>
          <Button
            type="submit"
            size="sm"
            variant="primary"
            label="Add webhook"
            {...(reason === null ? {} : { tooltip: reason })}
            isLoading={busy}
            isDisabled={!name.trim() || !url.trim() || reason !== null}
          />
        </div>
      </form>
      <SettingsError>{error}</SettingsError>
      <ConfirmDialog
        open={removing !== null}
        title={`Remove the webhook ${removing?.name ?? ""}?`}
        description="Nothing more is sent to it, not even what was waiting to be sent."
        action="Remove"
        onConfirm={async () => {
          if (removing === null) return;
          await api.delete(`/webhooks/${removing.id}`);
          await webhooks.reload();
        }}
        onClose={() => setRemoving(null)}
      />
    </SettingsSection>
  );
}

type McpAccess = "read-only" | "full-access";

/** An agent outside Do Code signed in to the workspace through its MCP server (`plugins/mcp`). */
interface McpClient {
  readonly id: string;
  readonly name: string;
  readonly redirectHost: string;
  readonly access: McpAccess;
  readonly createdBy: string;
  readonly createdAt: number;
  readonly lastUsedAt: number | null;
}

const ACCESS_LABEL: Record<McpAccess, string> = {
  "read-only": "Read only",
  "full-access": "Full access",
};

/** Where an agent outside Do Code connects: this app's own address, at `/mcp`. */
const mcpAddress = () => new URL("/mcp", window.location.href).href;

function McpServer({ state }: { readonly state: DoCodeMe }) {
  const { members } = usePeople();
  const clients = useApiQuery("mcp-clients", (signal) =>
    api.get<{ clients: McpClient[] }>("/mcp/clients", { signal }),
  );
  const [revoking, setRevoking] = useState<McpClient | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const { copyToClipboard, isCopied: copied } = useCopyToClipboard<void>({
    onCopy: () => setCopyError(null),
    onError: () =>
      setCopyError("Could not copy. Select the address and copy it yourself."),
  });
  const address = mcpAddress();
  const list = clients.data?.clients ?? [];
  const who = (userId: string) =>
    userId === state.me?.id
      ? "you"
      : (members.find((member) => member.id === userId)?.name ??
        "someone no longer here");

  return (
    <SettingsSection title="MCP server">
      <div className="grid gap-2 px-3 py-3 sm:px-4" data-mcp-address>
        <Text type="body">
          Claude Code, Codex, ChatGPT and other MCP clients can start, message
          and read the workspace&apos;s threads. Add this address to one; it
          opens Do Code to sign in, and you choose what it may do.
        </Text>
        <div className="flex items-center gap-2">
          <SecretLine label="MCP server address" value={address} />
          <CopyButton
            copied={copied}
            onCopy={() => copyToClipboard(address, undefined)}
          />
        </div>
        <p className="text-xs text-muted-foreground">
          In Claude Code:{" "}
          <code className="rounded-md bg-muted px-1 py-px font-mono">
            claude mcp add --transport http do-code {address}
          </code>
          , then{" "}
          <code className="rounded-md bg-muted px-1 py-px font-mono">/mcp</code>{" "}
          to sign in.
        </p>
        {copyError === null ? null : (
          <p role="alert" className="text-xs text-destructive-foreground">
            {copyError}
          </p>
        )}
      </div>
      {clients.data === undefined ? (
        <SettingsEmptyRow>
          {clients.error ? clients.error.message : "Loading signed-in agents"}
        </SettingsEmptyRow>
      ) : list.length === 0 ? (
        <SettingsEmptyRow>No agents are signed in.</SettingsEmptyRow>
      ) : (
        <SettingsList density="compact">
          {list.map((client) => (
            <ListItem
              key={client.id}
              data-mcp-client={client.name}
              label={client.name}
              description={`${ACCESS_LABEL[client.access]}, through ${client.redirectHost}. Signed in by ${who(
                client.createdBy,
              )} on ${day(client.createdAt)}. ${
                client.lastUsedAt === null
                  ? "Never used"
                  : `Last used ${day(client.lastUsedAt)}`
              }`}
              endContent={
                <Button
                  size="sm"
                  variant="ghost"
                  label={`Sign out ${client.name}`}
                  onClick={() => setRevoking(client)}
                >
                  Sign out
                </Button>
              }
            />
          ))}
        </SettingsList>
      )}
      <ConfirmDialog
        open={revoking !== null}
        title={`Sign out ${revoking?.name ?? ""}?`}
        description="It is refused from now on, until someone signs it in again."
        action="Sign out"
        onConfirm={async () => {
          if (revoking === null) return;
          await api.delete(`/mcp/clients/${revoking.id}`);
          await clients.reload();
        }}
        onClose={() => setRevoking(null)}
      />
    </SettingsSection>
  );
}

/**
 * The page's parts the backend serves here. One that is not served is not drawn: it would offer
 * an address to copy and forms to fill that nothing answers.
 */
function servedParts() {
  return {
    mcp: servesDoor("GET", "/mcp/clients"),
    tokens: servesDoor("GET", "/tokens"),
    webhooks: servesDoor("GET", "/webhooks"),
  };
}

export function ApiSettings() {
  const served = servedParts();
  const none = !served.mcp && !served.tokens && !served.webhooks;
  return (
    // With nothing served there is nothing for the owner alone to change.
    <DoCodeSettingsPage scope={none ? "you" : "workspace"}>
      {(state) =>
        none ? (
          <SettingsNote>
            Programs outside a browser cannot reach Do Code here yet: it has no
            MCP server, API tokens or webhooks here.
          </SettingsNote>
        ) : (
          <>
            {served.tokens ? (
              <SettingsNote>
                A token acts as the person who made it.{" "}
                {state.isOwner
                  ? "As the owner you see everyone's tokens here, and can revoke them."
                  : "The list shows your tokens here."}
              </SettingsNote>
            ) : null}
            {served.mcp ? <McpServer state={state} /> : null}
            {served.tokens ? <Tokens state={state} /> : null}
            {served.webhooks ? <Webhooks state={state} /> : null}
          </>
        )
      }
    </DoCodeSettingsPage>
  );
}

/** `record` without `key`, as a new object. */
function withoutKey<T>(
  record: Readonly<Record<string, T>>,
  key: string,
): Record<string, T> {
  const { [key]: _dropped, ...rest } = record;
  return rest;
}
