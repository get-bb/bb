import { Button } from "@bb/shared-ui/button";
import { Input } from "@bb/shared-ui/input";
import type { IncomingConnectionRequest } from "@bb/server-contract";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { asHttpError, getHttpErrorMessage } from "@/lib/http-error";
import { BbHttpError, sdk } from "@/lib/sdk";

const SCOPE_DESCRIPTIONS: Record<string, string> = {
  "threads:read": "See your threads, their timelines and status",
  "threads:tell": "Send messages to your threads",
};

function errorMessage(error: unknown): string {
  const http = asHttpError(error);
  return (
    (http === null ? null : getHttpErrorMessage(http)) ??
    "Something went wrong. Try again."
  );
}

function ConnectionCard({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm space-y-4 rounded-lg border border-border bg-card p-5">
        <h1 className="text-base font-semibold">{title}</h1>
        {children}
      </div>
    </main>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="text-sm text-subtle-foreground">{children}</p>;
}

const ERROR_TITLES: Record<string, string> = {
  signed_in_session_required: "Open this page in a signed-in bb",
  workspace_connections_disabled: "Workspace connections are off",
};

function ErrorCard({
  error,
  title,
  children,
}: {
  error: unknown;
  title: string;
  children?: ReactNode;
}) {
  const code = error instanceof BbHttpError ? error.code : null;
  return (
    <ConnectionCard
      title={(code === null ? null : ERROR_TITLES[code]) ?? title}
    >
      <p role="alert" className="text-sm text-subtle-foreground">
        {errorMessage(error)}
      </p>
      {children}
    </ConnectionCard>
  );
}

function ConnectionRequest({
  request,
  pending,
  onDecide,
}: {
  request: IncomingConnectionRequest;
  pending: boolean;
  onDecide: (approve: boolean) => void;
}) {
  return (
    <>
      <Note>
        <strong className="font-medium text-foreground">
          {request.clientName}
        </strong>{" "}
        wants to connect to this bb as you. It will be able to:
      </Note>
      <ul className="space-y-1.5 text-sm">
        {request.scopes.map((scope) => (
          <li key={scope} className="flex flex-col">
            <span>{SCOPE_DESCRIPTIONS[scope] ?? scope}</span>
            <code className="text-xs text-subtle-foreground">{scope}</code>
          </li>
        ))}
      </ul>
      {request.redirectHost !== null && (
        <Note>
          After you decide, this browser returns to{" "}
          <code>{request.redirectHost}</code>.
        </Note>
      )}
      <div className="flex gap-2">
        <Button
          className="flex-1"
          disabled={pending}
          onClick={() => onDecide(true)}
        >
          Allow
        </Button>
        <Button
          className="flex-1"
          variant="outline"
          disabled={pending}
          onClick={() => onDecide(false)}
        >
          Deny
        </Button>
      </div>
    </>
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
      <ConnectionCard title="This connection request is invalid">
        <Note>
          Open the link the other workspace gave you, or run{" "}
          <code>bb connection add</code> there again.
        </Note>
      </ConnectionCard>
    );
  }
  if (request.isError) {
    return <ErrorCard error={request.error} title="Can't connect" />;
  }
  if (decide.isError) {
    return <ErrorCard error={decide.error} title="Start again" />;
  }
  return (
    <ConnectionCard title="Connect a workspace">
      {request.data !== undefined && (
        <ConnectionRequest
          request={request.data}
          pending={decide.isPending || decide.isSuccess}
          onDecide={(approve) => decide.mutate(approve)}
        />
      )}
    </ConnectionCard>
  );
}

