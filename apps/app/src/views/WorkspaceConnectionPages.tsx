import { Button } from "@bb/shared-ui/button";
import { Input } from "@bb/shared-ui/input";
import type { IncomingConnectionRequest } from "@bb/server-contract";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { BbLogo } from "@/components/ui/bb-logo";
import { CopyButton } from "@/components/ui/copy-button";
import { asHttpError, getHttpErrorMessage } from "@/lib/http-error";
import { BbHttpError, sdk } from "@/lib/sdk";

const SCOPE_TITLES: Record<string, string> = {
  "threads:read": "See your threads, their timelines and status",
  "threads:tell": "Send messages to your threads",
};

function Row({ title, description }: { title: string; description?: string }) {
  return (
    <li className="border-b border-border px-3 py-3 last:border-b-0">
      <p className="text-sm font-medium break-words">{title}</p>
      {description !== undefined && (
        <p className="mt-0.5 text-xs break-all text-muted-foreground">
          {description}
        </p>
      )}
    </li>
  );
}

function Page({
  title,
  description,
  children,
}: {
  title: string;
  description: ReactNode;
  children?: ReactNode;
}) {
  useEffect(() => {
    document.title = `${title} · bb`;
  }, [title]);
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4 py-10 text-foreground">
      <div className="w-full max-w-[420px]">
        <BbLogo className="mb-4 h-5 w-6" />
        <div className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5 sm:p-6">
          <div className="flex flex-col gap-1">
            <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
            <p className="text-sm text-muted-foreground">{description}</p>
          </div>
          {children}
        </div>
      </div>
    </main>
  );
}

function List({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label} className="flex flex-col gap-1.5">
      <h2 className="text-xs font-medium text-subtle-foreground">{label}</h2>
      <ul className="rounded-lg border border-border">{children}</ul>
    </section>
  );
}

function Actions({ children }: { children: ReactNode }) {
  return <div className="flex gap-2 *:flex-1">{children}</div>;
}

function Footnote({ children }: { children: ReactNode }) {
  return <p className="text-xs text-subtle-foreground">{children}</p>;
}

function Loading() {
  return <div className="min-h-dvh bg-background" />;
}

interface ErrorCopy {
  title: string;
  description: string;
}

const SIGN_IN_EXPIRED: ErrorCopy = {
  title: "This sign-in expired",
  description: "Nothing was connected. Run bb connection add again.",
};

const ERROR_COPY: Record<string, ErrorCopy> = {
  signed_in_session_required: {
    title: "Open this in a signed-in bb",
    description:
      "Connections are approved only from a browser or the bb desktop app signed in to this bb. The local token, the CLI and agents can't approve them.",
  },
  workspace_connections_disabled: {
    title: "Workspace connections are off",
    description:
      "Turn on Workspace connections in Settings → Experiments, then open the link again.",
  },
  invalid_connection_request: {
    title: "This request is no longer valid",
    description:
      "It expired or was already used. Run bb connection add on the other workspace again.",
  },
  connection_request_expired: {
    title: "This request expired",
    description:
      "Nothing was connected. Run bb connection add on the other workspace again.",
  },
  sign_in_not_found: SIGN_IN_EXPIRED,
};

function errorCode(error: unknown): string | null {
  return error instanceof BbHttpError ? error.code : null;
}

function errorCopy(error: unknown, fallbackTitle: string): ErrorCopy {
  const code = errorCode(error);
  const known = code === null ? undefined : ERROR_COPY[code];
  if (known !== undefined) return known;
  const http = asHttpError(error);
  return {
    title: fallbackTitle,
    description:
      (http === null ? null : getHttpErrorMessage(http)) ??
      "Something went wrong. Try again.",
  };
}

function ErrorPage({ error, title }: { error: unknown; title: string }) {
  const copy = errorCopy(error, title);
  return (
    <Page
      title={copy.title}
      description={<span role="alert">{copy.description}</span>}
    >
      {errorCode(error) === "workspace_connections_disabled" && (
        <Actions>
          <Button variant="outline" asChild>
            <Link to="/settings/experiments">Open Experiments</Link>
          </Button>
        </Actions>
      )}
    </Page>
  );
}

type Decision = "approve" | "deny";

function busyDecision(
  active: boolean,
  approve: boolean | undefined,
): Decision | null {
  if (!active || approve === undefined) return null;
  return approve ? "approve" : "deny";
}

