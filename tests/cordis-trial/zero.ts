import type {
  StandardSchemaV1 as Schema,
  StandardSchemaV1InferOutput as Out,
} from "@get-bb/plugin-sdk";

export interface Cell<T> {
  get(): T;
  subscribe(listener: () => void): () => void;
}
export interface Source<T> extends Cell<T> {
  set(next: T): Promise<void>;
}
export interface Signal<T> {
  listen(listener: (value: T) => void): () => void;
}
export interface Emitter<T> extends Signal<T> {
  emit(value: T): void;
}

function emitter<T>(): Emitter<T> {
  const listeners = new Set<(value: T) => void>();
  return {
    listen(listener) {
      const own = (value: T) => listener(value);
      listeners.add(own);
      return () => void listeners.delete(own);
    },
    emit(value) {
      for (const listener of [...listeners])
        if (listeners.has(listener)) listener(value);
    },
  };
}
export const signal = emitter;

export function cell<T>(
  initial: T,
  save?: (next: T) => Promise<void>,
): Source<T> {
  let value = initial;
  const changed = emitter<void>();
  return {
    get: () => value,
    subscribe: changed.listen,
    async set(next) {
      if (Object.is(next, value)) return;
      await save?.(next);
      value = next;
      changed.emit();
    },
  };
}

type Values<C extends readonly Cell<unknown>[]> = {
  [K in keyof C]: C[K] extends Cell<infer T> ? T : never;
};
export function derive<const C extends readonly Cell<unknown>[], T>(
  inputs: C,
  compute: (...values: Values<C>) => T,
): Cell<T> {
  let last: { values: unknown[]; result: T } | undefined;
  return {
    get() {
      const values = inputs.map((input) => input.get());
      if (
        !last ||
        values.some((value, i) => !Object.is(value, last!.values[i]))
      )
        last = { values, result: compute(...(values as Values<C>)) };
      return last.result;
    },
    subscribe(listener) {
      const stops = inputs.map((input) => input.subscribe(listener));
      return () => stops.forEach((stop) => stop());
    },
  };
}
const isCell = (value: unknown): value is Cell<unknown> =>
  typeof value === "object" &&
  value !== null &&
  "get" in value &&
  "subscribe" in value;

type State<S extends Schema> = { kind: "state"; schema: S };
type Call<I extends Schema, O extends Schema> = {
  kind: "call";
  input: I;
  output: O;
};
type Happened<S extends Schema> = { kind: "event"; schema: S };
type Member = State<Schema> | Call<Schema, Schema> | Happened<Schema>;
type Contract = Readonly<Record<string, Member>>;
type Client<C extends Contract> = {
  readonly [K in keyof C]: C[K] extends State<infer S>
    ? Cell<Out<S>>
    : C[K] extends Call<infer I, infer O>
      ? (input: Out<I>) => Promise<Out<O>>
      : C[K] extends Happened<infer S>
        ? Signal<Out<S>>
        : never;
};
type Implementation<C extends Contract> = {
  readonly [K in keyof C]: C[K] extends Call<infer I, infer O>
    ? (input: Out<I>) => Out<O> | Promise<Out<O>>
    : Client<C>[K];
};
export const state = <S extends Schema>(schema: S): State<S> => ({
  kind: "state",
  schema,
});
export const call = <I extends Schema, O extends Schema>(
  input: I,
  output: O,
): Call<I, O> => ({ kind: "call", input, output });
export const event = <S extends Schema>(schema: S): Happened<S> => ({
  kind: "event",
  schema,
});

export interface Service<T, I = T> {
  readonly id: string;
  readonly one: true;
  readonly contract?: Contract;
  readonly types?: [T, I];
}
export interface Point<T> {
  readonly id: string;
  readonly one: false;
  readonly types?: T;
}
export function service<C extends Contract>(
  id: string,
  contract: C,
): Service<Client<C>, Implementation<C>>;
export function service<T extends object>(id: string): Service<T>;
export function service(id: string, contract?: Contract): Service<unknown> {
  return { id, one: true, contract };
}
export const point = <T>(id: string): Point<T> => ({ id, one: false });

type Token = Service<unknown> | Point<unknown>;
type Needs = Readonly<Record<string, Token>>;
type Given<N extends Needs> = {
  readonly [K in keyof N]: N[K] extends Service<infer T, infer _>
    ? T
    : N[K] extends Point<infer T>
      ? Cell<readonly T[]>
      : never;
};
type Cleanup = () => void | Promise<void>;
type Setup<N extends Needs> = (
  given: Given<N>,
  scope: Scope,
) => void | Promise<void>;

