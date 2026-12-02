/**
 * do-code: the people side of Do Code: the signed-in person's workspaces, every thread of their
 * teams that they may see (whose it is, what they are in it, whether it is private), and who has
 * which thread open. Read from the gateway's own API on this origin and kept current over each
 * team's workspace socket, which is also how this tab says which thread it is looking at.
 *
 * Someone with only a personal workspace makes two requests at boot and nothing more: no
 * socket, no list, and every control this feeds stays undrawn.
 *
 * `home` is the workspace the person is acting in: where a new draft's thread will live, and
 * the team the Team page shows. It is remembered per person on the server, and told to the
 * settings pages' picker (`followActiveWorkspace`), which starts from it. A draft keeps its own
 * choice from the moment it is drawn (`draftHomes`, this tab's alone), so a second tab changing
 * `home` moves no draft that is already on the screen. The server hears a draft's place once,
 * when this tab sends it (`sayDraftPlace`): the app keeps drafts in `localStorage`, so two tabs
 * can hold one draft under one thread id and show different places for it, and a place told
 * per draft would be the other tab's as often as this one's.
 */
import { tellPluginEvent } from "../pluginSignals";
import { useSyncExternalStore } from "react";
import { toastManager } from "~/toasts";
import { followActiveWorkspace } from "../workspaces";

export type PeopleMember = { id: string; name: string; email: string; role: string; image?: string | null };
export type PeopleWorkspace = {
  id: string;
  name: string;
  kind: "personal" | "team";
  role: string;
  members: PeopleMember[];
};
export type PeopleViewer = {
  role: "owner" | "collaborator" | "watcher" | null;
  inboxAt: number | null;
  pinnedAt: number | null;
  settledAt: number | null;
};
export type PeopleThread = {
  id: string;
  workspaceId: string;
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
export type NewThreadHome = { workspaceId: string | null; private: boolean };

export type PeopleState = {
  /** The first read is done. Until then nobody is known to be in a team. */
  ready: boolean;
  me: { id: string; name: string } | null;
  workspaces: PeopleWorkspace[];
  threads: ReadonlyMap<string, PeopleThread>;
  /** By workspace id. */
  presence: ReadonlyMap<string, PeoplePresence[]>;
  home: NewThreadHome;
  /** By the id a draft's thread will have: where that draft said it lives. */
  draftHomes: ReadonlyMap<string, NewThreadHome>;
  /** The sidebar's filter: "all", "personal", or a team's id. */
  filter: string;
};

const FILTER_KEY = "docode:sidebar-workspace";
const readFilter = (): string => {
  try {
    return window.localStorage.getItem(FILTER_KEY) ?? "all";
  } catch {
    return "all";
  }
};

let state: PeopleState = {
  ready: false,
  me: null,
  workspaces: [],
  threads: new Map(),
  presence: new Map(),
  home: { workspaceId: null, private: false },
  draftHomes: new Map(),
  filter: typeof window === "undefined" ? "all" : readFilter(),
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
export function usePeople(): PeopleState {
  return useSyncExternalStore(subscribe, peopleState, peopleState);
}
/** A person's picture, from the members of the workspaces this person is in; null for none. */
export function pictureOf(people: Pick<PeopleState, "workspaces">, userId: string): string | null {
  for (const workspace of people.workspaces) {
    const member = workspace.members.find((candidate) => candidate.id === userId);
    if (member?.image) return member.image;
  }
  return null;
}
export function usePictureOf(userId: string | null | undefined): string | null {
  const read = () => (userId ? pictureOf(state, userId) : null);
  return useSyncExternalStore(subscribe, read, read);
}
/** Read the workspaces and their people again: after a picture or a name changed. */
export async function refreshWorkspaces(): Promise<void> {
  if (!state.ready) return;
  const listed = await api<{ workspaces?: PeopleWorkspace[] }>("/api/v1/workspaces").catch(() => undefined);
  if (listed?.workspaces !== undefined) set({ workspaces: listed.workspaces });
}
/** What who sees what is decided by: the state less presence, homes and drafts, which move often. */
export type PeopleRoster = Pick<PeopleState, "ready" | "me" | "workspaces" | "threads" | "filter">;

export const teamsOf = (people: Pick<PeopleState, "workspaces">) =>
  people.workspaces.filter((workspace) => workspace.kind === "team");

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers: { accept: "application/json", ...(init?.body ? { "content-type": "application/json" } : {}) },
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
    throw new Error(body.error ?? body.message ?? `Do Code could not do that (status ${response.status}).`);
  }
  return (await response.json().catch(() => ({}))) as T;
}
const post = <T>(path: string, body: unknown, method = "POST") =>
  api<T>(path, { method, body: JSON.stringify(body) });