function RequestPage({
  request,
  userCode,
  busy,
  onDecide,
}: {
  request: IncomingConnectionRequest;
  userCode: string | null;
  busy: Decision | null;
  onDecide: (approve: boolean) => void;
}) {
  return (
    <Page
      title="Connect a workspace?"
      description={
        <>
          <span className="font-medium text-foreground">
            {request.clientName}
          </span>{" "}
          wants to use this bb as you. Approve only if you just ran bb
          connection add there.
        </>
      }
    >
      {userCode !== null && (
        <section
          aria-label="Code"
          className="flex flex-col items-center gap-1 rounded-lg border border-border px-3 py-4"
        >
          <div className="flex items-center gap-1.5">
            <span className="font-mono text-2xl font-semibold tracking-[0.2em]">
              {userCode}
            </span>
            <CopyButton text={userCode} label="Copy code" />
          </div>
          <span className="text-xs text-muted-foreground">
            Check that the other workspace shows this code
          </span>
        </section>
      )}
      <section
        aria-label="It will be able to"
        className="flex flex-col gap-1.5"
      >
        <h2 className="text-xs font-medium text-subtle-foreground">
          It will be able to
        </h2>
        <ul className="list-disc space-y-1 pl-5 text-sm marker:text-subtle-foreground">
          {request.scopes.map((scope) => (
            <li key={scope}>{SCOPE_TITLES[scope] ?? scope}</li>
          ))}
        </ul>
      </section>
      <Actions>
        <Button
          variant="outline"
          disabled={busy !== null}
          onClick={() => onDecide(false)}
        >
          {busy === "deny" ? "Denying…" : "Deny"}
        </Button>
        <Button disabled={busy !== null} onClick={() => onDecide(true)}>
          {busy === "approve" ? "Approving…" : "Approve"}
        </Button>
      </Actions>
      <Footnote>
        Revoke it any time with bb connection revoke.
        {request.redirectHost !== null &&
          ` Afterwards this browser returns to ${request.redirectHost}.`}
      </Footnote>
    </Page>
  );
}

export function ConnectionConsentPage() {
  const oauthQuery = useLocation().search.slice(1);
  const request = useQuery({
    queryKey: ["workspace-connections", "consent", oauthQuery],
    queryFn: () => sdk.experimental_connections.consentRequest({ oauthQuery }),
    enabled: oauthQuery.length > 0,
    retry: false,
    staleTime: Infinity,
  });
  const decide = useMutation({
    mutationFn: (approve: boolean) =>
      sdk.experimental_connections.decideConsent({ oauthQuery, approve }),
    meta: { showErrorToast: false },
    onSuccess: ({ redirectUrl }) => window.location.assign(redirectUrl),
  });

  if (oauthQuery.length === 0) {
    return (
      <Page
        title="This link is incomplete"
        description="Open the full link the other workspace gave you, or run bb connection add there again."
      />
    );
  }
  if (request.isError) {
    return <ErrorPage error={request.error} title="Can't connect" />;
  }
  if (decide.isError) {
    return <ErrorPage error={decide.error} title="Can't connect" />;
  }
  if (request.data === undefined) return <Loading />;
  return (
    <RequestPage
      request={request.data}
      userCode={null}
      busy={busyDecision(
        decide.isPending || decide.isSuccess,
        decide.variables,
      )}
      onDecide={(approve) => decide.mutate(approve)}
    />
  );
}

function DeviceCodeForm({
  initial,
  invalid,
}: {
  initial: string;
  invalid: boolean;
}) {
  const [, setSearchParams] = useSearchParams();
  const [code, setCode] = useState(initial);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const userCode = code.trim();
    if (userCode.length > 0) setSearchParams({ user_code: userCode });
  };
  return (
    <Page
      title="Enter connection code"
      description="Run bb connection add --device on the other workspace, then enter the code it shows."
    >
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Input
          autoFocus
          aria-label="Connection code"
          aria-invalid={invalid}
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          placeholder="ABCD1234"
          className="font-mono tracking-[0.2em]"
          value={code}
          onChange={(event) => setCode(event.target.value.toUpperCase())}
        />
        {invalid && (
          <p role="alert" className="text-xs text-destructive-text">
            That code isn&rsquo;t valid. It may have expired or already been
            used.
          </p>
        )}
        <Actions>
          <Button type="submit" disabled={code.trim().length === 0}>
            Continue
          </Button>
        </Actions>
      </form>
    </Page>
  );
}

