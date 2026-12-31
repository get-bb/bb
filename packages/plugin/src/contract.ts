import type {
  StandardSchemaV1,
  StandardSchemaV1InferInput as In,
  StandardSchemaV1InferOutput as Out,
} from "@get-bb/plugin-sdk";
import type { Observable } from "@get-bb/plugin-sdk/internal/graph-types";
import type { Snapshot } from "@get-bb/plugin-sdk/internal/plain-names";
import { createPart } from "./runtime.js";

export type { Observable, Snapshot };
export type Schema<I = unknown, O = I> = StandardSchemaV1<I, O>;
export type Runtime = "server" | "app" | "host";

/** Tells an implementation who is calling. The signal ends when that plugin stops. */
export interface Caller {
  /** The calling plugin's id, or "bb" for a call from bb's app, CLI or agents. */
  readonly plugin: string;
  readonly signal: AbortSignal;
}

/** One call. The signal also ends when the caller gives up on this call. */
export interface Call extends Caller {
  /**
   * The person this call is for. Null when a plugin works on its own, or when the
   * agent of a thread where several people write made the call.
   */
  readonly user: string | null;
  /** The thread whose agent made this call, if an agent did. */
  readonly thread: string | null;
}

/** What someone may do in a place. Each one includes the ones before it. */
export type AccessRole = "viewer" | "editor" | "admin";
/**
 * Who else may use a member, when several people use one bb. Without it, only
 * the owner of the bb can.
 *
 * - `"everyone"`: each person who uses this bb. Use it for something that is no
 *   secret, or when your code checks with `ctx.people.require`.
 * - `"own"`: something that each person has for themselves. Your code keeps it by
 *   the ID of `ctx.people.me()`. An event goes to the person you work for when
 *   you emit it.
 * - `{ thread: "editor" }`: whoever has that role on the thread. bb takes its ID
 *   from the input's `threadId` or `threadIds`, or else from the member's `id` or
 *   its `keys`. The same goes for `projectId`, `environmentId` and `hostId`.
 */
export type AccessRule =
  | "everyone"
  | "own"
  | { readonly thread: AccessRole }
  | { readonly project: AccessRole }
  | { readonly environment: AccessRole }
  | { readonly machine: AccessRole };

interface CallOptions {
  readonly id?: Schema;
  readonly input?: Schema;
  readonly output?: Schema;
  readonly description?: string;
  readonly access?: AccessRule;
  /** Keep answering an RPC method that this plugin published on V1. */
  readonly alias?: string | Alias;
}
export interface Alias {
  readonly method: string;
  /** The V1 input field that holds the id. A member with an `id` needs this. */
  readonly id?: string;
  /** Other plugins find this method by name, not by plugin id. */
  readonly discoverable?: boolean;
}
export type Method<D extends CallOptions = CallOptions> = D & {
  readonly kind: "method";
};
export type State<D extends CallOptions = CallOptions> = D & {
  readonly kind: "state";
};
export interface Event<S extends Schema = Schema> {
  readonly kind: "event";
  readonly payload: S;
}
export interface Hook<I extends Schema = Schema, O extends Schema = Schema> {
  readonly kind: "hook";
  readonly input: I;
  readonly output: O;
}
/** A hook whose listeners wrap the ones after them, and what the owner does last. */
export interface WaterfallHook<
  I extends Schema = Schema,
  O extends Schema = Schema,
> extends Hook<I, O> {
  readonly waterfall: true;
}
export interface Slot<Props extends object = object> {
  readonly kind: "slot";
  readonly alias?: string;
  readonly types?: (props: Props) => void;
}
/** What Settings calls a part of a plugin's UI that other plugins can replace. */
export interface ReplaceablePart {
  readonly title: string;
  readonly description?: string;
}
/** A slot that shows one plugin at a time, or the owner's own part. */
export interface ReplaceableSlot<
  Props extends object = object,
> extends Slot<Props> {
  readonly replaceable: ReplaceablePart;
}
/** A slot whose entries carry data, such as a label, for the owner to read. */
export interface DataSlot<
  Props extends object = object,
  Data extends object = object,
