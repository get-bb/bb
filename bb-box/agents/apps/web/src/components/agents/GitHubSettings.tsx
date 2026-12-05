/**
 * Agents' own: You > GitHub. The person's own GitHub connection (`github.connection`): who
 * is connected, connecting with a pasted token (`connect`) or with a code typed in at GitHub
 * where the server offers that (`startConnect`, `pollConnect`), and disconnecting. The token
 * is typed into a password field, sent once in a request's body, and held nowhere after.
 */
import { CheckIcon, CopyIcon, ExternalLinkIcon } from "~/lib/icons";
import { useEffect, useState } from "react";

import { Button } from "@astryxdesign/core/Button";
import { Link } from "@astryxdesign/core/Link";
import { Spinner } from "@astryxdesign/core/Spinner";
import { TextInput } from "@astryxdesign/core/TextInput";

import { api, ApiError, errorMessage, useApiQuery } from "./api";
import {
  AgentsSettingsPage,
  SettingsEmptyRow,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "./AgentsSettingsPage";
import { Mark } from "./MachinesConfirm";
import { ConfirmDialogFrame } from "./PluginsConfirmDialog";
import {
  avatarLetter,
  canWriteRepositories,
  cleanToken,
  connectionTitle,
  deviceOutcomeMessage,
  expiryNote,
  scopesNote,
  waitForDeviceCode,
  type GitHubConnection,
  type GitHubDeviceCode,
  type GitHubDevicePoll,
} from "./GitHubModel";

const day = (at: number) =>
  new Date(at).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });

/** Resolves after `ms`, or at once when the wait is called off. */
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

function Avatar({ connection }: { readonly connection: GitHubConnection }) {
  const [failed, setFailed] = useState(false);
  const url = connection.avatarUrl;
  useEffect(() => setFailed(false), [url]);
  return (
    <span
      className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-muted text-sm font-medium text-muted-foreground"
      data-agents-github-avatar={
        url !== undefined && !failed ? "picture" : "letter"
      }
    >
      {url !== undefined && !failed ? (
        <img
          src={url}
          alt=""
          className="size-full object-cover"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        <span aria-hidden>{avatarLetter(connection)}</span>
      )}
    </span>
  );
}

