/** do-code: what the app's components ask the people store, one small hook or mark each. */
import { serves } from "~/served";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  accessOf,
  ownsOrCollaborates,
  isWatching,
  mayStopAsAdmin,
  peopleState,
  reportViewing,
  teamsOf,
  usePeople,
  type PeopleRoster,
  type ThreadAccess,
} from "./store";
import { threadRowsStore } from "../../../state/threadRows";
import { threadViewsStore } from "../../../state/threadViews";
import { isLostThread, subscribeLostThreads } from "../../../state/lostThreads";

// Replaced, never changed in place: what a component reads is the snapshot it was given.
let authors: ReadonlyMap<string, { id: string; name: string }> = new Map();
const authorListeners = new Set<() => void>();
const subscribeAuthors = (listener: () => void) => {
  authorListeners.add(listener);
  return () => void authorListeners.delete(listener);
};
/**
 * Who wrote each message of a team's thread, which the app's message has no field for: read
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

/**
 * For the open thread: what this person may do in it. Also says to the thread's team that this
 * tab has it open, and, in a team thread, reads who wrote each message.
 */
export function usePeopleThreadAccess(threadId: string | null): ThreadAccess {
  const people = usePeople();
  const thread = threadId === null ? undefined : people.threads.get(threadId);
  const known = thread !== undefined;
  useEffect(() => {
    if (threadId === null || !known) return;
    reportViewing(threadId);
    stopAuthors?.();
    const stop = followAuthors(threadId);
    stopAuthors = stop;
    return () => {
      reportViewing(null);
      stop();
      if (stopAuthors === stop) stopAuthors = undefined;
    };
  }, [threadId, known]);
  return threadId === null ? "write" : accessOf(people, threadId);
}

/** The writer's name above their message, in a thread that more than one person may write in. */
/** For the open thread: whether this person may stop its run as its workspace's owner or admin. */
export function usePeopleMayStop(threadId: string | null): boolean {
  const people = usePeople();
  return threadId !== null && mayStopAsAdmin(people, threadId);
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
  return (
    <p className="me-1 text-2xs text-muted-foreground" data-people-author={author.name}>
      {author.id === people.me?.id ? `${author.name} (you)` : author.name}
    </p>
  );
}

/**
 * The threads this person's own agents are: theirs, and a team's they own or collaborate on.
 * A teammate's thread they only read is left out (where a new thread would work is offered
 * from these, and a teammate's computer is not theirs to send an agent to).
 */
export function usePeopleOwnThreads<T extends { id: string }>(
  threads: ReadonlyArray<T>,
): ReadonlyArray<T> {
  const { ready, me, workspaces, threads: known } = usePeople();
  const roster: PeopleRoster = { ready, me, workspaces, threads: known };
  if (!ready || teamsOf(roster).length === 0) return threads;
  const own = threads.filter((thread) => {
    const known = roster.threads.get(thread.id);
    return known === undefined || ownsOrCollaborates(roster, known);
  });
  return own.length === threads.length ? threads : own;
}

/** A reader of a thread: someone in its team who is neither its owner nor a collaborator. */
/**
 * Who a thread with no repository is open to, for its row: "Private" for one only its owner and
 * whom they invite see, "Shared" for one everyone in its workspace sees (when anyone else is in
 * it), and nothing where it is only the person's.
 */
export function usePeopleRowReach(threadId: string): "Private" | "Shared" | null {
  const people = usePeople();
  const thread = people.threads.get(threadId);
  if (thread === undefined) return null;
  if (thread.private) return "Private";
  const members =
    people.workspaces.find((workspace) => workspace.id === thread.workspaceId)?.members ?? [];
  return members.length > 1 ? "Shared" : null;
}

export function usePeopleReads(threadId: string): boolean {
  return accessOf(usePeople(), threadId) === "read";
}

/**
 * What a row's menu offers a reader: nothing that changes the thread (its name, its archive,
 * its deletion are its writers'), and "Stop watching" when it is in their inbox by watching.
 */
export const PEOPLE_STOP_WATCHING = "do-code-stop-watching";
const WRITERS_ONLY = new Set([
  "rename",
  "regenerate-title",
  "archive",
  "delete",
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
    (item) => !WRITERS_ONLY.has(item.id),
  );
  if (isWatching(people.threads.get(threadId)) && serves("threads.watch"))
    kept.push({ id: PEOPLE_STOP_WATCHING, label: "Stop watching" });
  return kept;
}

/**
 * The name a person reads where a thread's place is named: Do Code has no projects (every
 * thread is in one hidden project, titled "No project"). The thread's working folder if it has
 * one, else the workspace it lives in.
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
  return (
    people.workspaces.find((workspace) => workspace.id === thread?.workspaceId)?.name ?? "Personal"
  );
}

/**
 * A thread address whose thread is not in the shell: for someone in a team it may be a
 * teammate's, which the page keeps among its rows while it is open (`ThreadRows.open`).
 * "none": not ours to answer (the route's own redirect applies).
 */
export function useTeammateThread(
  threadId: string | null,
  missing: boolean,
): "none" | "asking" | "no-access" {
  const people = usePeople();
  const [answers, setAnswers] = useState<Record<string, "asking" | "opened" | "no-access">>({});
  // Taken from the person while the page had it: not theirs, without asking again.
  const lost = useSyncExternalStore(subscribeLostThreads, () =>
    threadId === null ? false : isLostThread(threadId),
  );
  const teams = teamsOf(people).length > 0;
  const answer = threadId === null ? undefined : answers[threadId];
  useEffect(() => {
    if (threadId === null) return;
    if (!missing) {
      // Drawn: if it goes missing again (un-shared, or let go), it is asked for again.
      if (answer !== undefined) setAnswers((known) => withoutKey(known, threadId));
      return;
    }
    if (!people.ready || !teams || answer !== undefined || lost) return;
    setAnswers((known) => ({ ...known, [threadId]: "asking" }));
    const settle = (found: boolean) =>
      setAnswers((known) => ({ ...known, [threadId]: found ? "opened" : "no-access" }));
    void threadRowsStore()
      .then((rows) => rows?.open(threadId) ?? false)
      .then(settle, () => settle(false));
  }, [threadId, missing, people.ready, teams, answer, lost]);
  if (!missing || threadId === null) return "none";
  if (lost) return "no-access";
  if (!people.ready) return "asking";
  if (!teams) return "none";
  return answer === "no-access" ? "no-access" : "asking";
}

export function ThreadNoAccess() {
  return (
    <div
      className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center"
      data-people-no-access="true"
    >
      <h1 className="font-medium text-base">This thread is not here</h1>
      <p className="max-w-sm text-muted-foreground text-sm">
        It was deleted, or it is private and you have not been added to it. Its owner can add you
        from Share.
      </p>
    </div>
  );
}

/** `record` without `key`, as a new object. */
function withoutKey<T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> {
  const { [key]: _gone, ...rest } = record;
  return rest;
}
