import type { EnvironmentThreadShell } from "~/model/state/models";
import { notifiesOf, peopleState } from "./agents/people/store"; // agents
import { useAtomValue } from "@effect/atom-react";
import { useNavigate, useParams } from "@tanstack/react-router";
import type { ThreadId } from "@bb-box/agents-shared/types";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  MessageCircleQuestionIcon,
  ShieldQuestionIcon,
} from "~/lib/icons";
import { useEffect, useRef } from "react";

import { getClientSettings, useClientSettings } from "../hooks/useSettings";
import { shellStatusAtom } from "../state/shell";
import { threadRowShellsAtom } from "../state/threadRows";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationSound,
  threadNotificationTag,
  unlockNotificationAudio,
} from "../threadNotifications";
import { resolveSidebarThreadStatus } from "./Sidebar.logic";
import { toastManager } from "~/toasts";

export function ThreadNotificationCoordinator() {
  const mode = useClientSettings((settings) => settings.notificationMode);
  const inAppNotificationsEnabled = useClientSettings(
    (settings) => settings.inAppNotificationsEnabled,
  );
  const pending = useRef(new Map<string, { notification: Notification }>());
  const onNotification = (notification: Notification) => {
    pending.current.get(notification.tag)?.notification.close();
    pending.current.set(notification.tag, { notification });
  };

  useEffect(() => {
    const clear = () => {
      for (const { notification } of pending.current.values())
        notification.close();
      pending.current.clear();
    };
    clear();
    if (!hasDesktopNotifications(mode)) return;
    window.addEventListener("focus", clear);
    return () => {
      window.removeEventListener("focus", clear);
      clear();
    };
  }, [mode]);

  useEffect(() => {
    if (!hasNotificationSound(mode)) return;
    document.addEventListener("pointerdown", unlockNotificationAudio);
    document.addEventListener("keydown", unlockNotificationAudio);
    return () => {
      document.removeEventListener("pointerdown", unlockNotificationAudio);
      document.removeEventListener("keydown", unlockNotificationAudio);
    };
  }, [mode]);

  if (mode === "off" && !inAppNotificationsEnabled) return null;

  return <ThreadNotifications onNotification={onNotification} />;
}

interface NotificationState {
  readonly thread: EnvironmentThreadShell;
  readonly attention: string | null;
  readonly completion: number | null;
}

function ThreadNotifications({
  onNotification,
}: {
  onNotification: (notification: Notification) => void;
}) {
  const live = useAtomValue(shellStatusAtom) === "live";
  const rows = useAtomValue(threadRowShellsAtom);
  const threads = live ? rows : null;
  const mode = useClientSettings((settings) => settings.notificationMode);
  const inAppNotificationsEnabled = useClientSettings(
    (settings) => settings.inAppNotificationsEnabled,
  );
  const navigate = useNavigate();
  const { threadId: activeThreadId } = useParams({ strict: false });
  const previous = useRef(new Map<ThreadId, NotificationState>());

  useEffect(() => {
    if (threads === null) {
      previous.current.clear();
      return;
    }
    const next = new Map<ThreadId, NotificationState>();
    for (const thread of threads) {
      if (thread.lineage.relationshipToParent === "subagent") continue;
      const prior = previous.current.get(thread.id);
      if (prior?.thread === thread) {
        next.set(thread.id, prior);
        continue;
      }
      let status = resolveSidebarThreadStatus(thread);
      if (status === "ready" && thread.latestRun?.status === "failed")
        status = "failed";
      const attention =
        status === "input" ||
        status === "approval" ||
        status === "failed" ||
        status === "limited"
          ? `${thread.latestRun?.runId ?? ""}:${status}`
          : null;
      const completedAt = Date.parse(thread.latestRun?.completedAt ?? "");
      const completion =
        status === "ready" &&
        thread.latestRun?.status === "completed" &&
        Number.isFinite(completedAt)
          ? completedAt
          : (prior?.completion ?? null);
      next.set(thread.id, { thread, attention, completion });
      if (!prior || thread.archivedAt !== null) continue;
      const kind =
        attention && attention !== prior.attention
          ? "input"
          : completion !== null &&
              (prior.completion === null || completion > prior.completion)
            ? "completion"
            : null;
      if (!kind) continue;
      // agents: a watcher hears only that a run is done (what a thread waits for is its
      // writers' to give), and a teammate's thread merely open for reading says nothing.
      const agentsHears = notifiesOf(peopleState(), thread.id);
      if (
        agentsHears === "none" ||
        (agentsHears === "completion" && kind !== "completion")
      )
        continue;
      const title =
        kind === "completion"
          ? "Thread completed"
          : status === "approval"
            ? "Approval needed"
            : status === "limited"
              ? "Usage limit reached"
              : status === "failed"
                ? "Thread failed"
                : "Input needed";
      if (hasNotificationSound(mode)) {
        void playNotificationSound(kind, () =>
          hasNotificationSound(getClientSettings().notificationMode),
        );
      }
      if (
        inAppNotificationsEnabled &&
        document.visibilityState === "visible" &&
        document.hasFocus() &&
        activeThreadId !== thread.id
      ) {
        const toastId = toastManager.add({
          type:
            kind === "completion"
              ? "success"
              : status === "failed"
                ? "error"
                : "warning",
          title,
          description: thread.title,
          data: {
            hideCopyButton: true,
            leadingIcon:
              kind === "completion" ? (
                <CircleCheckIcon
                  aria-hidden
                  className="size-4 text-success-foreground"
                />
              ) : status === "approval" ? (
                <ShieldQuestionIcon
                  aria-hidden
                  className="size-4 text-warning-foreground"
                />
              ) : status === "failed" ? (
                <CircleAlertIcon
                  aria-hidden
                  className="size-4 text-destructive-foreground"
                />
              ) : (
                <MessageCircleQuestionIcon
                  aria-hidden
                  className="size-4 text-info-foreground"
                />
              ),
          },
          actionProps: {
            children: "Open thread",
            onClick: () => {
              toastManager.close(toastId);
              void navigate({
                to: "/$threadId",
                params: { threadId: thread.id },
              });
            },
          },
        });
        continue;
      }
      if (
        !hasDesktopNotifications(mode) ||
        (document.visibilityState === "visible" && document.hasFocus()) ||
        typeof Notification === "undefined" ||
        Notification.permission !== "granted"
      )
        continue;
      try {
        const notification = new Notification(title, {
          body: thread.title,
          tag: threadNotificationTag(thread.id),
          silent: true,
        });
        onNotification(notification);
        notification.addEventListener("click", () => {
          notification.close();
          window.focus();
          void navigate({
            to: "/$threadId",
            params: { threadId: thread.id },
          });
        });
      } catch {
        // Some browsers expose Notification but reject desktop presentation.
      }
    }
    previous.current = next;
  }, [
    activeThreadId,
    inAppNotificationsEnabled,
    mode,
    navigate,
    onNotification,
    threads,
  ]);

  return null;
}
