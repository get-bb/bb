/**
 * app-kit for a page drawn with React: the session from `connect()` once for the whole tree, and
 * a few thin hooks over it (docs/app-page.md).
 *
 *   const bb = await connect()
 *   const hello = bb.api<HelloApi>("app.bb.hello")      // once, outside the components
 *   createRoot(root).render(<SessionProvider session={bb}><App /></SessionProvider>)
 *
 *   const { data, error, loading, reload } = useCall(hello, "greeting", {})
 *   const members = useMembers().data ?? []
 *   const count = useLive(hello, "counter", undefined, () => hello.call("count", {}),
 *     (now, event) => ({ value: Math.max(now.value, event.value) }))
 *
 * A client (`bb.api(...)`) is made once, not in a render: the hooks start again when it is a
 * new one. Changes are plain calls (`await hello.call("greet", ...)`) in a handler.
 */
import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type {
  Api,
  EventOf,
  InputOf,
  OperationName,
  OutputOf,
  TopicName,
} from "./api.ts";
import type {
  BackendState,
  Client,
  ConnectionState,
  Me,
  Session,
  Theme,
} from "./frontend.ts";

const SessionContext = createContext<Session | undefined>(undefined);

/** Makes the session (`await connect()`) the tree's. */
export function SessionProvider({
  session,
  children,
}: {
  readonly session: Session;
  readonly children?: ReactNode;
}) {
  return createElement(SessionContext.Provider, { value: session }, children);
}

/** The session: who is signed in (`me`), the app, the workspace it was opened in, its clients. */
export const useSession = (): Session => {
  const session = useContext(SessionContext);
  if (session === undefined)
    throw new Error("useSession needs a SessionProvider around it.");
  return session;
};

/** The shell's light or dark, for @bb-box/ui's `UiProvider`; it changes as the shell does. */
export const useTheme = (): Theme => {
  const session = useSession();
  return useSyncExternalStore(
    (changed) => session.onTheme(changed),
    () => session.theme,
  );
};

/** What a `follow` function (called at once, then on each change) says now. */
const useFollowed = <T>(
  follow: (listener: (value: T) => void) => () => void,
  first: T,
) => {
  const [value, setValue] = useState(first);
  useEffect(() => follow(setValue), [follow]);
  return value;
};

/** The frame's link to the platform: connecting, live, reconnecting, signed-out. */
export const useConnection = (): ConnectionState =>
  useFollowed(useSession().onState, "live");

/** Whether the backend that serves `client`'s API is running now. */
export const useBackend = <A extends Api>(client: Client<A>): BackendState =>
  useFollowed(client.onBackend, "running");

/** What a hook reads: its data once there, the error that stopped it, and whether it is coming. */
export interface Read<T> {
  readonly data: T | undefined;
  readonly error: Error | undefined;
  readonly loading: boolean;
}

const asError = (failure: unknown) =>
  failure instanceof Error ? failure : new Error(String(failure));

/** One call's answer, asked again when its input changes (compared as JSON), or on `reload`. */
export function useCall<A extends Api, K extends OperationName<A>>(
  client: Client<A>,
  operation: K,
  input: InputOf<A, K>,
): Read<OutputOf<A, K>> & { readonly reload: () => void } {
  const asked = JSON.stringify(input);
  const [read, setRead] = useState<Read<OutputOf<A, K>>>({
    data: undefined,
    error: undefined,
    loading: true,
  });
  const [times, setTimes] = useState(0);
  useEffect(() => {
    let current = true;
    setRead((before) => ({ ...before, loading: true }));
    client.call(operation, JSON.parse(asked) as InputOf<A, K>).then(
      (data) => current && setRead({ data, error: undefined, loading: false }),
      (failure: unknown) =>
        current &&
        setRead((before) => ({
          ...before,
          error: asError(failure),
          loading: false,
        })),
    );
    return () => {
      current = false;
    };
  }, [client, operation, asked, times]);
  const reload = useCallback(() => setTimes((n) => n + 1), []);
  return { ...read, reload };
}

