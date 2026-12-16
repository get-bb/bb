import type { Observation } from "./observations.js";
import type { Service, Local, Runtime, Slot } from "./contract.js";
import type { Input, Output, Schema } from "./schema.js";
import type { RefreshPath } from "./refresh.js";

type MaybePromise<T> = T | Promise<T>;
type Members<S extends Service> = S["members"];
type Keys<S extends Service, Kind extends string> = {
  [K in keyof Members<S> & string]: Members<S>[K]["kind"] extends Kind
    ? K
    : never;
}[keyof Members<S> & string];

type Value<T, Provider extends boolean> = T extends Schema
  ? Provider extends true
    ? Output<T>
    : Input<T>
  : never;
type Args<T, Provider extends boolean> = [
  ...(T extends { id: infer Id } ? [id: Value<Id, Provider>] : []),
  ...(T extends { input: infer In } ? [input: Value<In, Provider>] : []),
];

type Result<T, Provider extends boolean> = T extends {
  output: infer Out extends Schema;
}
  ? Provider extends true
    ? MaybePromise<Input<Out>>
    : Promise<Output<Out>>
  : never;

export interface Caller {
  readonly pluginId: string;
  readonly signal: AbortSignal;
}

export interface UserCaller {
  readonly userId: string;
  readonly pluginId?: never;
  readonly signal: AbortSignal;
}
type Principal<T, Receiver> = T extends { user: true }
  ? Receiver | UserCaller
  : Receiver;

export type Implementation<S extends Service> = ServiceImplementation<
  S,
  Caller
>;
export type ServiceImplementation<S extends Service, Receiver> = {
  [K in Keys<S, "method" | "state" | "local">]: Members<S>[K] extends Local<
    infer F
  >
    ? F
    : (
        this: Principal<Members<S>[K], Receiver>,
        ...args: Args<Members<S>[K], true>
      ) => Result<Members<S>[K], true>;
} & ThisType<Receiver>;

type Target<S extends Service, Here extends Runtime> = Here extends "server"
  ? S["runtime"] extends "host"
    ? [hostId: string]
    : []
  : [];

export interface MachineCallOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

type Options<S extends Service, Here extends Runtime> = Here extends "server"
  ? S["runtime"] extends "host"
    ? [options?: MachineCallOptions]
    : []
  : [];

export type ServiceClient<
  S extends Service,
  Here extends Runtime = S["runtime"],
> = {
  readonly [
    K in Keys<
      S,
      "method" | "state" | (Here extends S["runtime"] ? "local" : never)
    >
  ]: Members<S>[K] extends Local<infer F>
    ? F
    : (
        ...args: [
          ...Target<S, Here>,
          ...Args<Members<S>[K], false>,
          ...Options<S, Here>,
        ]
      ) => Here extends "app"
        ? Members<S>[K] extends {
            kind: "state";
            output: infer Out extends Schema;
          }
          ? Observation<Output<Out>>
          : Result<Members<S>[K], false>
        : Result<Members<S>[K], false>;
};

export type SlotProps<S extends Service, K extends Keys<S, "slot">> =
  Members<S>[K] extends Slot<infer Props> ? Props : never;

type Listener<T> = T extends { kind: "event" }
  ? (...args: Args<T, true>) => MaybePromise<void>
  : (...args: Args<T, true>) => Result<T, true>;
type MachineListener<T> = T extends {
  kind: "event";
  input: infer Payload extends Schema;
}
  ? (event: { hostId: string; payload: Output<Payload> }) => MaybePromise<void>
  : never;
export type Listeners<S extends Service, Decisions extends boolean = true> = {
  [
    K in Keys<
      S,
      "event" | (Decisions extends true ? "hook" : never)
    > as `${S["id"]}/${K}`
  ]: S["runtime"] extends "host"
    ? K extends "exited"
      ? Listener<Members<S>[K]>
      : MachineListener<Members<S>[K]>
    : Listener<Members<S>[K]>;
};
type Demand<S extends Service> = S["runtime"] extends "server"
  ? {
      whileObserved<K extends Keys<S, "state">>(
        name: K,
        start: (
          ...args: [...Args<Members<S>[K], true>, signal: AbortSignal]
        ) => void | Promise<void>,
      ): void;
    }
  : {};
export type Provider<S extends Service> = Demand<S> & {
  refresh(path: RefreshPath<S>): void;
  emit<K extends Keys<S, "event">>(
    key: K,
    ...args: Args<Members<S>[K], false>
  ): Promise<void>;
  listeners<K extends Keys<S, "hook">>(
    key: K,
  ): ReadonlyArray<
    ((...args: Args<Members<S>[K], false>) => Result<Members<S>[K], false>) & {
      readonly pluginId: string;
    }
  >;
};