> extends Slot<Props> {
  readonly carriesData: true;
  readonly dataTypes?: (data: Data) => void;
}
export interface Local<T = unknown> {
  readonly kind: "local";
  readonly type?: T;
}
export interface SharedComponent<Props extends object = object> {
  readonly kind: "component";
  readonly props?: (props: Props) => void;
}
export interface ReactHook<Fn = unknown> {
  readonly kind: "reactHook";
  readonly fn?: Fn;
}
/** The components and hooks of a service, which a plugin uses straight from the contract. */
export type Parts<M> = {
  readonly [
    K in keyof M as M[K] extends SharedComponent<infer _P> | ReactHook<infer _F>
      ? K
      : never
  ]: M[K] extends SharedComponent<infer P>
    ? import("react").FunctionComponent<P>
    : M[K] extends ReactHook<infer F>
      ? F
      : never;
};
/** Core members. bb's own boundary validates them, so the contract carries types only. */
export interface NativeEvent<Fn extends Handler = Handler, Options = unknown> {
  readonly kind: "event";
  readonly native: true;
  readonly fn?: Fn;
  readonly options?: Options;
}
export interface NativeHook<Fn extends Handler = Handler, Options = unknown> {
  readonly kind: "hook";
  readonly native: true;
  readonly fn?: Fn;
  readonly options?: Options;
}
type Handler = (...args: never[]) => unknown;

export type Member =
  | { readonly kind: "method" }
  | { readonly kind: "state" }
  | { readonly kind: "event" }
  | { readonly kind: "hook" }
  | { readonly kind: "slot" }
  | { readonly kind: "local" }
  | { readonly kind: "component" }
  | { readonly kind: "reactHook" };
export type Members = Readonly<Record<string, Member>>;

export interface Service<
  Id extends string = string,
  M extends Members = Members,
  On extends Runtime = Runtime,
> {
  readonly id: Id;
  readonly on: On;
  readonly version?: string;
  readonly members: M;
}

/** Do something. Every caller gets a promise of the output. */
export function method<
  const D extends CallOptions & {
    /**
     * Only for a machine service: call again if the connection drops before the
     * answer arrives. Use it for reads and for work that is safe to do twice.
     */
    readonly retryable?: boolean;
  } = {},
>(options?: D): Method<D> {
  return Object.freeze({ ...options, kind: "method" }) as Method<D>;
}

/** A value that callers can read once or follow. The provider calls `refresh` when it changes. */
export function state<
  O extends Schema<any, Record<string, unknown>>,
  P extends Schema<any, { keys: string[] }>,
>(
  options: Omit<CallOptions, "id" | "input" | "output"> & {
    readonly id?: undefined;
    readonly input: P;
    readonly output: O;
    /**
     * For a value that takes `{ keys }` and returns a record by key. It names each
     * entry for `refreshTags`, as `tags` does for a whole value, and lets callers
     * cache, follow and refresh one key at a time.
     */
    readonly keyTags: (key: string) => readonly string[];
  },
): State<{
  readonly output: O;
  readonly input: P;
  readonly keyTags: (key: string) => readonly string[];
}>;
export function state<
  O extends Schema,
  I extends Schema = never,
  P extends Schema = never,
>(
  options: Omit<CallOptions, "id" | "input" | "output"> & {
    readonly id?: I;
    readonly input?: P;
    readonly output: O;
    /**
     * Names for what this value was read from. `refreshTags` refreshes every value
     * that has one of the names, such as each list that contains a changed task.
     */
    readonly tags?: (value: {
      readonly id: Out<I>;
      readonly input: Out<P>;
      readonly output: Out<O>;
    }) => readonly string[];
  },
): State<
  { readonly output: O } & ([I] extends [never] ? {} : { readonly id: I }) &
    ([P] extends [never] ? {} : { readonly input: P })
>;
export function state(options: object): State {
  return Object.freeze({ ...options, kind: "state" });
}

/** Something happened. Only the provider can emit it. */
export function event<S extends Schema>(
  payload: S,
  options?: {
    /** Whose app hears it. The place comes from the payload. */
    readonly access?: AccessRule;
    /** The V1 realtime channel that this event is also sent on, for old clients. */
    readonly alias?: string;
  },
): Event<S> {
  return Object.freeze({ ...options, kind: "event", payload });
}