/**
 * Everyone in the workspace (`bb.members()`: docs/protocol/4-frames.md, "The members"), read when
 * first used and again when the frame has the focus back or is shown again, since a frame is not
 * told when the list changes. A failed read keeps what the last one gave, beside its `error`.
 */
export function useMembers(): Read<Me[]> & { readonly reload: () => void } {
  const session = useSession();
  const [read, setRead] = useState<Read<Me[]>>({
    data: undefined,
    error: undefined,
    loading: true,
  });
  const [times, setTimes] = useState(0);
  const reload = useCallback(() => setTimes((n) => n + 1), []);
  useEffect(() => {
    const shown = () => {
      if (document.visibilityState === "visible") reload();
    };
    window.addEventListener("focus", reload);
    document.addEventListener("visibilitychange", shown);
    return () => {
      window.removeEventListener("focus", reload);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [reload]);
  useEffect(() => {
    let current = true;
    setRead((before) => ({ ...before, loading: true }));
    session.members().then(
      (data) => current && setRead({ data, error: undefined, loading: false }),
      (failure: unknown) =>
        current &&
        setRead((before) => ({
          ...before,
          error: asError(failure),
          loading: false,
        })),
    );
    return () => {
      current = false;
    };
  }, [session, times]);
  return { ...read, reload };
}

/**
 * A state a topic keeps up to date. It subscribes first, then `read`s, so nothing between the
 * two is missed: each event changes the state through `apply` (one that came during a read is
 * applied to what the read gave). When events were missed (`onGone`: a restart, a frame away too
 * long), it reads again. A refusal for good is its `error`.
 */
export function useLive<A extends Api, T extends TopicName<A>, S>(
  client: Client<A>,
  topic: T,
  key: string | undefined,
  read: () => Promise<S>,
  apply: (state: S, event: EventOf<A, T>) => S,
): Read<S> {
  const [state, setState] = useState<Read<S>>({
    data: undefined,
    error: undefined,
    loading: true,
  });
  const reader = useRef(read);
  reader.current = read;
  const applier = useRef(apply);
  applier.current = apply;
  useEffect(() => {
    let current = true;
    let reads = 0;
    /** The events that came while a read was on its way; none while no read is. */
    let meanwhile: Array<EventOf<A, T>> | undefined;
    let stop: (() => void) | undefined;
    const load = () => {
      const mine = ++reads;
      meanwhile = [];
      reader.current().then(
        (data) => {
          if (!current || mine !== reads) return;
          const queued = meanwhile ?? [];
          meanwhile = undefined;
          const now = queued.reduce(
            (state, event) => applier.current(state, event),
            data,
          );
          setState({ data: now, error: undefined, loading: false });
        },
        (failure: unknown) => {
          if (!current || mine !== reads) return;
          meanwhile = undefined;
          setState((before) => ({
            ...before,
            error: asError(failure),
            loading: false,
          }));
        },
      );
    };
    const onEvent = (event: EventOf<A, T>) => {
      if (!current) return;
      if (meanwhile !== undefined) return void meanwhile.push(event);
      setState((before) =>
        before.data === undefined
          ? before
          : { ...before, data: applier.current(before.data, event) },
      );
    };
    client
      .subscribe(topic, key, onEvent, {
        onGone: load,
        onRefused: (error) =>
          current && setState((before) => ({ ...before, error })),
      })
      .then(
        (unsubscribe) => {
          if (!current) return unsubscribe();
          stop = unsubscribe;
          load();
        },
        (failure: unknown) =>
          current &&
          setState({
            data: undefined,
            error: asError(failure),
            loading: false,
          }),
      );
    return () => {
      current = false;
      stop?.();
    };
  }, [client, topic, key]);
  return state;
}
