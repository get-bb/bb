import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  isDecision,
  listenDecision,
  type DecisionOwner,
} from "../decision-events.js";
import { scoped } from "../service.js";
import type { Products } from "./thread-service.js";

/** Events that a service of bb raises itself, by the name core uses for each. */
const changes = {
  "thread.changed": ["@bb/threads", "onChange"],
  "environment.changed": ["@bb/environments", "onChange"],
  "host.changed": ["@bb/hosts", "onChange"],
  "project.changed": ["@bb/projects", "onChange"],
  "system.changed": ["@bb/system", "onChange"],
  "system.configChanged": ["@bb/system", "onConfigChange"],
  "people.changed": ["@bb/system", "onPeopleChange"],
  "connection.changed": ["@bb/realtime", "onConnection"],
} as const;

/** Listen to one of bb's own events, or answer one of its hooks. */
export function listenToCore(
  {
    bb,
    signal,
    products,
    owner,
  }: {
    readonly bb: BbPluginApi;
    readonly signal: AbortSignal;
    readonly products: Products;
    readonly owner: DecisionOwner;
  },
  event: string,
  handler: (...args: unknown[]) => unknown,
  options: { readonly signal?: AbortSignal },
): () => void {
  signal.throwIfAborted();
  if (Object.hasOwn(changes, event)) {
    const [token, method] = changes[event as keyof typeof changes];
    const product = products[token];
    return Reflect.apply(Reflect.get(product, method), product, [
      handler,
      options,
    ]) as () => void;
  }
  const lifetime = scoped(signal, options);
  if (isDecision(event))
    return listenDecision(owner, signal, lifetime, event, handler, bb, options);
  let active = true;
  const listener = (...args: unknown[]) => {
    if (active && !lifetime.aborted)
      return Reflect.apply(handler, undefined, args);
  };
  Reflect.apply(bb.events.on, bb.events, [event, listener]);
  return () => {
    active = false;
  };
}
