import { RefreshIcon } from "~/components/common/RefreshIcon";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { ServerUnreachedPage } from "../components/docode/ServerUnreached"; // do-code
import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";

import { ShellMain } from "../components/shell/ShellMain";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useProject } from "../state/entities";

function IndexDraftLanding() {
  const project = useProject();
  const handleNewThread = useNewThreadHandler();
  const router = useRouter();
  // Read at effect time: this page stays mounted while a navigation away from
  // "/" is still loading, but the router already points at the new location.
  const isStillOnIndex = useEffectEvent(
    () => router.state.location.pathname === "/",
  );
  const startedAttemptRef = useRef<number | null>(null);
  const [startState, setStartState] = useState({
    failed: false,
    retryRequest: 0,
  });

  const attempt = startState.retryRequest;

  useEffect(() => {
    // Starting a draft after the user has left would replace the page they picked.
    if (
      project === null ||
      startedAttemptRef.current === attempt ||
      !isStillOnIndex()
    ) {
      return;
    }
    startedAttemptRef.current = attempt;
    void handleNewThread({ replace: true })
      .then((opened) => {
        if (opened === null) {
          setStartState((state) => ({
            ...state,
            retryRequest: state.retryRequest + 1,
          }));
        }
      })
      .catch(() => {
        setStartState((state) => ({ ...state, failed: true }));
      });
  }, [attempt, handleNewThread, project]);

  if (project !== null) {
    return startState.failed ? (
      <DraftStartError
        onRetry={() => {
          setStartState((state) => ({
            failed: false,
            retryRequest: state.retryRequest + 1,
          }));
        }}
      />
    ) : null;
  }
  return <ServerUnreachedPage />;
}

function DraftStartError({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <ShellMain className="items-center justify-center px-6">
      <EmptyState
        title="Couldn’t start a new thread"
        description="The project is still available. Try opening the draft again."
        actions={
          <Button
            label="Try again"
            variant="primary"
            size="sm"
            icon={<RefreshIcon size="md" />}
            onClick={onRetry}
          />
        }
      />
    </ShellMain>
  );
}

export const Route = createFileRoute("/_chat/")({
  component: IndexDraftLanding,
});
