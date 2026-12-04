/**
 * do-code: the people side of Do Code: everyone here, every thread the signed-in person may
 * see (whose it is, what they are in it, whether it is private), and who has which thread open.
 * Read from the backend's operations and kept current over the member's topic.
 *
 * A new thread is for everyone here unless its draft says private. A draft keeps its own
 * choice (`draftPrivate`): "Private" chosen in one draft is that draft's thread's alone, and the
 * next thread starts shared again. The launch hears a draft's choice once, when this tab sends
 * it (`sayDraftPlace`), from the page itself.
 */
import { isLostThread } from "../../../state/lostThreads";
import { useEffect, useSyncExternalStore } from "react";
import { thisPage } from "../../../page";
import { frame, inFrame } from "../../../frame";
import { callDoor } from "../../../lib/doCodeCalls";
import { CallError } from "@do-code/client/page";

/** Someone in the workspace, as the platform says them (`members()`). */
export type PeopleMember = { id: string; name: string; email: string };
export type PeopleViewer = {
  role: "owner" | "watcher" | null;
  inboxAt: number | null;
  pinnedAt: number | null;
  settledAt: number | null;
};
export type PeopleThread = {
  id: string;
  title: string;
  status: "idle" | "working" | "waiting" | "error";
  private: boolean;
  ownerId: string | null;
  ownerName?: string | null;
  settledAt: number | null;
  archivedAt: number | null;
  parentId: string | null;
  createdAt: number;
  updatedAt: number;
  viewer?: PeopleViewer;
  facts?: {
    latestRun?: { status: string } | null;
    pending?: { kind: string } | null;
    pullRequests?: { number: number; url?: string; state?: string }[];
  } | null;
};
export type PeoplePresence = { userId: string; threadId: string | null; typing: boolean };

export type PeopleState = {
  /** The first read is done. */
  ready: boolean;
  me: { id: string; name: string } | null;
  /** Whether the signed-in person is the owner here, as the platform said. */
  owner: boolean;
  members: PeopleMember[];
  threads: ReadonlyMap<string, PeopleThread>;
  presence: PeoplePresence[];
  /** By the id a draft's thread will have: whether that draft said private. */
  draftPrivate: ReadonlyMap<string, boolean>;
};

