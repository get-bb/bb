type Handler = (...args: never[]) => unknown;
type Hooks<E> = { [K in keyof E]: Handler };
type Synchronous<E extends Hooks<E>> = {
  [K in keyof E]: Extract<ReturnType<E[K]>, PromiseLike<unknown>> extends never
    ? K
    : never;
}[keyof E];

type Waterfalls<E extends Hooks<E>> = {
  [K in keyof E]: Parameters<E[K]> extends [() => ReturnType<E[K]>] ? K : never;
}[keyof E];

export function events<E extends Hooks<E>>(signal: AbortSignal) {
  const hooks = new Map<keyof E, Set<Handler>>();
  const clear = () => {
    for (const group of hooks.values()) group.clear();
    hooks.clear();
  };
  signal.addEventListener("abort", clear, { once: true });
  function register<K extends keyof E>(name: K, fn: E[K], once: boolean) {
    signal.throwIfAborted();
    const group = hooks.get(name) ?? new Set<Handler>();
    const handler = (...args: never[]) => {
      if (once) group.delete(handler);
      return fn(...args);
    };
    group.add(handler);
    hooks.set(name, group);
    return () => {
      group.delete(handler);
    };
  }
  function* listeners<K extends keyof E>(name: K) {
    signal.throwIfAborted();
    const group = hooks.get(name);
    if (group) for (const fn of [...group]) if (group.has(fn)) yield fn;
  }
  async function parallel<K extends keyof E>(
    name: K,
    ...args: Parameters<E[K]>
  ) {
    const results = await Promise.allSettled(
      Array.from(listeners(name), async (fn) =>
        Reflect.apply(fn, undefined, args),
      ),
    );
    const errors = results.filter((result) => result.status === "rejected");
    if (errors.length)
      throw new AggregateError(
        errors.map((e) => e.reason),
        String(name),
      );
  }
  return {
    on: <K extends keyof E>(name: K, fn: E[K]) => register(name, fn, false),
    once: <K extends keyof E>(name: K, fn: E[K]) => register(name, fn, true),
    parallel,
    async emit<K extends keyof E>(name: K, ...args: Parameters<E[K]>) {
      for (const fn of listeners(name))
        await Reflect.apply(fn, undefined, args);
    },
    async serial<K extends keyof E>(
      name: K,
      ...args: Parameters<E[K]>
    ): Promise<Awaited<ReturnType<E[K]>> | undefined> {
      for (const fn of listeners(name)) {
        const result = await Reflect.apply(fn, undefined, args);
        if (result != null) return result;
      }
    },
    bail<K extends Synchronous<E>>(
      name: K,
      ...args: Parameters<E[K]>
    ): ReturnType<E[K]> | undefined {
      for (const fn of listeners(name)) {
        const result = Reflect.apply(fn, undefined, args);
        if (result != null) return result as ReturnType<E[K]>;
      }
    },
    waterfall<K extends Waterfalls<E>>(name: K, inner: () => ReturnType<E[K]>) {
      const chain = listeners(name);
      function dispatch(): ReturnType<E[K]> {
        const step = chain.next();
        if (step.done) return inner();
        let called = false;
        return Reflect.apply(step.value, undefined, [
          () => {
            if (called) throw Error("next called twice");
            called = true;
            return dispatch();
          },
        ]) as ReturnType<E[K]>;
      }
      return dispatch();
    },
  };
}

export function components<S extends object, E extends Hooks<E>>() {
  type Scope = Pick<ReturnType<typeof events<E>>, "on" | "once">;
  return function defineComponent<const K extends keyof S, P>(spec: {
    inject: readonly K[];
    apply(ctx: Scope & Pick<S, K>, config: P): void;
  }) {
    return {
      use(services: Pick<S, K>, hooks: Scope, config: P) {
        const grants = Object.fromEntries(
          spec.inject.map((key) => {
            if (key === "on" || key === "once" || !Object.hasOwn(services, key))
              throw new Error("Invalid injection: " + String(key));
            return [key, services[key]];
          }),
        ) as Pick<S, K>;
        spec.apply({ ...grants, on: hooks.on, once: hooks.once }, config);
      },
    };
  };
}