function DeviceCodeApproval({ userCode }: { userCode: string }) {
  const request = useQuery({
    queryKey: ["workspace-connections", "device", userCode],
    queryFn: () => sdk.experimental_connections.deviceSignIn({ userCode }),
    retry: false,
    staleTime: Infinity,
  });
  const decide = useMutation({
    mutationFn: (approve: boolean) =>
      sdk.experimental_connections.approveDeviceSignIn({ userCode, approve }),
    meta: { showErrorToast: false },
  });

  if (decide.isSuccess) {
    const { approved, clientName } = decide.data;
    return (
      <Page
        title={approved ? "Connection approved" : "Request denied"}
        description={
          approved
            ? `${clientName} is finishing its sign-in. You can close this page.`
            : `${clientName} was not connected. You can close this page.`
        }
      />
    );
  }
  const error = request.error ?? decide.error;
  if (error !== null) {
    return errorCode(error) === "device_code_not_found" ? (
      <DeviceCodeForm initial={userCode} invalid />
    ) : (
      <ErrorPage error={error} title="Can't connect" />
    );
  }
  if (request.data === undefined) return <Loading />;
  return (
    <RequestPage
      request={request.data}
      userCode={userCode}
      busy={busyDecision(decide.isPending, decide.variables)}
      onDecide={(approve) => decide.mutate(approve)}
    />
  );
}

export function ConnectionDevicePage() {
  const [searchParams] = useSearchParams();
  const userCode = searchParams.get("user_code")?.trim() ?? "";
  return userCode.length === 0 ? (
    <DeviceCodeForm initial="" invalid={false} />
  ) : (
    <DeviceCodeApproval key={userCode} userCode={userCode} />
  );
}

export function ConnectionResumePage() {
  const connections = useQuery({
    queryKey: ["workspace-connections", "list"],
    queryFn: () => sdk.experimental_connections.list(),
    retry: false,
  });
  const resume = useMutation({
    mutationFn: () => sdk.experimental_connections.resume(),
    meta: { showErrorToast: false },
  });

  if (resume.isSuccess) {
    const count = resume.data.connections.length;
    return (
      <Page
        title="Connections resumed"
        description={`${count} connection${count === 1 ? "" : "s"} will dial again. You can close this page.`}
      />
    );
  }
  if (connections.isError || resume.isError) {
    return (
      <ErrorPage
        error={connections.error ?? resume.error}
        title="Can't resume connections"
      />
    );
  }
  if (connections.data === undefined) return <Loading />;
  const all = connections.data.connections;
  const held = all.filter((connection) => connection.status === "held");
  if (held.length === 0) {
    return (
      <Page
        title="Nothing to resume"
        description={
          all.length === 0
            ? "This bb has no workspace connections."
            : "This bb's workspace connections are already dialing."
        }
      />
    );
  }
  return (
    <Page
      title="Resume connections?"
      description="This bb's data was copied or restored, so it paused these connections. Resume them only on the copy you keep using; the other copy must stay stopped."
    >
      <List label="Paused">
        {held.map((connection) => (
          <Row
            key={connection.id}
            title={connection.name}
            description={connection.url}
          />
        ))}
      </List>
      <Actions>
        <Button disabled={resume.isPending} onClick={() => resume.mutate()}>
          {resume.isPending ? "Resuming…" : "Resume"}
        </Button>
      </Actions>
    </Page>
  );
}

export function ConnectionSignInPage() {
  const { search } = useLocation();
  return (
    <Page
      title="Sign in to approve"
      description="Connections are approved only from a browser or the bb desktop app signed in to this bb."
    >
      <Actions>
        <Button asChild>
          <a href={`/oauth2/authorize${search}`}>Continue</a>
        </Button>
      </Actions>
      <Footnote>
        Open this link where you use this bb, or sign this browser in with bb
        access pair on this bb&rsquo;s machine, then continue.
      </Footnote>
    </Page>
  );
}

function shellWord(value: string): string {
  return /^[\w.@:-]+$/.test(value)
    ? value
    : `'${value.replaceAll("'", "'\\''")}'`;
}

export function ConnectionSignInResultPage() {
  const [searchParams] = useSearchParams();
  const flowId = searchParams.get("flow") ?? "";
  const state = useQuery({
    queryKey: ["workspace-connections", "sign-in", flowId],
    queryFn: () => sdk.experimental_connections.signInState({ flowId }),
    enabled: flowId.length > 0,
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.status === "pending" ? 1000 : false,
  });

  if (state.isError) {
    return <ErrorPage error={state.error} title="Not connected" />;
  }
  if (flowId.length === 0) return <Page {...SIGN_IN_EXPIRED} />;
  if (state.data === undefined) return <Loading />;
  switch (state.data.status) {
    case "connected": {
      const { connection } = state.data;
      return (
        <Page
          title="Workspace connected"
          description="This bb can now use the other workspace. You can close this page."
        >
          <List label="Connection">
            <Row title={connection.name} description={connection.url} />
          </List>
          <Footnote>
            List its threads with bb thread list --workspace{" "}
            {shellWord(connection.name)}.
          </Footnote>
        </Page>
      );
    }
    case "failed":
      return <Page title="Not connected" description={state.data.message} />;
    case "pending":
      return (
        <Page
          title="Connecting…"
          description="Finishing the sign-in with the other workspace."
        />
      );
  }
}
