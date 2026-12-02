// do-code: a thread's agent serves a page on its machine and tracks the port as a
// preview, and this frames it, with a reload button and a link that opens it in a tab.
//
// Nothing here asks by the clock. The thread's own stream says when what it tracks changed (the
// thread's `doCodeBeside.previews`, a mark that moves when a preview comes, goes or is renamed,
// and null while there is none), and the list is asked for when that mark moves, when the
// Browser panel is opened and when a person reloads the preview. A page left open on a thread
// where nothing happens asks nothing, and one whose thread has no preview never asks at all.
import { ExternalLinkIcon, RefreshCwIcon } from "~/lib/icons";
import { useEffect, useState, useSyncExternalStore } from "react";

import { getDoCodeJson } from "./doCodeAsk";

export interface DoCodePreview {
  readonly id: string;
  readonly title: string;
  readonly port: number;
  /** Its own address, or null where the server could not give it one (`problem` says why). */
  readonly url: string | null;
  readonly problem: string | null;
}

const NONE: ReadonlyArray<DoCodePreview> = [];
/** The Browser panel, opened this long after the list was last asked for, asks for it again. */
const OPENED_AFTER_MS = 60_000;

// What each thread was last known to have tracked, shared by the chat and the Browser panel.
const held = new Map<string, ReadonlyArray<DoCodePreview>>();
const askedAt = new Map<string, number>();
const begun = new Map<string, number>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
function hold(threadId: string, next: ReadonlyArray<DoCodePreview>) {
  const current = held.get(threadId) ?? NONE;
  if (JSON.stringify(current) === JSON.stringify(next)) return;
  if (next.length === 0) held.delete(threadId);
  else held.set(threadId, next);
  for (const listener of listeners) listener();
}

async function askPreviews(threadId: string): Promise<void> {
  const turn = (begun.get(threadId) ?? 0) + 1;
  begun.set(threadId, turn);
  askedAt.set(threadId, Date.now());
  const body = await getDoCodeJson<{ previews?: ReadonlyArray<DoCodePreview> }>(
    `/api/v1/pages/previews/${encodeURIComponent(threadId)}`,
  );
  // An answer to a question asked before a later one says what was, not what is.
  if (begun.get(threadId) !== turn) return;
  hold(threadId, body?.previews ?? NONE);
}

/**
 * The previews a thread tracked. `mark` is the thread's `doCodeBeside.previews`: null where the
 * thread tracks none (or has no machine), and then nothing is asked; undefined where the server
 * does not say, and then the list is asked for once.
 */
export function useDoCodePreviews(threadId: string | null, mark: string | null | undefined) {
  const previews = useSyncExternalStore(subscribe, () =>
    threadId === null ? NONE : (held.get(threadId) ?? NONE),
  );
  useEffect(() => {
    if (threadId === null) return;
    if (mark === null) {
      begun.set(threadId, (begun.get(threadId) ?? 0) + 1);
      hold(threadId, NONE);
      return;
    }
    void askPreviews(threadId).catch(() => undefined);
  }, [threadId, mark]);
  return mark === null ? NONE : previews;
}

export function DoCodePreviewFrame(props: { threadId: string }) {
  const { threadId } = props;
  const previews = useSyncExternalStore(subscribe, () => held.get(threadId) ?? NONE);
  // The chat keeps the list as the thread says it changed. A panel opened long after it was
  // last asked for may hold an address that has run out since: it is asked for once more.
  useEffect(() => {
    if (Date.now() - (askedAt.get(threadId) ?? 0) < OPENED_AFTER_MS) return;
    void askPreviews(threadId).catch(() => undefined);
  }, [threadId]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const preview = previews.find((one) => one.id === chosen) ?? previews[0];
  if (preview === undefined) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-8 text-center text-sm text-muted-foreground">
        This thread has no preview yet. Ask the agent to serve a page and track its port.
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-do-code-preview={preview.port}>
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border px-2 text-xs">
        <button
          type="button"
          aria-label="Reload preview"
          className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={() => {
            // The address is asked for again first: one that ran out is not loaded again.
            void askPreviews(threadId)
              .catch(() => undefined)
              .then(() => setReloads((count) => count + 1));
          }}
        >
          <RefreshCwIcon className="size-3.5" />
        </button>
        {previews.length > 1 ? (
          <select
            aria-label="Preview"
            className="min-w-0 flex-1 truncate rounded-md border border-border bg-background px-1.5 py-0.5"
            value={preview.id}
            onChange={(event) => setChosen(event.target.value)}
          >
            {previews.map((one) => (
              <option key={one.id} value={one.id}>
                {one.title}
              </option>
            ))}
          </select>
        ) : (
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{preview.title}</span>
        )}
        {preview.url === null ? null : (
          <a
            href={preview.url}
            target="_blank"
            rel="noreferrer"
            aria-label="Open preview in a new tab"
            className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <ExternalLinkIcon className="size-3.5" />
          </a>
        )}
      </div>
      {preview.url === null ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-8 text-center text-sm text-muted-foreground">
          This preview cannot be shown here. {preview.problem}
        </div>
      ) : (
        // The preview has an origin of its own, so the page may be itself there: scripts,
        // storage and cookies are that origin's and never this app's.
        <iframe
          key={`${preview.id}:${reloads}`}
          title={preview.title}
          src={preview.url}
          sandbox="allow-scripts allow-forms allow-popups allow-same-origin allow-modals allow-downloads"
          className="min-h-0 w-full flex-1 border-0 bg-white"
        />
      )}
    </div>
  );
}
