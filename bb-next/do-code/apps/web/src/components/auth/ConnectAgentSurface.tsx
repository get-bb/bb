import {
  type AuthMcpApprovalDecision,
  type AuthMcpApprovalDetails,
  AuthMcpClientAccess,
  type AuthMcpAuthorizationRequest,
} from "@do-code/shared/types";
import { isLoopbackHost } from "@do-code/shared/preview";
import { EyeIcon, LockOpenIcon, type AppIcon } from "~/lib/icons";
import { type ReactNode, useEffect, useState } from "react";

import { resolvePrimaryEnvironmentHttpUrl } from "~/environments/primary";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { RadioList, RadioListItem } from "@astryxdesign/core/RadioList";
import { Selector } from "@astryxdesign/core/Selector";
import { Spinner } from "@astryxdesign/core/Spinner";
import { TextInput } from "@astryxdesign/core/TextInput";
import { StandalonePageHeader } from "~/components/common/StandalonePage";
import { AuthSurfaceShell } from "./AuthSurfaceShell";

const accessConfig: Record<
  AuthMcpClientAccess,
  { readonly label: string; readonly description: string; readonly icon: AppIcon }
> = {
  "read-only": {
    label: "Read only",
    // do-code: what a read-only agent reads here.
    description:
      "Read threads, memory, skills and schedules. Cannot start, message or change anything.",
    icon: EyeIcon,
  },
  "full-access": {
    label: "Full access",
    description:
      "Start, message and stop threads, answer what they ask, and change memory, skills and schedules.",
    icon: LockOpenIcon,
  },
};

function redirectsToThisComputer(redirectHost: string): boolean {
  return isLoopbackHost(new URL(`http://${redirectHost}`).hostname);
}

type Loaded =
  | { readonly status: "loading" }
  | { readonly status: "invalid"; readonly message: string }
  | { readonly status: "ready"; readonly details: AuthMcpApprovalDetails };

const UNREACHABLE = "Could not reach this environment. Try again.";

type Answer<A> =
  | { readonly kind: "ok"; readonly value: A }
  | { readonly kind: "redirect"; readonly url: string }
  | { readonly kind: "error"; readonly message: string };

/**
 * Post to one of the server's approval routes (`/oauth/mcp/approval`, `/oauth/mcp/decision`):
 * its answer, a redirect to follow, or the words of its refusal (`AuthMcpApprovalError`).
 */
async function runApproval<A>(route: "approval" | "decision", payload: unknown): Promise<Answer<A>> {
  try {
    const response = await fetch(resolvePrimaryEnvironmentHttpUrl(`/oauth/mcp/${route}`), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(payload),
    });
    const value: unknown = await response.json();
    if (!response.ok) {
      const refusal = value as { _tag?: unknown; message?: unknown } | null;
      return refusal?._tag === "AuthMcpApprovalError" && typeof refusal.message === "string"
        ? { kind: "error", message: refusal.message }
        : { kind: "error", message: UNREACHABLE };
    }
    return typeof value === "object" && value !== null && "redirectTo" in value
      ? { kind: "redirect", url: String((value as { redirectTo: unknown }).redirectTo) }
      : { kind: "ok", value: value as A };
  } catch {
    return { kind: "error", message: UNREACHABLE };
  }
}

function readAuthorizationRequest(): AuthMcpAuthorizationRequest {
  return Object.fromEntries(new URL(window.location.href).searchParams);
}

/**
 * A session may only grant access whose scopes it holds itself.
 */
function oneClickApproves(details: AuthMcpApprovalDetails, access: AuthMcpClientAccess) {
  return details.csrfToken !== undefined && (details.oneClickAccess ?? []).includes(access);
}

