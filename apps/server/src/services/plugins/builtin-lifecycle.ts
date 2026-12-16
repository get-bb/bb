import type { PluginThreadEventName } from "@get-bb/plugin-sdk";
import { describeService, type Service } from "@get-bb/plugin";
import {
  InteractionLifecycle,
  MessageLifecycle,
  TurnLifecycle,
  ThreadLifecycle,
  EnvironmentLifecycle,
  HostLifecycle,
  TerminalLifecycle,
} from "@get-bb/plugin/lifecycle";
import type { ServiceSource, ServiceActivation } from "@bb/plugin-runtime";
import * as v from "valibot";
import { builtinSource } from "./builtin-service-sources.js";

export function builtinLifecycle() {
  type Handlers = ReturnType<ServiceActivation["listeners"]>;
  type Route = {
    handlers: () => Handlers;
    parse: (payload: unknown) => unknown;
  };
  const sources: ServiceSource[] = [];
  function bind<const K extends string>(
    service: Service<
      string,
      Record<K, { kind: "event"; input: v.GenericSchema }>
    >,
  ) {
    let active: ServiceActivation | undefined;
    sources.push(
      builtinSource(describeService(service), {}, (scope) => {
        active = scope;
        return () => {
          if (active === scope) active = undefined;
        };
      }),
    );
    return (name: K): Route => ({
      handlers: () =>
        active && !active.signal.aborted
          ? active.listeners(service.id, name, "event")
          : [],
      parse: (payload) => v.parse(service.members[name].input, payload),
    });
  }
  const thread = bind(ThreadLifecycle);
  const message = bind(MessageLifecycle);
  const turn = bind(TurnLifecycle);
  const interaction = bind(InteractionLifecycle)("pending");
  const routes: Record<PluginThreadEventName, Route> = {
    "thread.created": thread("created"),
    "thread.active": thread("active"),
    "thread.idle": thread("idle"),
    "thread.failed": thread("failed"),
    "thread.archived": thread("archived"),
    "thread.unarchived": thread("unarchived"),
    "thread.deleted": thread("deleted"),
    "experimental_thread.parentChanged": thread("parentChanged"),
    "experimental_thread.read": thread("read"),
    "experimental_thread.events": thread("events"),
    "experimental_host.deleted": bind(HostLifecycle)("deleted"),
    "experimental_environment.removed": bind(EnvironmentLifecycle)("removed"),
    "experimental_terminal.input": bind(TerminalLifecycle)("input"),
    "interaction.pending": {
      ...interaction,
      parse: (payload) => interaction.parse(structuredClone(payload)),
    },
    "message.queued": message("queued"),
    "message.cancelled": message("cancelled"),
    "message.dispatched": message("dispatched"),
    "turn.failed": turn("failed"),
    "experimental_thread.settled": turn("settled"),
  };
  return {
    sources,
    listeners(event: PluginThreadEventName) {
      return routes[event].handlers();
    },
    notification(event: PluginThreadEventName, payload: unknown) {
      return routes[event].parse(payload);
    },
  };
}
