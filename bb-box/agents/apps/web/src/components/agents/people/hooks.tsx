/** agents: what the app's components ask the people store, one small hook or mark each. */
import { serves } from "~/served";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  accessOf,
  owns,
  isWatching,
  peopleState,
  readThread,
  usePeople,
  type PeopleRoster,
  type ThreadAccess,
} from "./store";
import { threadRowsStore } from "../../../state/threadRows";
import { threadViewsStore } from "../../../state/threadViews";
import { isLostThread, subscribeLostThreads } from "../../../state/lostThreads";
import type { TeammateThreadAnswer } from "../../../threadRoutes";
import { Initials } from "./marks";

// Replaced, never changed in place: what a component reads is the snapshot it was given.
let authors: ReadonlyMap<string, { id: string; name: string }> = new Map();
const authorListeners = new Set<() => void>();
const subscribeAuthors = (listener: () => void) => {
  authorListeners.add(listener);
  return () => void authorListeners.delete(listener);
};
/**
 * Who wrote each message of a thread, which the app's message has no field for: read
 * from the thread's state as the page follows it (each message there says its writer), so
 * nothing is asked of the backend for it. (It was read with `threads.state` of its own, again
 * for each message drawn before its writer was known: a request on its way when the backend
 * went away, failed in the console.)
 */
let stopAuthors: (() => void) | undefined;
function followAuthors(threadId: string): () => void {
  let stopped = false;
  let stop: (() => void) | undefined;
  void threadViewsStore().then((views) => {
    if (stopped || views === undefined) return;
    stop = views.follow(threadId, (view) => {
      const messages = (view.state?.messages ?? []) as ReadonlyArray<{
        id: string;
        clientId?: string;
        author?: { id: string; name: string };
      }>;
      let next: Map<string, { id: string; name: string }> | undefined;
      for (const message of messages) {
        if (message.author === undefined) continue;
        // The web app knows a message it sent by the id it gave it.
        const id = message.clientId ?? message.id;
        if (authors.get(id)?.id === message.author.id) continue;
        next ??= new Map(authors);
        next.set(id, message.author);
      }
      if (next === undefined) return;
      authors = next;
      for (const listener of authorListeners) listener();
    });
  });
  return () => {
    stopped = true;
    stop?.();
  };
}

/** For the open thread: what this person may do in it. Also reads who wrote each message. */
export function usePeopleThreadAccess(threadId: string | null): ThreadAccess {
  const people = usePeople();
  const thread = threadId === null ? undefined : people.threads.get(threadId);
  const known = thread !== undefined;
  useEffect(() => {
    if (threadId === null || !known) return;
    stopAuthors?.();
    const stop = followAuthors(threadId);
    stopAuthors = stop;
    return () => {
      stop();
      if (stopAuthors === stop) stopAuthors = undefined;
    };
  }, [threadId, known]);
  // Not listed once the list is read: asked for alone, so whose it is is known.
  const access = threadId === null ? "write" : accessOf(people, threadId);
  const askFor = access === "unknown" && people.ready ? threadId : null;
  useEffect(() => {
    if (askFor !== null) void readThread(askFor);
  }, [askFor]);
  return access;
}

export function MessageAuthor({ messageId }: { messageId: string }) {
  const known = useSyncExternalStore(
    subscribeAuthors,
    () => authors,
    () => authors,
  );
  const people = usePeople();
  const author = known.get(messageId);
  if (author === undefined) return null;
  // agents: as BB's message: under it, their initials and first name, before its time.
  const you = author.id === people.me?.id;
  return (
    <span
      className="inline-flex items-center gap-1.5"
      data-people-author={author.name}
      title={you ? `${author.name} (you)` : author.name}
    >
      <Initials name={author.name} className="size-4 text-[8px]" />
      {author.name.split(" ")[0] ?? author.name}
    </span>
  );
}

/**
 * The threads this person's own agents are: those they created. A teammate's thread they only
 * read is left out (where a new thread would work is offered from these, and
 * a teammate's computer is not theirs to send an agent to).
 */
export function usePeopleOwnThreads<T extends { id: string }>(
  threads: ReadonlyArray<T>,
): ReadonlyArray<T> {
  const { ready, me, threads: known } = usePeople();
  const roster: PeopleRoster = { ready, me, threads: known };
  if (!ready) return threads;
  const own = threads.filter((thread) => {
    const known = roster.threads.get(thread.id);
    return known === undefined || owns(roster, known);
  });
  return own.length === threads.length ? threads : own;
}

/**
 * Who a thread with no repository is open to, for its row: "Private" for one only its creator
 * sees, "Shared" for one everyone here sees (when anyone else is here), and
 * nothing where nobody else is.
 */