let state: PeopleState = {
  ready: false,
  me: null,
  owner: false,
  members: [],
  threads: new Map(),
  presence: [],
  draftPrivate: new Map(),
};
const listeners = new Set<() => void>();
const set = (patch: Partial<PeopleState>) => {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const peopleState = () => state;
/**
 * The people, kept current; reading them starts them. (The Inbox's rows read them on every page,
 * a page with no thread too: on "Page not found" their Shared and Private were once missing.)
 */
export function usePeople(): PeopleState {
  useEffect(() => void startPeople(), []);
  return useSyncExternalStore(subscribe, peopleState, peopleState);
}
/** What who sees what is decided by: the state less presence and drafts, which move often. */
export type PeopleRoster = Pick<PeopleState, "ready" | "me" | "threads">;

/** An operation of the backend by its old door (lib/doCodeCalls.ts), as the person. */
async function api<T>(path: string, init?: { method?: string; body?: string }): Promise<T> {
  return callDoor<T>(init?.method ?? "GET", path, {
    ...(init?.body === undefined ? {} : { body: JSON.parse(init.body) as unknown }),
  });
}
const post = <T>(path: string, body: unknown, method = "POST") =>
  api<T>(path, { method, body: JSON.stringify(body) });
const threadPath = (threadId: string) => `/api/v1/threads/${encodeURIComponent(threadId)}`;

const putThread = (thread: PeopleThread, keepViewer = false) => {
  const known = state.threads.get(thread.id);
  const threads = new Map(state.threads);
  threads.set(
    thread.id,
    keepViewer && known?.viewer
      ? { ...known, ...thread, viewer: known.viewer }
      : { ...known, ...thread },
  );
  set({ threads });
};
const dropThread = (threadId: string) => {
  if (!state.threads.has(threadId)) return;
  const threads = new Map(state.threads);
  threads.delete(threadId);
  set({ threads });
};

/** Read one thread again: after an event about one this tab has not heard of, or a change. */
export async function readThread(threadId: string): Promise<PeopleThread | undefined> {
  try {
    const thread = await api<PeopleThread>(threadPath(threadId));
    putThread(thread);
    return thread;
  } catch (error) {
    // Gone, or no longer theirs: not a backend that was not reached, which keeps what it had.
    if (error instanceof CallError && (error.status === 404 || error.status === 403)) {
      dropThread(threadId);
    }
    return undefined;
  }
}

type MemberEvent =
  | { type: "presence"; here: PeoplePresence[] }
  | { type: "thread"; thread: PeopleThread }
  | { type: "thread.viewer"; threadId: string; viewer: PeopleViewer }
  | { type: "thread.deleted"; threadId: string }
  | { type: "changed" | "live"; name: string }
  | { type: "event"; name: string; payload?: unknown };

/** Every thread the person may read, archived ones too. */
const listThreads = async () => {
  const lists = await Promise.all(
    ["", "&archived=true"].map((archived) =>
      api<{ threads: PeopleThread[] }>(`/api/v1/threads?scope=all${archived}`).catch(() => ({
        threads: [],
      })),
    ),
  );
  set({ threads: new Map(lists.flatMap((list) => list.threads).map((one) => [one.id, one])) });
};

/**
 * Hear the member's topic (thisPage().followMember). A tab does not say which thread it has
 * open: nothing carries a tab's word up to the backend but an operation, and presence is not one
 * yet (the port's platform-needs, "Who is subscribed to a key"). Followed for as long as the page
 * is open: dialled again, a little later each time, whenever the follow ends.
 */
function follow() {
  let firstListed!: () => void;
  /** The threads were read once: after they were first followed, or tried and not. */
  const listed = new Promise<void>((done) => (firstListed = done));
  let first = true;
  let delay = 500;
  const hear = (event: MemberEvent) => {
    if (event.type === "presence") {
      set({ presence: event.here });
    } else if (event.type === "thread") {
      putThread(event.thread, true);
      // The event is told to everyone, so it does not say what this person is in the thread.
      if (state.threads.get(event.thread.id)?.viewer === undefined)
        void readThread(event.thread.id);
    } else if (event.type === "thread.viewer") {
      const known = state.threads.get(event.threadId);
      // Lost here, and told they have no part in it now (they were taken out): not asked for.
      if (known === undefined && isLostThread(event.threadId) && event.viewer.role === null) return;
      if (known === undefined) void readThread(event.threadId);
      else putThread({ ...known, viewer: event.viewer });
    } else if (event.type === "thread.deleted") dropThread(event.threadId);
  };
  const again = () => {
    setTimeout(dial, delay);
    delay = Math.min(delay * 2, 15_000);
  };
  const dial = () => {
    void thisPage()
      .followMember({
        event: (event) => hear(event as unknown as MemberEvent),
        closed: again,
      })
      .then((stopping) => {
        // Read once following them, so nothing falls between the list and the events; the
        // first time also when they could not be followed (the threads are then as listed).
        const list = stopping !== undefined || first;
        first = false;
        if (list) void listThreads().then(firstListed);
        if (stopping === undefined) return again();
        delay = 500;
      });
  };
  dial();
  return listed;
}

/**
 * Everyone in the workspace now, from the platform (`members()`), which tells a page of no
 * change: read at start, and again as another's thread is opened (`refreshMembers`). Outside the frame
 * (a component's own test) nobody else is here.
 */
async function readMembers(): Promise<PeopleMember[]> {
  if (!inFrame()) return [];
  return (await frame().members()).map(({ id, name, email }) => ({ id, name, email }));
}

/** Read who is in the workspace again: as a thread someone else created is opened. */
export async function refreshMembers(): Promise<void> {
  if (!state.ready) return;
  try {
    set({ members: await readMembers() });
  } catch (error) {
    // Kept as read before; the platform's refusal is the page's own to say where it calls.
    console.warn("Could not read the workspace's members", error);
  }
}

let started: Promise<void> | undefined;
/** Read who this is and who is here, once, and follow the threads. */
export function startPeople(): Promise<void> {
  return (started ??= (async () => {
    try {
      // Who this is, the platform said as it opened the frame.
      const [me, members] = await Promise.all([thisPage().signedIn(), readMembers()]);
      const user = me === undefined ? null : { id: me.id, name: me.name };
      const owner = inFrame() && frame().me.role === "owner";
      await follow();
      set({ ready: true, me: user, owner, members });
    } catch {
      // Signed out, or the server is away: the app's own boot says so. Tried again on the next call.
      started = undefined;
    }
  })());
}

/** Whether a draft's thread will be private: its own choice, else shared. */
export const privateOfDraft = (people: PeopleState, draftThreadId: string): boolean =>
  people.draftPrivate.get(draftThreadId) ?? false;
/** The person chose in a draft: that draft's own, and nothing else's. */
export function setDraftPrivate(draftThreadId: string, hidden: boolean) {
  set({ draftPrivate: new Map(state.draftPrivate).set(draftThreadId, hidden) });
}

/**
 * Say whether a thread this tab is about to make is private, for the launch or command that
 * follows: kept by the page (`ThreadCommands.sayPlace`), so it cannot be lost or late. Returns
 * whether it was said (always, once the page can make commands).
 */
async function sayPlace(
  threadId: string,
  hidden: boolean,
  what: { messageId: string } | { command: true },
) {
  const commands = await thisPage().threadCommands();
  if (commands === undefined) return false;
  commands.sayPlace(threadId, what, hidden);
  return true;
}
/** This tab is about to launch a draft with this first message: what the draft shows. */
export const sayDraftPlace = (draftThreadId: string, messageId: string): Promise<boolean> =>
  sayPlace(draftThreadId, privateOfDraft(state, draftThreadId), { messageId });
/**
 * This tab is about to make a thread out of another by command (a plan carried out in a new
 * thread), under an id it has just made up: it is private where the thread it comes from is.
 */
export function sayPlaceOfSource(newThreadId: string, sourceThreadId: string): Promise<boolean> {
  return sayPlace(newThreadId, state.threads.get(sourceThreadId)?.private ?? false, {
    command: true,
  });
}

/**
 * What this person is told of a thread: everything of one they write in; of one they watch only
 * that a run is done, since nothing it waits for is theirs to give; of a teammate's thread that
 * is merely open for reading, nothing.
 */
export function notifiesOf(people: PeopleState, threadId: string): "all" | "completion" | "none" {
  if (accessOf(people, threadId) !== "read") return "all";
  return isWatching(people.threads.get(threadId)) ? "completion" : "none";
}

export async function watchThread(threadId: string, watching: boolean) {
  putThread(await post<PeopleThread>(`${threadPath(threadId)}/watch`, { watching }));
}
export async function setThreadPrivate(threadId: string, hidden: boolean) {
  putThread(await post<PeopleThread>(threadPath(threadId), { private: hidden }, "PATCH"));
}
/** What the signed-in person may do in a thread, as far as this tab knows. */
export type ThreadAccess = "unknown" | "write" | "read";
export function accessOf(people: PeopleRoster, threadId: string): ThreadAccess {
  const thread = people.ready ? people.threads.get(threadId) : undefined;
  // Only the person who created a thread writes in it; every other member who sees it reads.
  if (thread !== undefined) return owns(people, thread) ? "write" : "read";
  // Not listed (yet), or the list not read: one this tab made is theirs; of any other, nothing
  // is known, and nothing that writes is offered until it is.
  return madeHere.has(threadId) ? "write" : "unknown";
}

/**
 * Whether the page asks for what only a thread's creator is given (its repository's status, its
 * files, its terminal): once the thread is known to be theirs. Asked while whose it is is not
 * known yet, a reader's page is refused (422 in the console), as a reader's page is.
 */
export const asksAsCreator = (access: ThreadAccess): boolean => access === "write";

const madeHere = new Set<string>();
/** A thread this tab makes: its creator is the person here, before any list says so. */
export function madeInThisTab(threadId: string): void {
  madeHere.add(threadId);
}

/**
 * Whether the person may be told what only a thread's creator is (which computer it works on):
 * a thread listed as theirs. Not one missing from the list: that may be one just made, but also
 * one taken from them as they look at it (made private), whose creator is someone else.
 */
export function knownCreator(people: PeopleRoster, threadId: string): boolean {
  const thread = people.ready ? people.threads.get(threadId) : undefined;
  return thread !== undefined && owns(people, thread);
}

/** Whether the person created the thread, the one person who writes in it. */
export function owns(people: PeopleRoster, thread: PeopleThread): boolean {
  return thread.ownerId === people.me?.id || thread.viewer?.role === "owner";
}

/**
 * Whether the person chooses who sees the thread, shared or private: its creator, on a thread
 * no other thread started. A sub-thread has the audience of the thread at the top of its tree
 * (the backend refuses to change it there, 409).
 */
export function choosesAudience(people: PeopleRoster, thread: PeopleThread): boolean {
  return owns(people, thread) && thread.parentId === null;
}

/**
 * Whether the thread's creator is no longer a member here: it does not run, and nobody can
 * write in it. Known from who is here (`members()`), as read last.
 */
export function creatorGone(people: PeopleState, thread: PeopleThread | undefined): boolean {
  if (thread === undefined || thread.ownerId === null || people.members.length === 0) return false;
  return !people.members.some((member) => member.id === thread.ownerId);
}
export const isWatching = (thread: PeopleThread | undefined) =>
  thread?.viewer?.role === "watcher" ||
  (thread?.viewer?.role == null && (thread?.viewer?.inboxAt ?? null) !== null);

/** Who has a thread open now, the signed-in person left out. */
export function hereIn(people: PeopleState, thread: PeopleThread | undefined): PeopleMember[] {
  if (thread === undefined) return [];
  const seen = new Set<string>();
  const here: PeopleMember[] = [];
  for (const entry of people.presence) {
    if (entry.threadId !== thread.id || entry.userId === people.me?.id || seen.has(entry.userId))
      continue;
    seen.add(entry.userId);
    const member = people.members.find((candidate) => candidate.id === entry.userId);
    if (member !== undefined) here.push(member);
  }
  return here;
}
export const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("") || "?";