export function ConnectAgentSurface() {
  const [authorization] = useState(readAuthorizationRequest);
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  const [access, setAccess] = useState<AuthMcpClientAccess>("read-only");
  // do-code: the workspace the agent is let into. Empty: the first one offered.
  const [workspaceId, setWorkspaceId] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [pending, setPending] = useState<"approve" | "deny" | null>(null);

  useEffect(() => {
    let cancelled = false;
    void runApproval<AuthMcpApprovalDetails>("approval", authorization).then(
      (answer) => {
        if (cancelled) return;
        if (answer.kind === "redirect") {
          window.location.replace(answer.url);
          return;
        }
        setLoaded(
          answer.kind === "error"
            ? { status: "invalid", message: answer.message }
            : { status: "ready", details: answer.value },
        );
      },
    );
    return () => {
      cancelled = true;
    };
  }, [authorization]);

  const decide = async (choice: "approve" | "deny") => {
    if (loaded.status !== "ready") return;
    setPending(choice);
    setErrorMessage("");
    const { csrfToken } = loaded.details;
    const decision: AuthMcpApprovalDecision =
      choice === "deny"
        ? { _tag: "deny" }
        : csrfToken !== undefined && oneClickApproves(loaded.details, access)
          ? {
              _tag: "browser-session",
              access,
              csrfToken,
              ...(workspaceId === "" ? {} : { workspaceId }),
            }
          : { _tag: "pairing-code", access, code: pairingCode.trim() };
    const answer = await runApproval<never>("decision", { authorization, decision });
    if (answer.kind === "redirect") {
      window.location.replace(answer.url);
      return;
    }
    setPending(null);
    setErrorMessage(answer.kind === "error" ? answer.message : "The sign-in could not continue.");
  };

  if (loaded.status === "loading") {
    return (
      <AuthSurfaceShell>
        <ConnectAgentHeading
          title="Checking the sign-in request"
          description="One moment while this environment verifies the agent's request."
        />
        <div className="mt-6">
          <Spinner size="lg" />
        </div>
      </AuthSurfaceShell>
    );
  }

  if (loaded.status === "invalid") {
    return (
      <AuthSurfaceShell>
        <ConnectAgentHeading title="This sign-in cannot continue" description={loaded.message} />
        <p className="mt-4 text-sm text-muted-foreground">
          Close this page and start the sign-in again from your agent.
        </p>
      </AuthSurfaceShell>
    );
  }

  const { details } = loaded;
  const workspaces = details.workspaces ?? [];
  const chosenWorkspace = workspaces.find((one) => one.id === workspaceId) ?? workspaces[0];
  const oneClick = oneClickApproves(details, access);
  const canApprove = pending === null && (oneClick || pairingCode.trim().length > 0);

  return (
    <AuthSurfaceShell>
      <ConnectAgentHeading
        title={`Connect ${details.clientName}`}
        description={
          <>
            {/* do-code: what an agent does here, as the person who approves it. */}
            This agent wants to start, message and read threads on{" "}
            <span className="font-medium text-foreground">{details.environmentHost}</span> as you.
          </>
        }
      />
      <p className="mt-2 text-xs text-muted-foreground">
        {redirectsToThisComputer(details.redirectHost) ? (
          <>
            The name is chosen by the agent. Approval returns to {details.redirectHost} on the
            computer that opened this page. Only approve a sign-in you just started.
          </>
        ) : (
          <>
            The name is chosen by the agent. Approval gives access to whoever runs{" "}
            <span className="font-medium text-foreground">{details.redirectHost}</span>. Only
            approve a sign-in you just started there.
          </>
        )}
      </p>

      <form
        className="mt-6 space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (canApprove) void decide("approve");
        }}
      >
        {workspaces.length > 1 ? (
          <Selector
            presentation="adaptive"
            label="Workspace"
            width="100%"
            options={workspaces.map((workspace) => ({
              value: workspace.id,
              label: workspace.name,
            }))}
            value={chosenWorkspace?.id ?? ""}
            onChange={setWorkspaceId}
          />
        ) : null}

        <RadioList
          label="What it may do"
          description="What the workspace's rules ask first for still asks, in the threads it starts as in yours."
          value={access}
          onChange={(value) => setAccess(value as AuthMcpClientAccess)}
        >
          {AuthMcpClientAccess.literals.map((option) => (
            <AccessOption key={option} access={option} />
          ))}
        </RadioList>

        {oneClick ? null : (
          <div className="space-y-2">
            <TextInput
              label="Pairing code"
              autoCapitalize="none"
              autoComplete="one-time-code"
              hasAutoCorrect={false}
              hasSpellCheck={false}
              isDisabled={pending !== null}
              onChange={setPairingCode}
              placeholder="Paste a one-time pairing code"
              value={pairingCode}
            />
            <p className="text-xs text-muted-foreground">
              Create one in Settings → Connections.
            </p>
          </div>
        )}

        {errorMessage ? <Banner status="error" role="alert" title={errorMessage} /> : null}

        <div className="flex flex-wrap gap-2">
          <Button
            label={pending === "approve" ? "Approving…" : "Approve"}
            type="submit"
            variant="primary"
            isDisabled={!canApprove && pending !== "approve"}
            isLoading={pending === "approve"}
          />
          <Button
            label={pending === "deny" ? "Denying…" : "Deny"}
            variant="secondary"
            isDisabled={pending !== null && pending !== "deny"}
            isLoading={pending === "deny"}
            onClick={() => void decide("deny")}
          />
        </div>
      </form>
    </AuthSurfaceShell>
  );
}

function ConnectAgentHeading({
  title,
  description,
}: {
  readonly title: string;
  readonly description: ReactNode;
}) {
  return <StandalonePageHeader eyebrow="Agent sign-in" title={title} description={description} />;
}

function AccessOption({ access }: { readonly access: AuthMcpClientAccess }) {
  const { label, description, icon: Icon } = accessConfig[access];
  return (
    <RadioListItem
      value={access}
      label={label}
      description={description}
      align="start"
      endContent={<Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
    />
  );
}