export interface Scope {
  readonly signal: AbortSignal;
  provide<T, I>(target: Service<T, I>, value: NoInfer<I>): void;
  provide<T>(target: Point<T>, value: NoInfer<T> | Cell<NoInfer<T>>): void;
  on<T>(
    source: Cell<T> | Signal<T>,
    listener: (value: T) => void | Promise<void>,
  ): void;
  effect(setup: () => Cleanup): void;
  with<const N extends Needs>(needs: N, setup: Setup<N>): void;
  each<T, I>(
    target: Service<T, I>,
    setup: (value: T, scope: Scope, at: string) => void | Promise<void>,
  ): void;
}
export interface Plugin {
  readonly needs: Needs;
  readonly setup: Setup<Needs>;
}
export const plugin = <const N extends Needs>(
  needs: N,
  setup: Setup<N>,
): Plugin => ({ needs, setup: setup as unknown as Setup<Needs> });

interface Entry {
  readonly target: Token;
  readonly value: unknown;
  readonly at: string;
  readonly owner: string;
  readonly life: AbortSignal;
}
const HERE = "";

export async function check(schema: Schema, value: unknown) {
  const result = await schema["~standard"].validate(value);
  if (result.issues)
    throw TypeError(result.issues.map((issue) => issue.message).join("; "));
  return result.value;
}

function guard(entry: Entry, consumer: AbortSignal) {
  const { contract } = entry.target as Service<object>;
  if (!contract) return entry.value;
  const value = entry.value as Record<string, unknown>;
  const live = () => {
    consumer.throwIfAborted();
    entry.life.throwIfAborted();
  };
  return Object.fromEntries(
    Object.entries(contract).map(([name, member]) => {
      if (member.kind !== "call") return [name, value[name]];
      const run = value[name] as (input: unknown) => unknown;
      return [
        name,
        async (input: unknown) => {
          live();
          const result = await run(await check(member.input, input));
          live();
          return check(member.output, result);
        },
      ];
    }),
  );
}

interface Options {
  report?(owner: string, error: unknown): void;
  retry?: { min: number; max: number };
}
interface Binding {
  readonly entries: readonly Entry[];
  given(scope: AbortSignal): unknown[];
}

