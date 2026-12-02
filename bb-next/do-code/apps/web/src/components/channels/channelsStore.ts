/**
 * do-code: a team's places as the page keeps them (`@do-code/client`'s `createChannels`, one store
 * a team for the life of the page: page.ts), read by the Channels side through React hooks. Every
 * team's store is made once the person's teams are known, so the rail's count and the notices
 * hear all of them; each shares its workspace's socket with the sidebar's rows.
 */
import type {
  Channels,
  ChannelsState,
  ChannelThreadView,
  ChannelView,
  Followed,
} from "@do-code/client/channels";
import type { Mentionable, ThreadChannel } from "@do-code/protocol";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { thisPage } from "../../page";
import { startPeople, teamsOf, usePeople, type PeopleWorkspace } from "../docode/people/store";
import { otherIn, railCountOf } from "./channels.logic";
import { placeLabelOf } from "./session.logic";

let stores: ReadonlyMap<string, Channels> = new Map();
const asked = new Set<string>();
const listeners = new Set<() => void>();
const subscribeStores = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const readStores = () => stores;

function ensureStore(workspaceId: string) {
  if (asked.has(workspaceId) || typeof window === "undefined") return;
  asked.add(workspaceId);
  void thisPage()
    .channels(workspaceId)
    .then(
      (store) => {
        if (store === undefined) return void asked.delete(workspaceId);
        stores = new Map(stores).set(workspaceId, store);
        for (const listener of [...listeners]) listener();
      },
      () => void asked.delete(workspaceId),
    );
}

/** The person's teams, and each one's store once it is made. */
export function useTeamStores(): {
  readonly ready: boolean;
  readonly teams: readonly PeopleWorkspace[];
  readonly stores: ReadonlyMap<string, Channels>;
} {
  const people = usePeople();
  useEffect(() => void startPeople(), []);
  const teams = useMemo(() => teamsOf(people), [people]);
  useEffect(() => {
    for (const team of teams) ensureStore(team.id);
  }, [teams]);
  const all = useSyncExternalStore(subscribeStores, readStores, readStores);
  return { ready: people.ready, teams, stores: all };
}

const LAST_TEAM_KEY = "do-code:channels-team";
const readLastTeam = () => {
  try {
    return window.localStorage.getItem(LAST_TEAM_KEY);
  } catch {
    return null;
  }
};
/** Remember the team last looked at, for the rail's Channels to open on. */
export function rememberTeam(workspaceId: string) {
  try {
    window.localStorage.setItem(LAST_TEAM_KEY, workspaceId);
  } catch {
    // Private mode: the team is chosen again next time.
  }
}

/**
 * The team whose places are shown: the one in the address, else the last looked at, else the
 * team new sessions go to, else the first. Null for someone in no team.
 */
export function useChannelsTeam(fromAddress?: string): {
  readonly ready: boolean;
  readonly team: PeopleWorkspace | null;
  readonly teams: readonly PeopleWorkspace[];
  readonly store: Channels | undefined;
} {
  const { ready, teams, stores: all } = useTeamStores();
  const people = usePeople();
  const pick =
    [fromAddress, readLastTeam(), people.home.workspaceId]
      .map((id) => teams.find((team) => team.id === id))
      .find((team) => team !== undefined) ??
    teams[0] ??
    null;
  return { ready, team: pick, teams, store: pick === null ? undefined : all.get(pick.id) };
}

const EMPTY: ChannelsState = {
  channels: new Map(),
  counts: new Map(),
  sessions: new Map(),
  status: "empty",
};
const NOTHING = () => () => {};

export function useChannelsState(store: Channels | undefined): ChannelsState {
  return useSyncExternalStore(
    store?.subscribe ?? NOTHING,
    () => store?.state() ?? EMPTY,
    () => store?.state() ?? EMPTY,
  );
}

/** The rail's count: what waits in every team's direct messages, and the mentions. */
export function useChannelsRailCount(): number {
  const { teams, stores: all } = useTeamStores();
  const mine = useMemo(
    () => teams.flatMap((team) => (all.has(team.id) ? [all.get(team.id)!] : [])),
    [teams, all],
  );
  const subscribe = useMemo(
    () => (listener: () => void) => {
      const stops = mine.map((store) => store.subscribe(listener));
      return () => {
        for (const stop of stops) stop();
      };
    },
    [mine],
  );
  const count = () =>
    mine.reduce((sum, store) => {
      const state = store.state();
      return sum + railCountOf(state.channels, state.counts);
    }, 0);
  return useSyncExternalStore(subscribe, count, count);
}

/** Follow something of a store's while drawn: opened again when `key` changes, closed after. */
function useFollowed<State, Kept extends Followed<State>>(
  key: string,
  open: () => Kept | undefined,
): { state: State | undefined; followed: Kept | undefined } {
  const [held, setHeld] = useState<{ key: string; followed: Kept; state: State }>();
  const opener = useRef(open);
  useEffect(() => {
    opener.current = open;
  });
  useEffect(() => {
    const followed = opener.current();
    if (followed === undefined) return;
    setHeld({ key, followed, state: followed.state() });
    const stop = followed.subscribe(() => setHeld({ key, followed, state: followed.state() }));
    return () => {
      stop();
      followed.close();
    };
  }, [key]);
  const current = held?.key === key ? held : undefined;
  return { state: current?.state, followed: current?.followed };
}

export function useChannelView(store: Channels | undefined, channelId: string) {
  const { state, followed } = useFollowed<ChannelView, ReturnType<Channels["channel"]>>(
    store === undefined ? "" : `${store.workspaceId}:${channelId}`,
    () => store?.channel(channelId),
  );
  return { view: state, loadOlder: followed?.loadOlder };
}

export function useChannelThread(
  store: Channels | undefined,
  channelId: string,
  rootId: string | undefined,
): ChannelThreadView | undefined {
  return useFollowed<ChannelThreadView, ReturnType<Channels["thread"]>>(
    store === undefined || rootId === undefined
      ? ""
      : `${store.workspaceId}:${channelId}:${rootId}`,
    () => (rootId === undefined ? undefined : store?.thread(channelId, rootId)),
  ).state;
}

/** The team's people, as a message mentions them and as faces and names are drawn. */
export function teamPeople(team: PeopleWorkspace | null): {
  readonly people: readonly Mentionable[];
  readonly nameOf: (userId: string) => string;
} {
  const people = (team?.members ?? []).map((member) => ({
    id: member.id,
    name: member.name,
    email: member.email,
  }));
  const names = new Map(
    people.map((person) => [person.id, person.name || person.email || "Someone"]),
  );
  return { people, nameOf: (userId) => names.get(userId) ?? "Someone" };
}

/**
 * Where a session lives, as its inbox row and its header say it: `# name` for a channel, the
 * other person for a direct message (from the team's store, once it knows the place), null for a
 * solo session.
 */
export function usePlaceLabel(
  workspaceId: string | undefined,
  channel: ThreadChannel | undefined,
): string | null {
  const { teams, stores: all } = useTeamStores();
  const store = workspaceId === undefined ? undefined : all.get(workspaceId);
  const state = useChannelsState(channel?.kind === "direct" ? store : undefined);
  if (channel === undefined) return null;
  if (channel.kind !== "direct" || store === undefined) return placeLabelOf(channel, undefined);
  const place = state.channels.get(channel.id);
  const team = teams.find((one) => one.id === workspaceId) ?? null;
  const other = place === undefined ? undefined : otherIn(place, store.me);
  return placeLabelOf(channel, other === undefined ? undefined : teamPeople(team).nameOf(other));
}
