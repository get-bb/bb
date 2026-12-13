import type {
  MessageDispatchHookContext,
  PluginHookHandler,
  PluginHooks,
} from "@get-bb/plugin-sdk";

type Dispatch = Omit<MessageDispatchHookContext, "experimental_submission"> & {
  submission: MessageDispatchHookContext["experimental_submission"];
};
type DispatchHandler = (
  context: Dispatch,
) => ReturnType<PluginHookHandler<"message.dispatch">>;
type FinalizeHandler = PluginHookHandler<"thread.delete_finalize">;

/** Server decisions, not event notifications. Register once per checkpoint during apply. */
export interface Hooks {
  on(hook: "message.dispatch", handler: DispatchHandler): void;
  on(hook: "thread.delete_finalize", handler: FinalizeHandler): void;
  /** Schedule another dispatch pass when a wait condition changes. Does not await the pass. */
  recheck(hook: "message.dispatch"): Promise<void>;
}

export function bindHooks(
  api: PluginHooks,
  signal: AbortSignal,
  registering: () => boolean,
  current: () => boolean,
): Hooks {
  function check() {
    signal.throwIfAborted();
    if (!current()) throw Error("Hook owner is not active");
  }
  function decide<T>(run: () => T | Promise<T>) {
    check();
    const decision = run();
    if (decision instanceof Promise)
      return decision.then((value) => {
        check();
        return value;
      });
    return decision;
  }
  return {
    on(
      ...[hook, handler]:
        | [hook: "message.dispatch", handler: DispatchHandler]
        | [hook: "thread.delete_finalize", handler: FinalizeHandler]
    ) {
      signal.throwIfAborted();
      if (!registering()) throw Error("Hook registration closed");
      if (typeof handler !== "function")
        throw TypeError("Expected a hook handler");
      if (hook === "message.dispatch") {
        api.on(hook, ({ experimental_submission: submission, ...context }) =>
          decide(() => handler({ ...context, submission })),
        );
      } else if (hook === "thread.delete_finalize") {
        api.on(hook, (context) => decide(() => handler(context)));
      } else throw TypeError("Unknown hook");
    },
    async recheck(hook) {
      check();
      if (hook !== "message.dispatch")
        throw TypeError("Only message.dispatch can be rechecked");
      await api.recheck(hook);
    },
  };
}