const threadPath = (threadId: string) => `/api/v1/threads/${encodeURIComponent(threadId)}`;

const putThread = (thread: PeopleThread, keepViewer = false) => {
  const known = state.threads.get(thread.id);
  const threads = new Map(state.threads);
  threads.set(thread.id, keepViewer && known?.viewer ? { ...known, ...thread, viewer: known.viewer } : { ...known, ...thread });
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
    if (teamIds.has(thread.workspaceId)) putThread(thread);
    return thread;
  } catch {
    dropThread(threadId);
    return undefined;
  }
}

type WorkspaceEvent =
  | { type: "presence"; here: PeoplePresence[] }
  | { type: "thread"; thread: PeopleThread }
  | { type: "thread.viewer"; threadId: string; viewer: PeopleViewer }
  | { type: "thread.deleted"; threadId: string }
  | { type: "changed" | "live"; name: string }
  | { type: "event"; name: string; payload?: unknown };

const teamIds = new Set<string>();
const sockets = new Map<string, { send(update: { threadId: string | null }): void; close(): void }>();
let viewing: string | null = null;

const listTeam = async (workspaceId: string) => {
  const query = `scope=workspace&workspaceId=${encodeURIComponent(workspaceId)}`;
  const lists = await Promise.all(
    ["", "&archived=true"].map((archived) =>
      api<{ threads: PeopleThread[] }>(`/api/v1/threads?${query}${archived}`).catch(() => ({ threads: [] })),
    ),
  );
  const listed = lists.flatMap((list) => list.threads);
  const threads = new Map([...state.threads].filter(([, thread]) => thread.workspaceId !== workspaceId));
  for (const thread of listed) threads.set(thread.id, thread);
  set({ threads });
};

const viewingIn = (workspaceId: string) => {
  const thread = viewing === null ? undefined : state.threads.get(viewing);
  return { threadId: thread?.workspaceId === workspaceId ? thread.id : null };
};

function join(workspaceId: string) {
  let closed = false;
  let socket: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let ping: ReturnType<typeof setInterval> | undefined;
  let delay = 500;
  const dial = () => {
    if (closed) return;
    const url = `${location.origin.replace(/^http/, "ws")}/api/v1/workspaces/${encodeURIComponent(workspaceId)}/socket`;
    const current = new WebSocket(url);
    socket = current;
    current.addEventListener("open", () => {
      delay = 500;
      // Whatever was missed while it was closed is in a fresh list.
      void listTeam(workspaceId).then(() => {
        if (current.readyState === WebSocket.OPEN) current.send(JSON.stringify(viewingIn(workspaceId)));
      });
      ping = setInterval(() => current.readyState === WebSocket.OPEN && current.send('{"t":"ping"}'), 25_000);
    });
    current.addEventListener("message", (message) => {
      if (typeof message.data !== "string") return;
      let event: WorkspaceEvent;
      try {
        event = JSON.parse(message.data) as WorkspaceEvent;
      } catch {
        return;
      }
      if (event.type === "presence") {
        set({ presence: new Map(state.presence).set(workspaceId, event.here) });
      } else if (event.type === "thread") {
        putThread(event.thread, true);
        // The event is told to everyone, so it does not say what this person is in the thread.
        if (state.threads.get(event.thread.id)?.viewer === undefined) void readThread(event.thread.id);
      } else if (event.type === "thread.viewer") {
        const known = state.threads.get(event.threadId);
        if (known === undefined) void readThread(event.threadId);
        else putThread({ ...known, viewer: event.viewer });
      } else if (event.type === "thread.deleted") dropThread(event.threadId);
      else if (event.type === "event") tellPluginEvent(workspaceId, event);
      // Its people changed: who is in it, a name, a picture.
      else if (event.type === "changed" && event.name === "workspaces.list") void refreshWorkspaces();
    });
    const ended = () => {
      if (socket !== current) return;
      socket = undefined;
      clearInterval(ping);
      if (closed) return;
      retry = setTimeout(dial, delay);
      delay = Math.min(delay * 2, 15_000);
    };
    current.addEventListener("close", ended);
    current.addEventListener("error", ended);
  };
  dial();
  return {
    send(update: { threadId: string | null }) {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(update));
    },
    close() {
      closed = true;
      clearTimeout(retry);
      clearInterval(ping);
      socket?.close();
    },
  };
}

