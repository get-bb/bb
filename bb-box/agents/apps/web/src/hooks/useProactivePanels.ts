import type { RunId, ScopedThreadRef } from "@bb-box/agents-shared/types";
import { scopedThreadKey } from "~/model/environment";
import { useEffect, useRef } from "react";
import { useDiffPanelStore } from "../diffPanelStore";
import { useRightPanelStore } from "../rightPanelStore";
import type { TurnDiffSummary } from "../types";
import {
  observeProactivePanelUserChoice,
  resolveProactiveTurnDiffAction,
  shouldOpenProactivePullRequest,
  shouldOpenProactiveTurnDiff,
} from "../components/ChatView.logic";

/**
 * Opens the right panel on its own when there is something new to look at: a
 * change request linked to the thread, or the diff of a turn that just
 * completed. A panel the user opened or closed since wins; see
 * observeProactivePanelUserChoice.
 */
export function useProactivePanels(input: {
  // Null for drafts and while the thread is unavailable.
  readonly threadRef: ScopedThreadRef | null;
  readonly enabled: boolean;
  readonly settingsHydrated: boolean;
  readonly threadDetailLoading: boolean;
  readonly runningTurnId: RunId | null;
  readonly latestRun: { readonly runId: RunId; readonly status: string } | null;
  readonly latestRunSettled: boolean;
  readonly turnDiffSummaries: ReadonlyArray<TurnDiffSummary>;
  readonly isGitRepo: boolean | undefined;
  // Identifies the change requests the thread shows, so a new one can open the panel.
  readonly pullRequestsKey: string | null;
  readonly pullRequestsCapabilityKnown: boolean;
  readonly pullRequestsSurfaceAvailable: boolean;
  readonly onDiffPanelOpen: (() => void) | undefined;
}) {
  const {
    threadRef,
    enabled: proactivePanelsEnabledSetting,
    settingsHydrated: clientSettingsHydrated,
    threadDetailLoading,
    runningTurnId: activeRunningTurnId,
    latestRun: activeLatestRun,
    latestRunSettled,
    turnDiffSummaries,
    isGitRepo,
    pullRequestsKey: proactivePullRequestsKey,
    pullRequestsCapabilityKnown,
    pullRequestsSurfaceAvailable,
    onDiffPanelOpen,
  } = input;
  const proactivePanelObservationRef = useRef<ReturnType<
    typeof observeProactivePanelUserChoice
  > | null>(null);
  const threadKey = threadRef ? scopedThreadKey(threadRef) : null;

  useEffect(() => {
    if (threadKey === null || threadRef === null) {
      proactivePanelObservationRef.current = null;
      return;
    }
    const panels = useRightPanelStore.getState();
    const observation = observeProactivePanelUserChoice(
      proactivePanelObservationRef.current,
      {
        threadKey: threadKey,
        runningTurnId: activeRunningTurnId,
        userActionRevision: panels.getUserActionRevision(threadRef),
      },
    );
    proactivePanelObservationRef.current = observation;
    const {
      runningTurnId: previousRunningTurnId,
      targetKey: previousTargetKey,
      userActionRevision,
    } = observation;
    if (!clientSettingsHydrated) return;

    const proactivePanelsEnabled = proactivePanelsEnabledSetting;
    const eligibleLink =
      proactivePanelsEnabled &&
      shouldOpenProactivePullRequest(
        previousTargetKey,
        proactivePullRequestsKey,
      );
    const shouldDeferLink = eligibleLink && !pullRequestsCapabilityKnown;
    proactivePanelObservationRef.current = {
      ...observation,
      targetKey: shouldDeferLink
        ? (previousTargetKey ?? null)
        : proactivePullRequestsKey,
    };
    if (eligibleLink && pullRequestsCapabilityKnown) {
      if (pullRequestsSurfaceAvailable) {
        panels.openProactive(
          threadRef,
          { id: "pull-requests", kind: "pull-requests" },
          userActionRevision,
        );
      }
    }
    if (threadDetailLoading) return;

    const settledTurnId = latestRunSettled
      ? (activeLatestRun?.runId ?? null)
      : null;
    const newlyCompletedTurnId = shouldOpenProactiveTurnDiff({
      previousRunningTurnId,
      runningTurnId: activeRunningTurnId,
      settledTurnId,
      turnCompleted: activeLatestRun?.status === "completed",
    })
      ? settledTurnId
      : null;
    const eligibleCompletion =
      proactivePanelsEnabled &&
      newlyCompletedTurnId !== null &&
      !(
        proactivePullRequestsKey !== null &&
        (!pullRequestsCapabilityKnown || pullRequestsSurfaceAvailable)
      );
    const completedCheckpoint = eligibleCompletion
      ? turnDiffSummaries.find(
          (checkpoint) => checkpoint.runId === newlyCompletedTurnId,
        )
      : undefined;
    const diffAction = eligibleCompletion
      ? resolveProactiveTurnDiffAction({
          checkpoint: completedCheckpoint,
          isGitRepo,
        })
      : "ignore";
    proactivePanelObservationRef.current = {
      ...proactivePanelObservationRef.current,
      // Preserve first-entry eligibility while capabilities, checkpoint or repository load.
      runningTurnId:
        diffAction === "defer" || shouldDeferLink
          ? previousRunningTurnId
          : activeRunningTurnId,
    };
    if (diffAction !== "open" || newlyCompletedTurnId === null) return;
    if (
      !panels.openProactive(
        threadRef,
        { kind: "diff", turnId: newlyCompletedTurnId },
        userActionRevision,
      )
    ) {
      return;
    }
    useDiffPanelStore.getState().selectGitScope(threadRef, "branch");
    onDiffPanelOpen?.();
  }, [
    activeLatestRun?.runId,
    activeLatestRun?.status,
    activeRunningTurnId,
    clientSettingsHydrated,
    isGitRepo,
    latestRunSettled,
    onDiffPanelOpen,
    proactivePanelsEnabledSetting,
    proactivePullRequestsKey,
    pullRequestsCapabilityKnown,
    pullRequestsSurfaceAvailable,
    threadDetailLoading,
    threadKey,
    threadRef,
    turnDiffSummaries,
  ]);
}