interface HookOptions<I extends Schema, O extends Schema> {
  readonly input: I;
  readonly output: O;
  readonly description?: string;
}
/**
 * Ask listeners before acting. The provider decides how their answers count. With
 * `waterfall`, each listener also gets `next`: it can change what comes back from
 * it, or answer without it.
 */
export function hook<I extends Schema, O extends Schema>(
  options: HookOptions<I, O> & { readonly waterfall: true },
): WaterfallHook<I, O>;
export function hook<I extends Schema, O extends Schema>(
  options: HookOptions<I, O>,
): Hook<I, O>;
export function hook<I extends Schema, O extends Schema>(
  options: HookOptions<I, O>,
): Hook<I, O> {
  return Object.freeze({ ...options, kind: "hook" });
}

interface SlotOptions {
  /** The name that this slot had before, which stays its name for plugins that use it. */
  readonly alias?: string;
}
/**
 * A place in this plugin's UI that other plugins can add to. With `replaceable`,
 * it is a part that another plugin can draw instead. The person picks which one is
 * shown, and yours comes back when the other one crashes or is turned off.
 */
export function slot<Props extends object = {}>(
  options: SlotOptions & { readonly replaceable: ReplaceablePart },
): ReplaceableSlot<Props>;
export function slot<Props extends object = {}>(
  options?: SlotOptions,
): Slot<Props>;
export function slot(
  options: SlotOptions & { readonly replaceable?: ReplaceablePart } = {},
): Slot {
  const { replaceable } = options;
  if (replaceable !== undefined && !replaceable.title?.trim())
    throw new TypeError("A replaceable slot needs a title to show in Settings");
  return Object.freeze({ ...options, kind: "slot" });
}

/** An in-process call. It is never validated, and never crosses the network. */
export function local<T>(): Local<T> {
  return Object.freeze({ kind: "local" });
}

/**
 * A component that other plugins can draw: `<TasksView.TaskChip taskId={id} />`.
 * It runs as your plugin, with your services and styles, and when it crashes the
 * rest of their screen stays. What they pass in it, such as `children`, still runs
 * as theirs. Pass elements, or a component to draw, but not a function that returns
 * elements. The name starts with a capital letter.
 */
export function component<Props extends object = {}>(): SharedComponent<Props> {
  return Object.freeze({ kind: "component" });
}
/**
 * A React hook that other plugins can call: `TasksView.useTask(id)`. It runs as
 * your plugin, so it can use your services. The name starts with `use`.
 */
export function reactHook<
  Fn extends (...args: never[]) => unknown,
>(): ReactHook<Fn> {
  return Object.freeze({ kind: "reactHook" });
}
const partNames = { component: /^[A-Z]/, reactHook: /^use[A-Z]/ };

const accessRoles: readonly unknown[] = ["viewer", "editor", "admin"];
const accessPlaces = ["thread", "project", "environment", "machine"];
function isAccess(value: unknown): value is AccessRule {
  if (value === "everyone" || value === "own") return true;
  if (value === null || typeof value !== "object") return false;
  const [place, ...others] = Object.entries(value);
  return (
    place !== undefined &&
    !others.length &&
    accessPlaces.includes(place[0]) &&
    accessRoles.includes(place[1])
  );
}