export function createKernel(options: Options = {}) {
  const { min, max } = options.retry ?? { min: 1_000, max: 30_000 };
  const report =
    options.report ??
    ((owner: string, error: unknown) => console.error(owner, error));
  const entries = new Set<Entry>();
  const changed = emitter<void>();
  const loaded = new Map<string, ReturnType<typeof supervise>>();
  const grants = new Map<string, ReadonlySet<string>>();

  const matching = (target: Token) =>
    [...entries].filter((entry) => entry.target.id === target.id);
  const here = (target: Token) =>
    matching(target).find((entry) => entry.at === HERE);

  function swap(remove: Iterable<Entry>, add: readonly Entry[]) {
    const old = new Set(remove);
    for (const entry of add)
      for (const other of matching(entry.target))
        if (entry.target.one && other.at === entry.at && !old.has(other))
          throw Error(`${entry.target.id} is provided by ${other.owner}`);
    for (const entry of old) entries.delete(entry);
    for (const entry of add) entries.add(entry);
    changed.emit();
  }

  function allow(owner: string, target: Token) {
    const granted = grants.get(owner);
    if (granted && target.id.startsWith("bb:") && !granted.has(target.id))
      throw Error(`${owner} was not granted ${target.id}`);
  }

  function list<T>(target: Point<T>): Cell<readonly T[]> {
    let last: { parts: unknown[]; values: readonly T[] } | undefined;
    return {
      get() {
        const parts = matching(target).map(({ value }) =>
          isCell(value) ? value.get() : value,
        );
        if (
          !last ||
          parts.length !== last.parts.length ||
          parts.some((part, i) => !Object.is(part, last!.parts[i]))
        )
          last = { parts, values: parts as T[] };
        return last.values;
      },
      subscribe(listener) {
        const inner = new Map<Entry, () => void>();
        const follow = () => {
          const now = new Set(matching(target));
          for (const [entry, stop] of inner)
            if (!now.has(entry)) {
              stop();
              inner.delete(entry);
            }
          for (const entry of now)
            if (!inner.has(entry) && isCell(entry.value))
              inner.set(entry, entry.value.subscribe(listener));
        };
        follow();
        let before = this.get();
        const stop = changed.listen(() => {
          follow();
          const next = this.get();
          if (next === before) return;
          before = next;
          listener();
        });
        return () => {
          stop();
          for (const end of inner.values()) end();
        };
      },
    };
  }

  function resolve(needs: Needs): Binding | undefined {
    const found: Entry[] = [];
    const makers: ((signal: AbortSignal) => unknown)[] = [];
    for (const target of Object.values(needs)) {
      if (!target.one) {
        makers.push(() => list(target));
        continue;
      }
      const entry = here(target);
      if (!entry) return undefined;
      found.push(entry);
      makers.push((consumer) => guard(entry, consumer));
    }
    return {
      entries: found,
      given: (consumer) => {
        const values = makers.map((make) => make(consumer));
        return [
          Object.fromEntries(Object.keys(needs).map((k, i) => [k, values[i]])),
        ];
      },
    };
  }

  function open(
    owner: string,
    parent: AbortSignal,
    fail: (e: unknown) => void,
  ) {
    const controller = new AbortController();
    const life = AbortSignal.any([parent, controller.signal]);
    const cleanups: Cleanup[] = [];
    const provided: Entry[] = [];
    const children: (() => () => Promise<void>)[] = [];
    let committed = false;
    let closing: Promise<void> | undefined;

    const child = (start: () => () => Promise<void>) => {
      if (committed) cleanups.push(start());
      else children.push(start);
    };
    const scope: Scope = {
      signal: life,
      provide(target: Token, value: unknown) {
        life.throwIfAborted();
        allow(owner, target);
        const entry = { target, value, owner, at: HERE, life };
        if (committed) swap([], [entry]);
        provided.push(entry);
      },
      on<T>(source: Cell<T> | Signal<T>, listener: (value: T) => unknown) {
        life.throwIfAborted();
        const run = (value: T) => {
          if (life.aborted) return;
          void (async () => listener(value))().catch(fail);
        };
        if (isCell(source)) {
          cleanups.push(source.subscribe(() => run(source.get() as T)));
          run(source.get() as T);
        } else cleanups.push((source as Signal<T>).listen(run));
      },
      effect(setup) {
        life.throwIfAborted();
        cleanups.push(setup());
      },
      with(needs, setup) {
        for (const target of Object.values(needs)) allow(owner, target);
        child(() => {
          const runner = supervise(
            owner,
            life,
            () => resolve(needs),
            (args, inner) => setup(args[0] as never, inner),
          );
          return runner.stop;
        });
      },
      each(target, setup) {
        allow(owner, target);
        child(() => follow(owner, life, target, setup as never));
      },
    };
    async function close() {
      controller.abort();
      if (provided.some((entry) => entries.has(entry))) swap(provided, []);
      const errors: unknown[] = [];
      for (const cleanup of cleanups.splice(0).reverse()) {
        try {
          await cleanup();
        } catch (error) {
          errors.push(error);
        }
      }
      for (const error of errors) report(owner, error);
    }
    return {
      scope,
      life,
      provided,
      commit(replacing: readonly Entry[] = []) {
        swap(replacing, provided);
        committed = true;
        for (const start of children.splice(0)) cleanups.push(start());
      },
      close: () => (closing ??= close()),
    };
  }

  function follow(
    owner: string,
    life: AbortSignal,
    target: Service<unknown>,
    setup: (value: unknown, scope: Scope, at: string) => void | Promise<void>,
  ) {
    const active = new Map<Entry, () => Promise<void>>();
    const refresh = () => {
      const now = new Set(matching(target));
      for (const [entry, stop] of active)
        if (!now.has(entry)) {
          active.delete(entry);
          void stop();
        }
      for (const entry of now)
        if (!active.has(entry))
          active.set(
            entry,
            supervise(
              owner,
              life,
              () => ({
                entries: [entry],
                given: (consumer) => [guard(entry, consumer)],
              }),
              (args, scope) => setup(args[0], scope, entry.at),
            ).stop,
          );
    };
    const off = changed.listen(refresh);
    refresh();
    return async () => {
      off();
      await Promise.all([...active.values()].map((stop) => stop()));
    };
  }

  function supervise(
    owner: string,
    parent: AbortSignal,
    find: () => Binding | undefined,
    setup: (args: unknown[], scope: Scope) => void | Promise<void>,
    onFailure?: (error: unknown) => void,
  ) {
    let body = setup;
    let current:
      | { binding: Binding; opened: ReturnType<typeof open>; ready: boolean }
      | undefined;
    let closing = Promise.resolve();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = min;
    let stopped = false;
    let broken = false;

    const same = (a: Binding, b: Binding) =>
      a.entries.length === b.entries.length &&
      a.entries.every((entry, i) => entry === b.entries[i]);
    function end() {
      clearTimeout(timer);
      timer = undefined;
      const old = current;
      current = undefined;
      if (old) {
        const done = old.opened.close();
        closing = closing.then(() => done);
      }
    }
    function failed(run: typeof current, error: unknown) {
      if (stopped || current !== run) return;
      report(owner, error);
      if (onFailure && run?.ready) return;
      end();
      if (onFailure) {
        broken = true;
        return onFailure(error);
      }
      timer = setTimeout(() => {
        timer = undefined;
        sync();
      }, delay);
      delay = Math.min(delay * 2, max);
    }
    async function begin() {
      await closing;
      if (stopped || current || timer) return;
      const next = find();
      if (!next) return;
      const run = {
        binding: next,
        opened: open(owner, parent, (error) => failed(run, error)),
        ready: false,
      };
      current = run;
      try {
        await body(next.given(run.opened.life), run.opened.scope);
        if (current !== run) return;
        run.opened.commit();
        run.ready = true;
        const settled = setTimeout(() => (delay = min), max);
        run.opened.life.addEventListener("abort", () => clearTimeout(settled));
      } catch (error) {
        failed(run, error);
      }
    }
    function sync() {
      if (stopped || broken) return;
      const next = find();
      if (current && next && same(current.binding, next)) return;
      if (current) end();
      if (next && !timer) void begin();
    }
    const off = changed.listen(sync);
    sync();
    return {
      get running() {
        return current?.ready === true;
      },
      async replace(next: typeof setup) {
        const binding = find();
        if (!current?.ready || !binding) {
          body = next;
          broken = false;
          end();
          sync();
          return;
        }
        const run = {
          binding,
          opened: open(owner, parent, (error) => failed(run, error)),
          ready: true,
        };
        try {
          await next(binding.given(run.opened.life), run.opened.scope);
          const old = current;
          if (!old || !same(old.binding, binding))
            throw Error(owner + " changed while its replacement was starting");
          current = run;
          body = next;
          try {
            run.opened.commit(old.opened.provided);
          } catch (error) {
            current = old;
            throw error;
          }
          await old.opened.close();
        } catch (error) {
          await run.opened.close();
          throw error;
        }
      },
      async stop() {
        stopped = true;
        off();
        end();
        await closing;
      },
    };
  }

  return {
    list,
    async load(id: string, entry: Plugin, granted?: readonly string[]) {
      if (granted) grants.set(id, new Set(granted));
      for (const target of Object.values(entry.needs)) allow(id, target);
      const setup = (args: unknown[], scope: Scope) =>
        entry.setup(args[0] as never, scope);
      const existing = loaded.get(id);
      if (existing) return existing.replace(setup);
      loaded.set(
        id,
        supervise(
          id,
          new AbortController().signal,
          () => resolve(entry.needs),
          setup,
          () => {},
        ),
      );
    },
    running: (id: string) => loaded.get(id)?.running === true,
    async unload(id: string) {
      const runner = loaded.get(id);
      loaded.delete(id);
      await runner?.stop();
    },
    offer<T, I>(target: Service<T, I>, value: NoInfer<I>, at = HERE) {
      const life = new AbortController();
      const entry = { target, value, at, owner: "bb", life: life.signal };
      swap([], [entry]);
      return () => {
        life.abort();
        swap([entry], []);
      };
    },
    contracts() {
      return [...entries].filter(
        (entry) =>
          entry.at === HERE && (entry.target as Service<object>).contract,
      );
    },
    changed,
  };
}
export type Kernel = ReturnType<typeof createKernel>;

