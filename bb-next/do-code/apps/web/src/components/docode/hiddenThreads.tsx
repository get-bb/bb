/**
 * do-code: the threads installed plugins set going out of sight (`hiddenBy`): no list shows
 * them, so the sidebar's filter has a way to: "Plugin threads" lists them in place of the
 * person's own, newest first, each opening the thread as any other. Asked of the server while
 * the filter is on, again every half minute and when the window is looked at.
 */
import { IconButton } from "@astryxdesign/core/IconButton";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useSyncExternalStore } from "react";

import { BotIcon, XIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { formatRelativeTimeLabel } from "../../timestampFormat";

const KEY = "do-code:sidebar-hidden-threads";

/** What the server lists of a hidden thread, as far as this list draws it. */
type ThreadSummary = {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly updatedAt: number;
  readonly hiddenBy?: string;
};

type HiddenState = {
  readonly showing: boolean;
  readonly threads: ReadonlyArray<ThreadSummary> | null;
};

let state: HiddenState = {
  showing: (() => {
    try {
      return window.localStorage.getItem(KEY) === "1";
    } catch {
      return false;
    }
  })(),
  threads: null,
};
const listeners = new Set<() => void>();
const set = (next: Partial<HiddenState>) => {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useHiddenThreads = () => useSyncExternalStore(subscribe, () => state);

/** Show the plugins' hidden threads in the sidebar, or the person's own again. */
export function showHiddenThreads(showing: boolean) {
  try {
    window.localStorage.setItem(KEY, showing ? "1" : "0");
  } catch {
    // Private mode: it lasts for the page.
  }
  set({ showing });
  if (showing) void refresh();
}

async function refresh() {
  const response = await fetch("/api/v1/threads?hidden=true", { credentials: "include" }).catch(
    () => null,
  );
  if (response === null || !response.ok) return;
  const body = (await response.json().catch(() => null)) as { threads?: ThreadSummary[] } | null;
  set({ threads: body?.threads ?? [] });
}

/** The plugin's name for a thread: its id, as the directory keeps it, made readable. */
const pluginLabel = (id: string) =>
  id
    .split(/[-_.]/)
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(" ");

/** The list the sidebar shows while the filter is on, in place of the person's threads. */
export function DoCodeHiddenThreadsList(props: { readonly activeThreadId: string | null }) {
  const { threads } = useHiddenThreads();
  const navigate = useNavigate();
  useEffect(() => {
    void refresh();
    const every = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 30_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(every);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  const now = Date.now();
  return (
    <div data-sidebar-hidden-threads="" className="flex flex-col gap-px">
      <div className="flex h-8 items-center gap-2 px-2.5 text-xs text-sidebar-muted-foreground">
        <BotIcon aria-hidden className="size-3.5" />
        <span className="flex-1">
          Plugin threads{threads === null ? "" : ` (${threads.length})`}
        </span>
        <IconButton
          size="sm"
          variant="ghost"
          label="Back to your threads"
          icon={<XIcon className="size-3.5" />}
          onClick={() => showHiddenThreads(false)}
        />
      </div>
      {threads !== null && threads.length === 0 ? (
        <p className="px-2.5 py-6 text-center text-xs text-sidebar-muted-foreground">
          No plugin is working out of sight. Threads a plugin starts for its own work show up here,
          and are cleared away a day after they go quiet.
        </p>
      ) : null}
      {(threads ?? []).map((thread) => (
        <button
          key={thread.id}
          type="button"
          data-hidden-thread={thread.id}
          aria-current={props.activeThreadId === thread.id ? "page" : undefined}
          onClick={() => void navigate({ to: "/$threadId", params: { threadId: thread.id } })}
          className={cn(
            "flex w-full cursor-pointer flex-col gap-0.5 rounded-md px-2.5 py-2 text-left hover:bg-sidebar-row-hover",
            props.activeThreadId === thread.id && "bg-sidebar-row-selected",
          )}
        >
          <span className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-sm text-sidebar-foreground">
              {thread.title}
            </span>
            <span className="shrink-0 text-xs text-sidebar-muted-foreground">
              {formatRelativeTimeLabel(new Date(thread.updatedAt).toISOString(), now)}
            </span>
          </span>
          <span className="truncate text-xs text-sidebar-muted-foreground">
            {thread.hiddenBy === undefined ? "A plugin" : pluginLabel(thread.hiddenBy)}
            {thread.status === "working" ? " · working" : ""}
          </span>
        </button>
      ))}
    </div>
  );
}
