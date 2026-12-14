import type {
  MessageDispatchHookContext,
  PluginHookHandler,
  PluginHookName,
} from "@get-bb/plugin-sdk";

type Dispatch = Omit<MessageDispatchHookContext, "experimental_submission"> & {
  submission: MessageDispatchHookContext["experimental_submission"];
};

export interface DecisionEvents {
  "message/beforeDispatch": (
    context: Dispatch,
  ) => ReturnType<PluginHookHandler<"message.dispatch">>;
  "thread/beforePurge": PluginHookHandler<"thread.delete_finalize">;
}
export type DecisionGrant = `@bb/${keyof DecisionEvents}`;
export const decisionEvents = {
  "message/beforeDispatch": "message.dispatch",
  "thread/beforePurge": "thread.delete_finalize",
} as const satisfies Record<keyof DecisionEvents, PluginHookName>;

export interface DecisionOwner {
  records: { [K in PluginHookName]: PluginHookHandler<K> | null };
  registering(): boolean;
  current(): boolean;
  api: import("@get-bb/plugin-sdk").PluginHooks;
}

export function isDecision(name: string): name is keyof DecisionEvents {
  return Object.hasOwn(decisionEvents, name);
}

export function listenDecision(
  owner: DecisionOwner,
  signal: AbortSignal,
  lifetime: AbortSignal,
  name: keyof DecisionEvents,
  handler: (...args: unknown[]) => unknown,
) {
  if (!owner.registering()) throw Error("Decision registration closed");
  function check() {
    signal.throwIfAborted();
    if (!owner.current()) throw Error("Decision owner is not active");
  }
  let attached = true;
  function decide<T extends object>(run: () => T | Promise<T>) {
    check();
    if (!attached) throw Error("Detached decision listener");
    const answer = run();
    if (answer && typeof answer === "object" && "then" in answer)
      return Promise.resolve(answer).then((value) => {
        check();
        return value;
      });
    return answer;
  }
  if (name === "message/beforeDispatch") {
    const ask = handler as DecisionEvents[typeof name];
    owner.api.on(
      decisionEvents[name],
      ({ experimental_submission: submission, ...context }) =>
        decide(() => ask({ ...context, submission })),
    );
  } else {
    const ask = handler as DecisionEvents[typeof name];
    owner.api.on(decisionEvents[name], (context) => decide(() => ask(context)));
  }
  function stop() {
    if (!attached) return;
    attached = false;
    owner.records[decisionEvents[name]] = null;
    lifetime.removeEventListener("abort", stop);
  }
  lifetime.addEventListener("abort", stop, { once: true });
  return stop;
}