let started: Promise<void> | undefined;
/** Read who this is and what they are in, once, and follow their teams. */
export function startPeople(): Promise<void> {
  return (started ??= (async () => {
    try {
      const [me, listed] = await Promise.all([
        api<{ id?: string; name?: string; user?: { id: string; name: string } }>("/api/v1/users/me"),
        api<{ workspaces?: PeopleWorkspace[] }>("/api/v1/workspaces"),
      ]);
      const user = me.user ?? (me.id === undefined ? null : { id: me.id, name: me.name ?? "" });
      const workspaces = listed.workspaces ?? [];
      const teams = workspaces.filter((workspace) => workspace.kind === "team");
      for (const team of teams) teamIds.add(team.id);
      let home = state.home;
      if (teams.length > 0) {
        const kept = await api<{ home: NewThreadHome }>("/api/v1/users/me/home").catch(() => undefined);
        if (kept !== undefined && (kept.home.workspaceId === null || teamIds.has(kept.home.workspaceId))) {
          home = kept.home;
        }
        followActiveWorkspace(home.workspaceId, true);
        await Promise.all(teams.map((team) => listTeam(team.id)));
        for (const team of teams) sockets.set(team.id, join(team.id));
      }
      set({ ready: true, me: user, workspaces, home });
    } catch {
      // Signed out, or the server is away: the app's own boot says so. Tried again on the next call.
      started = undefined;
    }
  })());
}

/** Say which thread this tab has open, to the thread's workspace; null for none. */
export function reportViewing(threadId: string | null) {
  viewing = threadId;
  for (const [workspaceId, socket] of sockets) socket.send(viewingIn(workspaceId));
}

const putHome = (path: string, home: NewThreadHome) => post(path, home, "PUT").catch(() => {});

/** The person now acts in this workspace: the default of drafts drawn from now on. */
export async function setHome(home: NewThreadHome) {
  set({ home });
  followActiveWorkspace(home.workspaceId);
  await putHome("/api/v1/users/me/home", home);
}
/** Where a draft's thread will live: its own choice once it has been drawn, else the default. */
export const homeOfDraft = (people: PeopleState, draftThreadId: string): NewThreadHome =>
  people.draftHomes.get(draftThreadId) ?? people.home;
/** A draft is on the screen: from now on it lives where it shows, whatever another tab chooses. */
export function pinDraftHome(draftThreadId: string) {
  if (!state.ready || state.draftHomes.has(draftThreadId) || teamsOf(state).length === 0) return;
  set({ draftHomes: new Map(state.draftHomes).set(draftThreadId, state.home) });
}
/** The person chose in a draft: that draft's own, and the default of the next ones. */
export async function setDraftHome(draftThreadId: string, home: NewThreadHome) {
  set({ draftHomes: new Map(state.draftHomes).set(draftThreadId, home) });
  await setHome(home);
}

/** How long a send waits to say where its thread lives, each of two tries. */
const SAY_PLACE_MS = 4_000;
/**
 * Say where a thread this tab is about to make lives, and wait for the answer, so the launch or
 * command that follows finds it. Nothing is asked for Personal, which is where a thread nobody
 * spoke for lives, nor of someone with no team. Never rejects, and returns within two tries: a
 * place that could not be said does not stop the send. The thread is then the person's own,
 * they are told so, and the caller is told `false`.
 */
async function sayPlace(threadId: string, home: NewThreadHome, what: { messageId: string } | { command: true }) {
  if (!state.ready || teamsOf(state).length === 0 || home.workspaceId === null) return true;
  const path = `${threadPath(threadId)}/destination`;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await api(path, {
        method: "PUT",
        body: JSON.stringify({ ...home, ...what }),
        signal: AbortSignal.timeout(SAY_PLACE_MS),
      });
      return true;
    } catch {
      // Tried once more; then the send goes on without it.
    }
  }
  const team = state.workspaces.find((workspace) => workspace.id === home.workspaceId);
  toastManager.add({
    type: "warning",
    title: "Started in your personal workspace",
    description: `Do Code could not be told that this thread lives in ${team?.name ?? "your team"}.`,
  });
  return false;
}
/** This tab is about to launch a draft with this first message: where the draft shows it lives. */
export const sayDraftPlace = (draftThreadId: string, messageId: string): Promise<boolean> =>
  sayPlace(draftThreadId, homeOfDraft(state, draftThreadId), { messageId });