function DeviceCodeForm() {
  const [, setSearchParams] = useSearchParams();
  const [code, setCode] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const userCode = code.trim();
    if (userCode.length > 0) setSearchParams({ user_code: userCode });
  };
  return (
    <ConnectionCard title="Connect a workspace">
      <form onSubmit={submit} className="space-y-4">
        <label className="block space-y-1.5">
          <span className="text-sm text-subtle-foreground">
            Enter the code the other workspace shows.
          </span>
          <Input
            autoFocus
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            placeholder="XXXXXXXX"
            className="font-mono tracking-widest"
            value={code}
            onChange={(event) => setCode(event.target.value.toUpperCase())}
          />
        </label>
        <Button
          type="submit"
          className="w-full"
          disabled={code.trim().length === 0}
        >
          Continue
        </Button>
      </form>
    </ConnectionCard>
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
    return decide.data.approved ? (
      <ConnectionCard title="Allowed">
        <Note>
          {decide.data.clientName} is connecting. You can close this tab.
        </Note>
      </ConnectionCard>
    ) : (
      <ConnectionCard title="Denied">
        <Note>{decide.data.clientName} was not connected.</Note>
      </ConnectionCard>
    );
  }
  const error = request.error ?? decide.error;
  if (error !== null) {
    const accessProblem =
      error instanceof BbHttpError &&
      error.code !== null &&
      error.code in ERROR_TITLES;
    return (
      <ErrorCard
        error={error}
        title={request.isError ? "Unknown code" : "Start again"}
      >
        {!accessProblem && (
          <Button variant="outline" className="w-full" asChild>
            <a href={window.location.pathname}>Try another code</a>
          </Button>
        )}
      </ErrorCard>
    );
  }
  return (
    <ConnectionCard title="Connect a workspace">
      {request.data !== undefined && (
        <ConnectionRequest
          request={request.data}
          pending={decide.isPending}
          onDecide={(approve) => decide.mutate(approve)}
        />
      )}
    </ConnectionCard>
  );
}

export function ConnectionDevicePage() {
  const [searchParams] = useSearchParams();
  const userCode = searchParams.get("user_code")?.trim() ?? "";
  return userCode.length === 0 ? (
    <DeviceCodeForm />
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
      <ConnectionCard title="Resumed">
        <Note>
          {count} connection{count === 1 ? "" : "s"} will dial again. You can
          close this tab.
        </Note>
      </ConnectionCard>
    );
  }
  if (connections.isError || resume.isError) {
    return (
      <ErrorCard
        error={connections.error ?? resume.error}
        title="Can't resume connections"
      />
    );
  }
  if (connections.data === undefined) return <ConnectionCard title="" />;
  const held = connections.data.connections.filter(
    (connection) => connection.status === "held",
  );
  if (held.length === 0) {
    return (
      <ConnectionCard title="Nothing is held">
        <Note>This bb's workspace connections are already dialing.</Note>
      </ConnectionCard>
    );
  }
  return (
    <ConnectionCard title="Resume workspace connections">
      <Note>
        This bb's data directory was copied or restored, so these connections
        are held:
      </Note>
      <ul className="space-y-1.5 text-sm">
        {held.map((connection) => (
          <li key={connection.id} className="flex flex-col">
            <span className="font-medium">{connection.name}</span>
            <code className="text-xs text-subtle-foreground">
              {connection.url}
            </code>
          </li>
        ))}
      </ul>
      <Note>
        Resume them only on the copy you keep using. The other copy must stay
        stopped or be removed.
      </Note>
      <Button
        className="w-full"
        disabled={resume.isPending}
        onClick={() => resume.mutate()}
      >
        Resume
      </Button>
    </ConnectionCard>
  );
}

export function ConnectionSignInPage() {
  const { search } = useLocation();
  return (
    <ConnectionCard title="Open this page in a signed-in bb">
      <Note>
        Connections are approved only from a browser or the bb desktop app
        signed in to this bb. Open this link there, or sign this browser in with{" "}
        <code>bb access pair</code> on this bb's machine and continue.
      </Note>
      <Button className="w-full" asChild>
        <a href={`/oauth2/authorize${search}`}>Continue</a>
      </Button>
    </ConnectionCard>
  );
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
    return <ErrorCard error={state.error} title="Not connected" />;
  }
  if (flowId.length === 0) {
    return (
      <ConnectionCard title="Not connected">
        <Note>
          This sign-in expired or was already used. Run{" "}
          <code>bb connection add</code> again.
        </Note>
      </ConnectionCard>
    );
  }
  if (state.data === undefined) return <ConnectionCard title="" />;
  switch (state.data.status) {
    case "connected":
      return (
        <ConnectionCard title="Connected">
          <Note>
            This bb is now connected to <code>{state.data.connection.url}</code>{" "}
            as{" "}
            <strong className="font-medium text-foreground">
              {state.data.connection.name}
            </strong>
            . You can close this tab.
          </Note>
        </ConnectionCard>
      );
    case "failed":
      return (
        <ConnectionCard title="Not connected">
          <Note>{state.data.message}</Note>
        </ConnectionCard>
      );
    case "pending":
      return (
        <ConnectionCard title="Connecting…">
          <Note>Finishing the sign-in with the other workspace.</Note>
        </ConnectionCard>
      );
  }
}
