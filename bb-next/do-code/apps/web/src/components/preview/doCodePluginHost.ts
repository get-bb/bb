// do-code: what the app answers itself when a plugin's page calls `bb.host(name, payload)`.
// Every plugin page can call it (a tab beside a thread, a page opened from the rail); the
// plugin's server part never sees these calls. The set is fixed and small, and any other
// name is refused. What it gives is the person's own data, which they can already see, to a
// page in a frame with no network to send it anywhere with.
import type { EnvironmentThreadShell } from "~/model/state/shell";

import { resolveSidebarThreadStatus } from "../Sidebar.logic";

/** A thread as `bb.host("threads.list")` answers it: these four fields and nothing else. */
export interface DoCodeHostThread {
  readonly id: string;
  readonly title: string;
  /** The plugin vocabulary's status (the manifest's `when.status`). */
  readonly status: "idle" | "working" | "waiting" | "error";
  /** ISO 8601. */
  readonly updatedAt: string;
}

/** What the app does for the calls, given by the frame that is asked. */
export interface DoCodeHostActions {
  /** Go to the thread, and to the message in it where one is named. */
  readonly openThread: (threadId: string, messageId: string | null) => void;
  /** Open an `https:` address in a new tab, with no opener. */
  readonly openLink: (url: string) => void;
  /** The threads the sidebar shows for the workspace on screen. */
  readonly threads: () => ReadonlyArray<DoCodeHostThread>;
  /** Ask the plugin's badge operations again now. */
  readonly refreshBadge: () => void;
  /** Send a message in a thread as the person, marked as sent from this plugin. */
  readonly reply: (threadId: string, text: string) => Promise<void>;
}

export type DoCodeHostAnswer = { ok: true; value: unknown } | { ok: false; error: string };

/** The longest message `thread.reply` sends. */
export const MAX_HOST_REPLY_CHARS = 8_000;

const field = (payload: unknown, name: string): unknown =>
  payload !== null && typeof payload === "object" ? (payload as Record<string, unknown>)[name] : undefined;

/** Whether `url` is an absolute `https:` address, the only kind `link.open` opens. */
export function isOpenableLink(url: unknown): url is string {
  if (typeof url !== "string" || url.length > 4096) return false;
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

export function answerDoCodeHost(
  name: string,
  payload: unknown,
  actions: DoCodeHostActions,
): DoCodeHostAnswer | Promise<DoCodeHostAnswer> {
  switch (name) {
    case "thread.reply": {
      // As the person, in a thread they can write in (the server refuses any other), and shown
      // as sent from the plugin.
      const threadId = field(payload, "threadId");
      const text = field(payload, "text");
      if (typeof threadId !== "string" || threadId === "") {
        return { ok: false, error: "thread.reply needs a `threadId`" };
      }
      if (typeof text !== "string" || text.trim() === "" || text.length > MAX_HOST_REPLY_CHARS) {
        return {
          ok: false,
          error: `thread.reply needs a \`text\` of 1 to ${MAX_HOST_REPLY_CHARS} characters`,
        };
      }
      return actions.reply(threadId, text).then(
        () => ({ ok: true, value: { ok: true } }) as const,
        (error: unknown) => ({
          ok: false,
          error: error instanceof Error ? error.message : "The message could not be sent",
        }),
      );
    }
    case "thread.open": {
      const threadId = field(payload, "threadId");
      const messageId = field(payload, "messageId");
      if (typeof threadId !== "string" || threadId === "") {
        return { ok: false, error: "thread.open needs a `threadId`" };
      }
      if (messageId !== undefined && messageId !== null && typeof messageId !== "string") {
        return { ok: false, error: "thread.open's `messageId` must be a string" };
      }
      actions.openThread(threadId, typeof messageId === "string" && messageId !== "" ? messageId : null);
      return { ok: true, value: { ok: true } };
    }
    case "link.open": {
      const url = field(payload, "url");
      if (!isOpenableLink(url)) {
        return { ok: false, error: "link.open opens only an https: address" };
      }
      actions.openLink(url);
      return { ok: true, value: { ok: true } };
    }
    case "threads.list":
      return { ok: true, value: actions.threads() };
    case "badge.refresh":
      actions.refreshBadge();
      return { ok: true, value: { ok: true } };
    default:
      return { ok: false, error: `The app does not answer "${name}"` };
  }
}

/** A thread shell as `threads.list` answers it. */
export function doCodeHostThread(thread: EnvironmentThreadShell): DoCodeHostThread {
  const status = resolveSidebarThreadStatus(thread);
  return {
    id: thread.id,
    title: thread.title,
    status:
      status === "approval" || status === "input"
        ? "waiting"
        : status === "working" || status === "waiting"
          ? "working"
          : status === "failed" || status === "limited"
            ? "error"
            : "idle",
    updatedAt: thread.updatedAt,
  };
}

/** The threads the sidebar lists, as `threads.list` answers them: no sub-agents, none archived. */
export function doCodeHostThreads(
  threads: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlyArray<DoCodeHostThread> {
  return threads
    .filter(
      (thread) => thread.archivedAt === null && thread.lineage.relationshipToParent !== "subagent",
    )
    .map(doCodeHostThread)
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * Brings a message of the thread on screen into view and marks it for a moment, once the
 * timeline has drawn it. The timeline draws only the rows near what is in view, so a message
 * far up may never be drawn: then the thread is simply open, which is all that was promised.
 */
export function revealDoCodeMessage(messageId: string, timeoutMs = 4000): void {
  const started = Date.now();
  const look = () => {
    const row = document.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(messageId)}"]`,
    );
    if (row !== null) {
      row.scrollIntoView({ block: "center" });
      row.setAttribute("data-host-revealed", "");
      window.setTimeout(() => row.removeAttribute("data-host-revealed"), 2000);
      return;
    }
    if (Date.now() - started < timeoutMs) window.setTimeout(look, 150);
  };
  // The thread's route has to have drawn first.
  window.setTimeout(look, 250);
}