/**
 * This tab is about to make a thread out of another by command (a plan carried out in a new
 * thread), under an id it has just made up: it lives where the thread it comes from does. A
 * thread no team lists is the person's own.
 */
export function sayPlaceOfSource(newThreadId: string, sourceThreadId: string): Promise<boolean> {
  const source = state.threads.get(sourceThreadId);
  const home = source === undefined ? { workspaceId: null, private: false } : { workspaceId: source.workspaceId, private: source.private };
  return sayPlace(newThreadId, home, { command: true });
}

export function setSidebarFilter(filter: string) {
  try {
    window.localStorage.setItem(FILTER_KEY, filter);
  } catch {
    // Private mode: the filter lasts for the page.
  }
  set({ filter });
}
/** The filter as it applies now: a team the person has left filters nothing. */
export const sidebarFilterOf = (people: Pick<PeopleState, "workspaces" | "filter">): string =>
  people.filter === "personal" || teamsOf(people).some((team) => team.id === people.filter) ? people.filter : "all";
/**
 * Whether the sidebar lists a thread of the shell. Not a teammate's thread that is in the
 * shell only because it is open here, and not one outside the workspace the filter names. A
 * thread no team lists is the person's own, in their personal workspace; a child thread is
 * wherever its parent is, as far as the teams' lists say.
 */
export function inSidebar(people: PeopleRoster, threadId: string): boolean {
  if (!people.ready || people.me === null) return true;
  let thread = people.threads.get(threadId);
  for (let hops = 0; thread !== undefined && thread.parentId !== null && hops < 8; hops += 1) {
    const parent = people.threads.get(thread.parentId);
    if (parent === undefined) break;
    thread = parent;
  }
  if (thread !== undefined && thread.ownerId !== people.me.id && thread.parentId === null && (thread.viewer?.inboxAt ?? null) === null) {
    return false;
  }
  const filter = sidebarFilterOf(people);
  if (filter === "all") return true;
  return filter === "personal" ? thread === undefined : thread?.workspaceId === filter;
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
export type Collaborator = { userId: string; name: string; role: "owner" | "collaborator" };
export const listCollaborators = (threadId: string) =>
  api<{ people: Collaborator[] }>(`${threadPath(threadId)}/collaborators`).then((answer) => answer.people);
export const addCollaborator = (threadId: string, userId: string) =>
  post(`${threadPath(threadId)}/collaborators`, { userId });
export const removeCollaborator = (threadId: string, userId: string) =>
  api(`${threadPath(threadId)}/collaborators/${encodeURIComponent(userId)}`, { method: "DELETE" });

/** What the signed-in person may do in a thread, as far as this tab knows. */
export type ThreadAccess = "unknown" | "write" | "read";
export function accessOf(people: PeopleRoster, threadId: string): ThreadAccess {
  if (!people.ready) return "unknown";
  const thread = people.threads.get(threadId);
  // A thread no team of theirs lists is in their personal workspace: their own.
  if (thread === undefined) return "write";
  const role = thread.viewer?.role ?? null;
  if (thread.ownerId === people.me?.id || role === "owner" || role === "collaborator") return "write";
  return "read";
}
export const isWatching = (thread: PeopleThread | undefined) =>
  thread?.viewer?.role === "watcher" || (thread?.viewer?.role == null && (thread?.viewer?.inboxAt ?? null) !== null);

/** Who has a thread open now, the signed-in person left out. */
export function hereIn(people: PeopleState, thread: PeopleThread | undefined): PeopleMember[] {
  if (thread === undefined) return [];
  const members = people.workspaces.find((workspace) => workspace.id === thread.workspaceId)?.members ?? [];
  const seen = new Set<string>();
  const here: PeopleMember[] = [];
  for (const entry of people.presence.get(thread.workspaceId) ?? []) {
    if (entry.threadId !== thread.id || entry.userId === people.me?.id || seen.has(entry.userId)) continue;
    seen.add(entry.userId);
    const member = members.find((candidate) => candidate.id === entry.userId);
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