export function usePeopleRowReach(
  threadId: string,
): "Private" | "Shared" | null {
  const people = usePeople();
  const thread = people.threads.get(threadId);
  if (thread === undefined) return null;
  if (thread.private) return "Private";
  return people.members.length > 1 ? "Shared" : null;
}

export function usePeopleReads(threadId: string): boolean {
  return accessOf(usePeople(), threadId) === "read";
}

/**
 * What a row's menu offers a reader: their own marks (pin, settle, snooze, unread, watch), and
 * nothing that changes the thread: its name, its archive and its settling are its creator's.
 * Delete stays for the server's owner, who may delete a shared thread. "Stop watching" when it
 * is in their inbox by watching.
 */
export const PEOPLE_STOP_WATCHING = "agents-stop-watching";
const WRITERS_ONLY = new Set([
  "rename",
  "regenerate-title",
  "archive",
  "auto-settle",
  "new-thread-on-branch",
  "auto-settle:enabled",
  "auto-settle:disabled",
]);
export function peopleRowMenu<T extends { id: string; label: string }>(
  threadId: string,
  items: ReadonlyArray<T>,
): ReadonlyArray<T | { id: string; label: string }> {
  const people = peopleState();
  if (accessOf(people, threadId) !== "read") return items;
  const kept: (T | { id: string; label: string })[] = items.filter(
    (item) =>
      !WRITERS_ONLY.has(item.id) && (item.id !== "delete" || people.owner),
  );
  if (isWatching(people.threads.get(threadId)) && serves("threads.watch"))
    kept.push({ id: PEOPLE_STOP_WATCHING, label: "Stop watching" });
  return kept;
}

/**
 * The name a person reads where a thread's place is named: Agents has no projects (every
 * thread is in one hidden project, titled "No project"). The thread's working folder if it has
 * one, else who sees it, as its row says: "Private" or "Shared".
 */
export function peoplePlaceName(
  threadId: string | null,
  folder: string | null | undefined,
): string {
  const people = peopleState();
  const name = folder
    ?.replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop();
  if (name !== undefined && name !== "") return name;
  const thread = threadId === null ? undefined : people.threads.get(threadId);
  return thread?.private === true ? "Private" : "Shared";
}

/**
 * A thread address whose thread is not in the shell: it may be a teammate's, which the page
 * keeps among its rows while it is open (`ThreadRows.open`).
 * "none": not ours to answer (the route's own redirect applies). "readable": theirs to read,
 * which the shell may not list yet.
 */
export function useTeammateThread(
  threadId: string | null,
  missing: boolean,
): TeammateThreadAnswer {
  const people = usePeople();
  const [answers, setAnswers] = useState<
    Record<string, "asking" | "opened" | "no-access">
  >({});
  // Taken from the person while the page had it: not theirs, without asking again.
  const lost = useSyncExternalStore(subscribeLostThreads, () =>
    threadId === null ? false : isLostThread(threadId),
  );
  const answer = threadId === null ? undefined : answers[threadId];
  useEffect(() => {
    if (threadId === null) return;
    if (!missing) {
      // Drawn: if it goes missing again (un-shared, or let go), it is asked for again.
      if (answer !== undefined)
        setAnswers((known) => withoutKey(known, threadId));
      return;
    }
    if (!people.ready || answer !== undefined || lost) return;
    setAnswers((known) => ({ ...known, [threadId]: "asking" }));
    const settle = (found: boolean) =>
      setAnswers((known) => ({
        ...known,
        [threadId]: found ? "opened" : "no-access",
      }));
    void threadRowsStore()
      .then((rows) => rows?.open(threadId) ?? false)
      .then(settle, () => settle(false));
  }, [threadId, missing, people.ready, answer, lost]);
  if (!missing || threadId === null) return "none";
  if (lost) return "no-access";
  if (!people.ready) return "asking";
  return answer === "no-access"
    ? "no-access"
    : answer === "opened"
      ? "readable"
      : "asking";
}

/**
 * A thread address the person may not open, and why where the page knows: an archived thread is
 * its creator's alone to open. Otherwise the page cannot tell: to anyone but its creator a
 * deleted, an archived and a private thread answer alike (`ThreadRows.open`), so all three are
 * named.
 */
export function ThreadNoAccess({ reason }: { readonly reason?: "archived" }) {
  return (
    <div
      className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center"
      data-people-no-access="true"
    >
      <h1 className="font-medium text-base">This thread is not here</h1>
      <p className="max-w-sm text-muted-foreground text-sm">
        {reason === "archived"
          ? "It was archived. Only the person who created it can open it."
          : "It was deleted or archived, or it is private."}
      </p>
    </div>
  );
}

/** `record` without `key`, as a new object. */
function withoutKey<T>(
  record: Readonly<Record<string, T>>,
  key: string,
): Record<string, T> {
  const { [key]: _gone, ...rest } = record;
  return rest;
}
