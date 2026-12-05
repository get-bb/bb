// agents: what is drawn where a person's threads have not arrived. Agents has no projects
// to add, and its server names one scratch project to everyone: none in hand means the list
// is still on its way, or the page cannot reach the server. The first draws nothing, and the
// second says so, says why, and offers to try again at once (never "No projects yet" or "Add
// project", which would tell a person whose page could not connect that they had nothing). The same goes for "No
// threads yet" under a list the page kept from an earlier visit.
import type { ConnectionPresentation } from "@bb-box/agents-client/connection";
import { useCallback, useEffect, useState, type ReactNode } from "react";

import { retryConnectionNow } from "../../state/connection";
import { useAllEnvironmentProjectSnapshotsReady } from "../../state/entities";
import { usePrimaryEnvironment } from "../../state/environments";
import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { ShellMain } from "../shell/ShellMain";

export type ServerUnreachedState =
  /** Connecting, or connected with the list on its way: nothing is wrong yet. */
  | { readonly kind: "loading" }
  /** No connection is being made: a page that has only just loaded, or one left with none. */
  | { readonly kind: "idle" }
  /** `trying`: the page is still trying by itself. `why`: what the last try failed with. */
  | {
      readonly kind: "unreached";
      readonly trying: boolean;
      readonly why: string | null;
    };

/**
 * What to say of the server from how the page's connection to it stands. `null` is a page
 * that has no connection to speak of, as every page is for a moment when it loads.
 */
export function serverUnreachedState(
  connection: ConnectionPresentation | null,
): ServerUnreachedState {
  if (connection === null) return { kind: "idle" };
  switch (connection.phase) {
    case "available":
      return { kind: "idle" };
    case "connecting":
    case "connected":
      return { kind: "loading" };
    case "reconnecting":
      return { kind: "unreached", trying: true, why: connection.error };
    case "offline":
      return {
        kind: "unreached",
        trying: false,
        why: "This device is offline.",
      };
  }
}

function useServerUnreached() {
  const primary = usePrimaryEnvironment();
  const registered = primary !== null;
  const tryAgain = useCallback(() => {
    // With no connection to ask, the page itself is what is tried again.
    if (!registered) window.location.reload();
    else retryConnectionNow();
  }, [registered]);
  return { state: serverUnreachedState(primary?.connection ?? null), tryAgain };
}

/**
 * In the sidebar, in the place of a list with nothing in it. "No threads yet" is only said of
 * a list the server has sent: one the page kept from an earlier visit may be short of threads
 * started since, and one that never came says nothing of what there is.
 */
export function SidebarNoThreads({
  whenArrived = "No threads yet",
}: {
  whenArrived?: ReactNode;
}) {
  const { state, tryAgain } = useServerUnreached();
  const arrived = useAllEnvironmentProjectSnapshotsReady();
  if (state.kind !== "unreached") return arrived ? <>{whenArrived}</> : null;
  return (
    <div
      data-server-unreached="sidebar"
      className="flex flex-col items-center gap-2"
    >
      <span>Can’t reach the server</span>
      {state.why === null ? null : (
        <span className="max-w-full break-words text-xs text-muted-foreground">
          {state.why}
        </span>
      )}
      <Button
        label="Try again"
        size="sm"
        variant="secondary"
        onClick={tryAgain}
      />
    </div>
  );
}

/** How long a page may be without a connection being made before it is said to have none. */
const IDLE_GRACE_MS = 5_000;

/**
 * In the place of the page, where a new thread's draft would have opened. Every page is
 * without a connection for a moment as it loads, and this is already drawn then: nothing is
 * said until that has lasted.
 */
export function ServerUnreachedPage() {
  const { state, tryAgain } = useServerUnreached();
  const idle = state.kind === "idle";
  const [leftIdle, setLeftIdle] = useState(false);
  useEffect(() => {
    if (!idle) {
      setLeftIdle(false);
      return;
    }
    const timer = setTimeout(() => setLeftIdle(true), IDLE_GRACE_MS);
    return () => clearTimeout(timer);
  }, [idle]);
  const why = state.kind === "unreached" ? state.why : null;
  return (
    <ShellMain>
      {state.kind === "loading" || (idle && !leftIdle) ? null : (
        <div
          className="flex min-h-0 flex-1 items-center justify-center px-8 py-12"
          data-server-unreached="page"
        >
          <EmptyState
            headingLevel={1}
            title="Can’t reach the server"
            description={`Your threads are where you left them: this page could not connect to load them.${state.kind === "unreached" && state.trying ? " It keeps trying." : ""}${why === null ? "" : ` ${why}`}`}
            actions={
              <Button label="Try again" variant="primary" onClick={tryAgain} />
            }
          />
        </div>
      )}
    </ShellMain>
  );
}