const wire = (value: unknown): unknown =>
  value === undefined ? undefined : JSON.parse(JSON.stringify(value));

export function link(from: Kernel, to: Kernel, at = HERE) {
  const mirrored = new Map<Entry, () => void>();
  function mirror(entry: Entry) {
    const { contract } = entry.target as Service<object>;
    const source = guard(entry, entry.life) as Record<string, unknown>;
    const stops: (() => void)[] = [];
    const value = Object.fromEntries(
      Object.entries(contract!).map(([name, member]) => {
        if (member.kind === "call") {
          const run = source[name] as (input: unknown) => Promise<unknown>;
          return [name, async (input: unknown) => wire(await run(wire(input)))];
        }
        if (member.kind === "event") {
          const out = emitter<unknown>();
          stops.push(
            (source[name] as Signal<unknown>).listen((v) => out.emit(wire(v))),
          );
          return [name, out];
        }
        const origin = source[name] as Cell<unknown>;
        const copy = cell(wire(origin.get()));
        stops.push(origin.subscribe(() => void copy.set(wire(origin.get()))));
        return [name, copy];
      }),
    );
    const withdraw = to.offer(entry.target as Service<unknown>, value, at);
    return () => {
      stops.forEach((stop) => stop());
      withdraw();
    };
  }
  const refresh = () => {
    const now = new Set(from.contracts());
    for (const [entry, stop] of mirrored)
      if (!now.has(entry)) {
        mirrored.delete(entry);
        stop();
      }
    for (const entry of now)
      if (!mirrored.has(entry) && entry.owner !== "bb")
        mirrored.set(entry, mirror(entry));
  };
  const off = from.changed.listen(refresh);
  refresh();
  return () => {
    off();
    for (const stop of mirrored.values()) stop();
    mirrored.clear();
  };
}