function ConnectedAccount({
  connection,
  onDisconnect,
}: {
  readonly connection: GitHubConnection;
  readonly onDisconnect: () => void;
}) {
  const expiry = expiryNote(connection.expiresAt, Date.now(), day);
  const note = scopesNote(connection.scopes);
  const lacksRepo = canWriteRepositories(connection.scopes) === false;
  return (
    <div className="px-3 py-3 sm:px-4" data-agents-github="connected">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-3">
          <Avatar connection={connection} />
          <div className="min-w-0 space-y-0.5">
            <div className="flex min-h-5 flex-wrap items-center gap-2">
              <h3 className="truncate text-(length:--text-body-size) font-medium text-foreground">
                {connectionTitle(connection)}
              </h3>
              <Mark variant="success">Connected</Mark>
            </div>
            <p className="text-xs leading-normal text-muted-foreground">
              {connection.login !== undefined ? (
                <span data-agents-github-login>{connection.login}</span>
              ) : null}
              {connection.login !== undefined &&
              connection.connectedAt !== undefined
                ? ", "
                : ""}
              {connection.connectedAt !== undefined
                ? `connected on ${day(connection.connectedAt)}`
                : ""}
            </p>
          </div>
        </div>
        <Button size="sm" label="Disconnect" onClick={onDisconnect} />
      </div>
      <div className="mt-3 space-y-1.5 text-xs leading-normal text-muted-foreground">
        {connection.scopes !== undefined && connection.scopes.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span>Scopes</span>
            <ul
              aria-label="Token scopes"
              className="flex flex-wrap items-center gap-1.5"
            >
              {connection.scopes.map((scope) => (
                <li key={scope}>
                  <code className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-foreground">
                    {scope}
                  </code>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {note !== null ? (
          <p
            className={lacksRepo ? "text-warning-foreground" : undefined}
            data-agents-github-scopes-note
          >
            {note}
          </p>
        ) : null}
        {expiry !== null ? (
          <p
            className={
              expiry.tone === "warning" ? "text-warning-foreground" : undefined
            }
          >
            {expiry.text}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function CopyCodeButton({ code }: { readonly code: string }) {
  const [copied, setCopied] = useState(false);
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
      onClick={() => {
        void navigator.clipboard?.writeText(code).then(
          () => setCopied(true),
          () => undefined,
        );
      }}
    />
  );
}

/** Connect with a code typed in at GitHub. Drawn only where the server offers it. */
function DeviceCodeRow({
  disabled,
  onConnected,
  onBusy,
  reload,
}: {
  readonly disabled: boolean;
  readonly onConnected: (connection: GitHubConnection | null) => void;
  readonly onBusy: (busy: boolean) => void;
  readonly reload: () => Promise<void>;
}) {
  const [code, setCode] = useState<GitHubDeviceCode | null>(null);
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const start = async () => {
    setStarting(true);
    setProblem(null);
    try {
      setCode(await api.post<GitHubDeviceCode>("/github/connection/device"));
    } catch (cause) {
      setProblem(
        `${errorMessage(cause).replace(/[.\s]+$/, "")}. You can connect with a token instead.`,
      );
    }
    setStarting(false);
  };

  useEffect(() => {
    onBusy(code !== null);
  }, [code, onBusy]);

  useEffect(() => {
    if (code === null) return;
    const controller = new AbortController();
    void waitForDeviceCode({
      code,
      signal: controller.signal,
      now: Date.now,
      sleep,
      poll: (signal) =>
        api.post<GitHubDevicePoll>(
          "/github/connection/device/poll",
          {},
          { signal },
        ),
    }).then((outcome) => {
      if (outcome.kind === "done") return onConnected(outcome.connection);
      if (outcome.kind === "cancelled" || controller.signal.aborted) return;
      setCode(null);
      setProblem(deviceOutcomeMessage(outcome));
    });
    return () => controller.abort();
    // `onConnected` is the page's own and does not change what is waited for.
  }, [code]);

  const cancel = () => {
    setCode(null);
    setProblem(null);
    // A question already on its way may have connected the account: ask, do not assume.
    void reload();
  };

  return (
    <SettingsRow
      title="Sign in at GitHub"
      description="Get a code, type it in at GitHub and approve it there. No token is pasted here."
      status={
        problem !== null ? (
          <span className="text-destructive-foreground" role="alert">
            {problem}
          </span>
        ) : null
      }
      control={
        code === null ? (
          <Button
            size="sm"
            label="Get a code"
            isLoading={starting}
            isDisabled={disabled}
            onClick={() => void start()}
          />
        ) : (
          <Button size="sm" label="Cancel" onClick={cancel} />
        )
      }
    >
      {code !== null ? (
        <div
          className="mt-3 grid gap-2 pb-2 text-(length:--text-body-size)"
          data-agents-github="connecting"
        >
          <p className="text-muted-foreground">
            Enter this code at{" "}
            <Link
              href={code.verificationUri}
              target="_blank"
              rel="noreferrer noopener"
            >
              {code.verificationUri}
              <ExternalLinkIcon aria-hidden className="ml-0.5 inline size-3" />
            </Link>
          </p>
          <div className="flex items-center gap-3">
            <code
              className="rounded-lg border border-border bg-muted px-3 py-1.5 font-mono text-lg tracking-widest text-foreground"
              data-agents-device-code
            >
              {code.userCode}
            </code>
            <CopyCodeButton code={code.userCode} />
          </div>
          <p
            className="flex items-center gap-2 text-muted-foreground"
            data-agents-github-waiting
          >
            <Spinner size="sm" /> Waiting for you to approve it at GitHub. The
            code works until{" "}
            {new Date(code.expiresAt).toLocaleTimeString(undefined, {
              hour: "numeric",
              minute: "2-digit",
            })}
            .
          </p>
        </div>
      ) : null}
    </SettingsRow>
  );
}

/** Connect by pasting a personal access token. */
function TokenRow({
  disabled,
  onConnected,
}: {
  readonly disabled: boolean;
  readonly onConnected: (connection: GitHubConnection) => void;
}) {
  const [typed, setTyped] = useState("");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const token = cleanToken(typed);

  const submit = async () => {
    if (token.length === 0 || saving || disabled) return;
    setSaving(true);
    setProblem(null);
    try {
      const connection = await api.post<GitHubConnection>(
        "/github/connection",
        { token },
      );
      setTyped("");
      onConnected(connection);
    } catch (cause) {
      // The server says what GitHub said. A token GitHub refused is one to make again.
      const refused = cause instanceof ApiError && cause.status === 400;
      setProblem(
        refused
          ? `${errorMessage(cause).replace(/[.\s]+$/, "")}. Check that the whole token was copied and that it has not run out or been revoked.`
          : errorMessage(cause),
      );
    }
    setSaving(false);
  };

  return (
    <SettingsRow
      title="Personal access token"
      description="Paste a token that can write to your repositories: on a classic token, the repo scope. It is stored encrypted on this server and never shown again."
      status={
        problem !== null ? (
          <span className="text-destructive-foreground" role="alert">
            {problem}
          </span>
        ) : null
      }
      control={
        <form
          className="flex w-full items-center gap-2 sm:w-auto"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <TextInput
            type="password"
            size="sm"
            label="Personal access token"
            isLabelHidden
            containerClassName="w-full sm:w-64"
            htmlName="github-token"
            autoComplete="off"
            hasSpellCheck={false}
            placeholder="Paste a token"
            value={typed}
            isDisabled={saving || disabled}
            onChange={(value) => {
              setTyped(value.slice(0, 1000));
              setProblem(null);
            }}
          />
          <Button
            type="submit"
            size="sm"
            variant="primary"
            label="Connect"
            isLoading={saving}
            isDisabled={token.length === 0 || disabled}
          />
        </form>
      }
    />
  );
}

function GitHubSections() {
  const query = useApiQuery<GitHubConnection>("github-connection", (signal) =>
    api.get("/github/connection", { signal }),
  );
  const [confirming, setConfirming] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [disconnectError, setDisconnectError] = useState<string | null>(null);
  const [codeShown, setCodeShown] = useState(false);
  const connection = query.data;

  const connected = (next: GitHubConnection | null) => {
    setCodeShown(false);
    if (next !== null) query.setData(next);
    else void query.reload();
  };

  const disconnect = async () => {
    setDisconnecting(true);
    setDisconnectError(null);
    try {
      await api.delete("/github/connection");
      // The server has forgotten it; whether a code can be had here has not changed.
      query.setData({
        connected: false,
        deviceFlow: connection?.deviceFlow === true,
      });
      setConfirming(false);
    } catch (cause) {
      setDisconnectError(errorMessage(cause));
    }
    setDisconnecting(false);
  };

  return (
    <>
      <SettingsNote>
        Your GitHub account is used when the agent pushes or opens a pull
        request in a thread you own, and to read the pull requests your threads
        track. Your token stays on the server: it is never put on a computer,
        which has its owner's own git and GitHub sign-in.
      </SettingsNote>

      <SettingsSection title="Account">
        {connection === undefined ? (
          query.error !== null ? (
            <div
              className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-4"
              data-agents-github="unread"
            >
              <p
                role="alert"
                className="text-(length:--text-body-size) text-destructive-foreground"
              >
                {query.error.message}
              </p>
              <Button
                size="sm"
                label="Try again"
                onClick={() => void query.reload()}
              />
            </div>
          ) : (
            <SettingsEmptyRow>
              <span
                className="flex items-center gap-2"
                data-agents-github="loading"
              >
                <Spinner size="sm" /> Loading
              </span>
            </SettingsEmptyRow>
          )
        ) : connection.connected ? (
          <ConnectedAccount
            connection={connection}
            onDisconnect={() => {
              setDisconnectError(null);
              setConfirming(true);
            }}
          />
        ) : (
          <div className="px-3 py-3 sm:px-4" data-agents-github="not-connected">
            <h3 className="text-(length:--text-body-size) font-medium text-foreground">
              Not connected
            </h3>
            <p className="mt-1 text-xs leading-normal text-muted-foreground">
              Until you connect an account, the agent cannot push or open pull
              requests as you.
            </p>
          </div>
        )}
      </SettingsSection>

      {connection !== undefined && !connection.connected ? (
        <SettingsSection title="Connect">
          {connection.deviceFlow === true ? (
            <DeviceCodeRow
              disabled={false}
              onConnected={connected}
              onBusy={setCodeShown}
              reload={query.reload}
            />
          ) : null}
          <TokenRow disabled={codeShown} onConnected={connected} />
        </SettingsSection>
      ) : null}

      <ConfirmDialogFrame
        open={confirming}
        title={`Disconnect ${connection?.login ?? "your GitHub account"}?`}
        description="Agents forgets your token. Until you connect again, the agent cannot push or open pull requests as you, and the pull requests your threads track are no longer read. Nothing changes at GitHub: the token stays valid there until you revoke it."
        action="Disconnect"
        busy={disconnecting}
        error={disconnectError}
        onAction={() => void disconnect()}
        onClose={() => setConfirming(false)}
      />
    </>
  );
}

/** You > GitHub. */
export function GitHubSettings() {
  return (
    <AgentsSettingsPage scope="you">
      <GitHubSections />
    </AgentsSettingsPage>
  );
}