const idPattern = /^[a-z0-9]+(?:-+[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)?$/;
const memberPattern = /^[a-zA-Z][a-zA-Z0-9_]*$/;
const versionPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;

interface Described {
  /** What the service is for. `bb plugin services` and RPC discovery show it. */
  readonly description?: string;
  /**
   * The version of this contract, as "MAJOR.MINOR". It is separate from the
   * version of your package. Raise the second number when you add to the contract,
   * and the first when a plugin written for the old one would break. A plugin
   * waits while the provider's version does not fit the one it was built with.
   * Defaults to "1.0".
   */
  readonly version?: string;
}
/**
 * Name a contract. The id is the owning plugin's id, or that id with a suffix:
 * `tasks`, `tasks/view`. Export the result so other plugins can import it.
 */
export function defineService<const Id extends string, const M extends Members>(
  id: Id,
  members: M,
  options?: Described,
): Service<Id, M, "server"> & Parts<M>;
export function defineService<
  const Id extends string,
  const M extends Members,
  const On extends Runtime,
>(
  id: Id,
  members: M,
  options: Described & { readonly on: On },
): Service<Id, M, On> & Parts<M>;
export function defineService(
  id: string,
  members: Members,
  options?: Described & { readonly on?: Runtime },
): Service {
  if (typeof id !== "string" || !idPattern.test(id))
    throw new TypeError(
      `Invalid service id "${id}". Use a plugin id, or a plugin id and a suffix such as "tasks/view".`,
    );
  const on = options?.on ?? "server";
  const names = Object.keys(members);
  if (!names.length) throw new TypeError(`Service "${id}" has no members`);
  for (const name of names) {
    if (
      !memberPattern.test(name) ||
      name === "then" ||
      name in Object.prototype
    )
      throw new TypeError(`Invalid member name "${id}.${name}"`);
    const member = members[name]!;
    if (member.kind === "slot" && on !== "app")
      throw new TypeError(
        `"${id}.${name}" is a slot, so the service needs { on: "app" }`,
      );
    const isPart = member.kind === "component" || member.kind === "reactHook";
    if (isPart && on !== "app")
      throw new TypeError(
        `"${id}.${name}" is part of the UI, so the service needs { on: "app" }`,
      );
    if (isPart && !partNames[member.kind].test(name))
      throw new TypeError(
        member.kind === "component"
          ? `The component "${id}.${name}" needs a name that starts with a capital letter`
          : `The hook "${id}.${name}" needs a name that starts with "use", such as "useTask"`,
      );
    if (
      on === "app" &&
      !isPart &&
      member.kind !== "slot" &&
      member.kind !== "local"
    )
      throw new TypeError(
        `"${id}.${name}" cannot run in the app. An app service has slots, components, hooks and local members.`,
      );
    const { retryable, keyTags } = member as {
      readonly retryable?: boolean;
      readonly keyTags?: unknown;
    };
    if (retryable !== undefined && on !== "host")
      throw new TypeError(
        `"${id}.${name}" is retryable, so the service needs { on: "host" }`,
      );
    if (keyTags !== undefined) {
      const { id: takesId, input } = member as CallOptions;
      if (member.kind !== "state" || takesId || !input)
        throw new TypeError(
          `"${id}.${name}" has keyTags, so it must be a state whose only input is { keys }`,
        );
    }
    if (on === "host" && name === "exited")
      throw new TypeError(
        `"${id}.exited" is reserved: bb emits it when a worker dies`,
      );
    if (on === "host" && member.kind !== "method" && member.kind !== "event")
      throw new TypeError(
        `"${id}.${name}" cannot run on a machine. A host service has methods and events.`,
      );
    const { alias, id: takesId, access } = member as CallOptions;
    if (access !== undefined) {
      if (on !== "server")
        throw new TypeError(
          `"${id}.${name}" has access, so the service has to run on the server`,
        );
      if (!isAccess(access))
        throw new TypeError(
          `"${id}.${name}" needs access "everyone", "own" or one place and a role, such as { thread: "editor" }`,
        );
    }
    if (alias === undefined || member.kind === "slot") continue;
    if ((takesId !== undefined) !== (typeof alias === "object" && !!alias.id))
      throw new TypeError(
        `"${id}.${name}" needs an alias id exactly when it has an id`,
      );
  }
  const { description } = options ?? {};
  const version = options?.version ?? "1.0";
  if (typeof version !== "string" || !versionPattern.test(version))
    throw new TypeError(
      `Service "${id}" has the version "${version}". Use two numbers, such as "1.0".`,
    );
  if (description !== undefined && !description.trim())
    throw new TypeError(`Service "${id}" has an empty description`);
  const parts = names.filter((name) => members[name]!.kind in partNames);
  const service: Service = Object.freeze({
    ...Object.fromEntries(
      parts.map((name) => [name, createPart(() => service, name)]),
    ),
    id,
    on,
    version,
    members: Object.freeze({ ...members }),
    ...(description === undefined ? {} : { description }),
  });
  return service;
}

// ---- What callers see -------------------------------------------------------

type OptionalIfUndefined<T> = undefined extends T ? [value?: T] : [value: T];
type IdIn<M> = M extends { readonly id: infer S extends Schema }
  ? [id: In<S>]
  : [];
type InputIn<M> = M extends { readonly input: infer S extends Schema }
  ? OptionalIfUndefined<In<S>>
  : [];
type IdOut<M> = M extends { readonly id: infer S extends Schema }
  ? [id: Out<S>]
  : [];
type InputOut<M> = M extends { readonly input: infer S extends Schema }
  ? [input: Out<S>]
  : [];
type Result<M> = M extends { readonly output: infer S extends Schema }
  ? Out<S>
  : void;
type Answer<M> = M extends { readonly output: infer S extends Schema }
  ? In<S>
  : void;
export interface RequestOptions {
  readonly signal?: AbortSignal;
}
export interface HostRequestOptions extends RequestOptions {
  /**
   * How long the machine may take, in milliseconds: 30 seconds unless you say
   * otherwise, and 30 minutes at most.
   */
  readonly timeoutMs?: number;
}

/** Await it to read once, or pass it to `useObserve` to follow it. */
export interface Live<T> extends PromiseLike<T>, Observable<Snapshot<T>> {}

type CallMember<M, On, R> = On extends "host"
  ? R extends "host"
    ? never
    : (
        hostId: string,
        ...args: [
          ...IdIn<M>,
          ...InputIn<M>,
          options?: R extends "app" ? RequestOptions : HostRequestOptions,
        ]
      ) => Promise<Result<M>>
  : (
      ...args: [...IdIn<M>, ...InputIn<M>, options?: RequestOptions]
    ) => Promise<Result<M>>;
/** Add during `apply`. bb removes the entry when the plugin stops. */
export interface SlotClient<Props extends object> {
  add(entry: {
    id: string;
    order?: number;
    component: import("react").ComponentType<Props>;
  }): void;
}
/** Add during `apply`. The owner reads `data` without drawing the component. */
export interface DataSlotClient<Props extends object, Data extends object> {
  add(entry: {
    id: string;
    order?: number;
    /** Plain values only. Put anything that runs in the component. */
    data: Data;
    component: import("react").ComponentType<Props>;
  }): void;
}
/** Offer another view for a part. The person picks which one is shown. */
export interface ReplaceableSlotClient<Props extends object> {
  add(entry: {
    id: string;
    /** The name of this view in Settings. */
    title: string;
    description?: string;
    /** Render `Original` to keep the owner's part inside yours. */
    component: import("react").ComponentType<ReplacementProps<Props>>;
  }): void;
}
export type ReplacementProps<Props extends object> = Props & {
  readonly Original: import("react").ComponentType;
};
type ClientMember<M, On, R> = M extends { readonly kind: "method" }
  ? CallMember<M, On, R>
  : M extends { readonly kind: "state" }
    ? (...args: [...IdIn<M>, ...InputIn<M>]) => Live<Result<M>>
    : M extends DataSlot<infer P, infer D>
      ? DataSlotClient<P, D>
      : M extends Slot<infer P>
        ? M extends NativeSlot<infer Add>
          ? { add: Add }
          : M extends { readonly replaceable: ReplaceablePart }
            ? ReplaceableSlotClient<P>
            : SlotClient<P>
        : M extends Local<infer T>
          ? R extends On
            ? T
            : never
          : never;
/** A core slot whose `add` has its own type. */
export interface NativeSlot<Add> extends Slot<never> {
  readonly native: true;
  readonly add?: Add;
}

/** Core services show the app a different view from the one on the server. */
export interface AppView<A> {
  readonly app?: A;
}

/** What a plugin receives on `ctx` for a service that it injects. */
export type Client<S, R extends Runtime = "server"> =
  S extends AppView<infer A>
    ? R extends "app"
      ? A
      : MemberClients<S, R>
    : MemberClients<S, R>;
type MemberClients<S, R> =
  S extends Service<string, infer M, infer On>
    ? {
        readonly [
          K in keyof M as M[K] extends { readonly kind: "event" | "hook" }
            ? never
            : [ClientMember<M[K], On, R>] extends [never]
              ? never
              : K
        ]: ClientMember<M[K], On, R>;
      }
    : never;

// ---- What providers write ---------------------------------------------------

type Maybe<T> = T | Promise<T>;
type HostScope<On> = On extends "host" ? import("./host.js").HostCall : Call;
type Answers<M, On> = (
  ...args: [...IdOut<M>, ...InputOut<M>, call: HostScope<On>]
) => Maybe<Answer<M>>;
/** A state that needs work, such as polling, only while somebody follows it. */
export interface WatchedState<M> {
  read: Answers<M, "server">;
  /**
   * bb reads a value again once its watch runs, so that a change just before it
   * is not missed. Set `false` when that second read costs more than it is worth.
   */
  initialRefresh?: boolean;
  /**
   * Starts with the first follower of a value. Clean up when the signal ends, or
   * return a cleanup. A state with `keyTags` starts it once for each key.
   */
  watch(
    ...args: [
      ...(M extends { readonly keyTags: unknown }
        ? [key: string]
        : [...IdOut<M>, ...InputOut<M>]),
      scope: { readonly signal: AbortSignal; refresh(): void },
    ]
  ): void | (() => void);
}
type ImplementationMember<M, On> = M extends { readonly kind: "method" }
  ? Answers<M, On>
  : M extends { readonly kind: "state" }
    ? Answers<M, On> | WatchedState<M>
    : M extends Local<infer T>
      ? T
      : M extends SharedComponent<infer P>
        ? import("react").ComponentType<P>
        : M extends ReactHook<infer F>
          ? F
          : never;
export type Implementation<S> =
  S extends Service<string, infer M, infer On>
    ? {
        [
          K in keyof M as M[K] extends {
            readonly kind: "event" | "hook" | "slot";
          }
            ? never
            : K
        ]: ImplementationMember<M[K], On>;
      }
    : never;

type MembersOf<S> = S extends Service<string, infer M> ? M : never;
type Named<S, Kind extends string> = {
  [K in keyof MembersOf<S>]: MembersOf<S>[K] extends { readonly kind: Kind }
    ? K
    : never;
}[keyof MembersOf<S>] &
  string;
type HookName<S, Waterfall extends boolean> = {
  [K in Named<S, "hook">]: MembersOf<S>[K] extends { readonly waterfall: true }
    ? Waterfall extends true
      ? K
      : never
    : Waterfall extends true
      ? never
      : K;
}[Named<S, "hook">];
type PayloadIn<M> =
  M extends Event<infer P>
    ? In<P>
    : M extends NativeEvent<infer F>
      ? Parameters<F>[0]
      : never;
type HookIn<M> =
  M extends NativeHook<infer F>
    ? Parameters<F>[0]
    : M extends Hook<infer I>
      ? In<I>
      : never;
type HookOut<M> =
  M extends NativeHook<infer F>
    ? Awaited<ReturnType<F>>
    : M extends Hook<Schema, infer O>
      ? Out<O>
      : never;

type HookAnswer<M> = M extends Hook<Schema, infer O> ? In<O> : never;

/** One plugin's answer to a hook. */
export interface HookListener<I, O> {
  (input: I): Promise<O>;
  readonly plugin: string;
}

/** The provider's side of a service: emit events, ask hooks and mark state as changed. */
export interface Provided<S> {
  emit<K extends Named<S, "event">>(
    event: K,
    ...payload: undefined extends PayloadIn<MembersOf<S>[K]>
      ? [payload?: PayloadIn<MembersOf<S>[K]>]
      : [payload: PayloadIn<MembersOf<S>[K]>]
  ): Promise<void>;
  /** Ask one plugin after another, in install order. The first answer that is not null or undefined counts, and the rest are not asked. */
  serial<K extends HookName<S, false>>(
    name: K,
    input: HookIn<MembersOf<S>[K]>,
  ): Promise<NonNullable<HookOut<MembersOf<S>[K]>> | undefined>;
  /** Ask every plugin at once, and get the answers in install order. When some fail, it fails after all of them are done. */
  parallel<K extends HookName<S, false>>(
    name: K,
    input: HookIn<MembersOf<S>[K]>,
  ): Promise<HookOut<MembersOf<S>[K]>[]>;
  /** Let each listener wrap the next one, the first to be installed outermost. `last` is what you do yourself. */
  waterfall<K extends HookName<S, true>>(
    name: K,
    input: HookIn<MembersOf<S>[K]>,
    last: () => Maybe<HookAnswer<MembersOf<S>[K]>>,
  ): Promise<HookOut<MembersOf<S>[K]>>;
  /** Listeners in install order, each with its plugin. Use it when you need to know who answers, or to go on after one fails. */
  listeners<K extends HookName<S, false>>(
    name: K,
  ): readonly HookListener<HookIn<MembersOf<S>[K]>, HookOut<MembersOf<S>[K]>>[];
  /**
   * Tell followers to read again: one value when you pass its id and input, all
   * values under an id when you pass only the id, and otherwise every value.
   */
  refresh<K extends Named<S, "state">>(
    name: K,
    ...at: Partial<[...IdIn<MembersOf<S>[K]>, ...InputIn<MembersOf<S>[K]>]>
  ): void;
  /** Refresh every value of this service whose `tags` include one of these. */
  refreshTags(tags: readonly string[]): void;
}

// ---- Events and hooks on ctx.on ---------------------------------------------

type ServiceEvents<S> =
  S extends Service<infer Id, infer M>
    ? {
        [
          K in keyof M & string as M[K] extends {
            readonly kind: "event" | "hook";
          }
            ? `${Id}/${K}`
            : never
        ]: { member: M[K]; on: S["on"] };
      } & (S["on"] extends "host"
        ? {
            /** The worker on this machine died. bb starts a new one on the next call. */
            [K in `${Id}/exited`]: {
              member: NativeEvent<
                (from: { readonly hostId: string }) => Maybe<void>
              >;
              on: "server";
            };
          }
        : unknown)
    : never;
type Union<T> = (T extends unknown ? (value: T) => void : never) extends (
  value: infer R,
) => void
  ? R
  : never;
export type EventTable<D extends readonly Service[]> = Union<
  D[number] extends infer S
    ? S extends Service
      ? ServiceEvents<S>
      : never
    : never
>;
type HandlerFor<E> = E extends { member: infer M; on: infer On }
  ? M extends NativeEvent<infer F> | NativeHook<infer F>
    ? M extends { readonly native: true }
      ? F
      : never
    : M extends Event<infer P>
      ? On extends "host"
        ? (payload: Out<P>, from: { readonly hostId: string }) => Maybe<void>
        : (payload: Out<P>) => Maybe<void>
      : M extends WaterfallHook<infer I, infer O>
        ? (input: Out<I>, next: () => Promise<Out<O>>) => Maybe<In<O>>
        : M extends Hook<infer I, infer O>
          ? (input: Out<I>) => Maybe<In<O>>
          : never
  : never;
type ListenOptions<E> = E extends { member: { readonly options?: infer O } }
  ? unknown extends O
    ? [options?: RequestOptions]
    : object extends O
      ? [options?: O & RequestOptions]
      : [options: O & RequestOptions]
  : [options?: RequestOptions];
type Listen<Table> = <K extends keyof Table & string>(
  name: K,
  handler: HandlerFor<Table[K]>,
  ...options: ListenOptions<Table[K]>
) => () => void;
export type On<D extends readonly Service[]> = Listen<EventTable<D>>;
type FromPlugins<Table> = {
  [
    K in keyof Table as Table[K] extends { member: { readonly native: true } }
      ? never
      : Table[K] extends { member: { readonly kind: "event" } }
        ? K
        : never
  ]: Table[K];
};
/** The events of plugins. bb's own events, and every hook, are only for a server entry. */
export type OnInApp<D extends readonly Service[]> = Listen<
  FromPlugins<EventTable<D>>
>;

// ---- ctx --------------------------------------------------------------------

type Camel<S extends string> = S extends `${infer A}-${infer B}`
  ? B extends `-${infer C}`
    ? Camel<`${A}-${C}`>
    : `${A}${Capitalize<Camel<B>>}`
  : S;
/** The name on `ctx`: `tasks/view` becomes `tasksView`, `keep-awake` becomes `keepAwake`. */
export type ContextKey<Id extends string> = Id extends `${infer A}/${infer B}`
  ? `${Camel<A>}${Capitalize<Camel<B>>}`
  : Camel<Id>;
export function contextKey(id: string): string {
  return id.replace(/[-/]+(.)/g, (_, letter: string) => letter.toUpperCase());
}
export type Injected<D extends readonly Service[], R extends Runtime> = {
  readonly [S in D[number] as ContextKey<S["id"]>]: Client<S, R>;
};
export type Cleanup = () => void | Promise<void>;
