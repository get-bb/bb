import { useRef, useLayoutEffect, type ComponentType } from "react";
import type {
  Contribution,
  ServiceMethods,
  ServiceCaller,
} from "@bb/plugin-runtime";
import type {
  PluginAppBuilder,
  ExperimentalSidebarFooterDisclosureController,
} from "@get-bb/plugin-sdk";
import {
  readDisclosure,
  type DisclosureProps,
  type FooterAction,
  type FooterCommand,
} from "@get-bb/plugin/app-footer";
import { runScoped } from "./builtin-menus";
import {
  collectPluginAppRegistrations,
  definePluginApp,
} from "./plugin-app-definition";

type Registration = (app: PluginAppBuilder) => void;
type Panel = {
  controller?: ExperimentalSidebarFooterDisclosureController;
  pending?: FooterCommand;
};
type Entry = { caller: ServiceCaller; id: string } & (
  | { action: Registration }
  | { panel: Panel }
);

function Disclosure({
  item,
  active,
  dismiss,
}: {
  item: Contribution;
  active: () => boolean;
  dismiss: () => void;
}) {
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const View = item.component as ComponentType<DisclosureProps>;
  return (
    <View
      dismiss={() => {
        if (!mounted.current || !active())
          throw Error("Disclosure is no longer active");
        dismiss();
      }}
    />
  );
}
export function builtinFooter() {
  const entries = new Map<string, Set<Entry>>();
  function add(entry: Entry) {
    const { caller, id } = entry;
    if ("userId" in caller) throw Error("Expected app contributor");
    caller.signal.throwIfAborted();
    const group = entries.get(caller.pluginId) ?? new Set<Entry>();
    for (const other of group)
      if (other.id === id && other.caller.committed === caller.committed)
        throw Error("Duplicate sidebar item: " + id);
    group.add(entry);
    entries.set(caller.pluginId, group);
    caller.signal.addEventListener(
      "abort",
      () => {
        group.delete(entry);
        if (!group.size) entries.delete(caller.pluginId);
      },
      { once: true },
    );
  }
  function panel(owner: string, id: unknown) {
    for (const entry of entries.get(owner) ?? []) {
      if ("panel" in entry && entry.id === id && entry.caller.committed)
        return entry.panel;
    }
    throw Error("Unknown disclosure");
  }
  const service: ServiceMethods = {
    register(caller, ...args) {
      if (caller.committed || args.length !== 1)
        throw Error("Register a footer action during activation");
      const { id, label, icon, run } = args[0] as FooterAction;
      if (typeof run !== "function") throw Error("Expected a footer action");
      const action: Registration = (app) =>
        app.experimental_sidebarFooter.register({
          kind: "action",
          id,
          label,
          icon,
          onActivate: ({ openPluginDetails }) =>
            runScoped(caller, (check) =>
              run({
                openPluginDetails() {
                  check();
                  openPluginDetails();
                },
              }),
            ),
        });
      collectPluginAppRegistrations(definePluginApp(action));
      add({ caller, id, action });
    },
    control(caller, ...args) {
      if ("userId" in caller || !caller.committed || args.length !== 2)
        throw Error("Expected an active footer");
      const [id, key] = args;
      if (key !== "open" && key !== "close" && key !== "toggle")
        throw Error("Expected open, close or toggle");
      const target = panel(caller.pluginId, id);
      if (target.controller) target.controller[key]();
      else target.pending = key;
    },
  };
  return {
    service,
    actions(pluginId: string) {
      return [...(entries.get(pluginId) ?? [])].flatMap((e) =>
        "action" in e && e.caller.committed ? [e.action] : [],
      );
    },
    reserve(caller: ServiceCaller, id: string, options: unknown) {
      const value = readDisclosure(options);
      add({ caller, id, panel: {} });
      return value;
    },
    register(app: PluginAppBuilder, item: Contribution, active: () => boolean) {
      const target = panel(item.pluginId, item.id);
      target.controller = app.experimental_sidebarFooter.register({
        kind: "disclosure",
        id: item.id,
        ...readDisclosure(item.options),
        component: ({ dismiss }) => (
          <Disclosure item={item} active={active} dismiss={dismiss} />
        ),
      });
      if (target.pending) {
        target.controller[target.pending]();
        delete target.pending;
      }
    },
  };
}
