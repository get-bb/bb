import type { ServiceCaller, ServiceMethods } from "@bb/plugin-runtime";
import type { PluginAppBuilder, PluginComposerApi } from "@get-bb/plugin-sdk";
import type {
  AppCommand,
  ComposerCommand,
  ComposerScope,
  CommandTarget,
  ComposerTarget,
} from "@get-bb/plugin/app-commands";
import { installThreadMenu, installMessageMenu } from "./builtin-menus";
import type { ThreadMenu, MessageMenu } from "@get-bb/plugin/app-menus";
import {
  collectPluginAppRegistrations,
  definePluginApp,
} from "./plugin-app-definition";

type Registered = ReturnType<typeof collectPluginAppRegistrations>;
type Entry = {
  caller: ServiceCaller;
  group: string;
  id: string;
  append: (to: Registered) => void;
};
type Kind = "app" | "composer" | "thread" | "message";
function focus({ threadId, projectId }: CommandTarget) {
  return Object.freeze({ threadId, projectId });
}
function project(scope: ComposerScope): ComposerScope {
  const { kind, projectId } = scope;
  if (kind === "new-thread") return { kind, projectId };
  const { environmentId } = scope;
  if (kind === "threads")
    return {
      kind,
      projectId,
      environmentId,
      threadIds: Object.freeze([...scope.threadIds]),
    };
  const { threadId } = scope;
  if (kind === "thread") return { kind, projectId, environmentId, threadId };
  return {
    kind,
    projectId,
    environmentId,
    threadId,
    queuedMessageId: scope.queuedMessageId,
  };
}
function target(composer: PluginComposerApi): ComposerTarget {
  const { scope, layout, isEmpty, isRunning, isSubmitting } = composer;
  return Object.freeze({
    scope: Object.freeze(project(scope)),
    layout,
    isEmpty,
    isRunning,
    isSubmitting,
  });
}
function check(caller: ServiceCaller) {
  caller.signal.throwIfAborted();
  if (!caller.committed) throw Error("Command is not active");
}
function install(
  app: PluginAppBuilder,
  caller: ServiceCaller,
  kind: "app" | "composer",
  value: unknown,
) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Expected a command");
  if (kind === "app") {
    const { id, title, defaultShortcut, keyScope, run, isAvailable } =
      value as AppCommand;
    validate(run, isAvailable);
    app.commands.register({
      id,
      title,
      defaultShortcut,
      experimental_keyScope: keyScope,
      isAvailable(context) {
        return (
          caller.committed &&
          (!isAvailable || isAvailable(focus(context)) === true)
        );
      },
      async run(context) {
        check(caller);
        await run(focus(context));
        check(caller);
      },
    });
  } else {
    const { id, title, defaultShortcut, scopes, run, isAvailable } =
      value as ComposerCommand;
    validate(run, isAvailable);
    app.composer.experimental_registerCommand({
      id,
      title,
      defaultShortcut,
      scopes,
      isAvailable({ composer }) {
        return (
          caller.committed &&
          (!isAvailable || isAvailable(target(composer)) === true)
        );
      },
      async run({ composer }) {
        check(caller);
        const key = composer.key;
        let live = true;
        const current = () => {
          check(caller);
          if (!live || key !== composer.key)
            throw Error("Composer command has ended");
        };
        try {
          const result = run(
            Object.freeze({
              ...target(composer),
              focus() {
                current();
                composer.focus();
              },
              insertText(text: string) {
                current();
                if (typeof text !== "string") throw Error("Expected text");
                composer.insert(text);
              },
            }),
          );
          if (result !== undefined) await result;
          check(caller);
        } finally {
          live = false;
        }
      },
    });
  }
}
function validate(run: unknown, available: unknown) {
  if (
    typeof run !== "function" ||
    (available !== undefined && typeof available !== "function")
  )
    throw Error("Expected command callbacks");
}
export function builtinCommands() {
  const registrations = new Map<string, Set<Entry>>();
  const service = (kind: Kind): ServiceMethods => ({
    register(caller, ...args) {
      if ("userId" in caller || caller.committed || args.length !== 1)
        throw Error("Register one command during activation");
      const { pluginId, signal } = caller;
      const result = collectPluginAppRegistrations(
        definePluginApp((app) => {
          if (kind === "thread")
            installThreadMenu(app, caller, args[0] as ThreadMenu);
          else if (kind === "message")
            installMessageMenu(app, caller, args[0] as MessageMenu);
          else install(app, caller, kind, args[0]);
        }),
      );
      const command = result.commandPaletteActions[0];
      const thread = result.threadActions[0];
      const message = result.messageActions[0];
      const id = (command ?? thread ?? message)!.id;
      const target = command ? "command" : kind;
      signal.throwIfAborted();
      const group = registrations.get(pluginId) ?? new Set<Entry>();
      for (const other of group) {
        if (
          !other.caller.committed &&
          other.group === target &&
          other.id === id
        )
          throw Error("Duplicate " + target + ": " + id);
      }
      const item: Entry = {
        caller,
        group: target,
        id,
        append(to) {
          if (thread) to.threadActions.push(thread);
          if (message) to.messageActions.push(message);
          if (command) to.commandPaletteActions.push(command);
        },
      };
      group.add(item);
      registrations.set(pluginId, group);
      signal.addEventListener(
        "abort",
        () => {
          group.delete(item);
          if (!group.size) registrations.delete(pluginId);
        },
        { once: true },
      );
    },
  });
  return {
    app: service("app"),
    composer: service("composer"),
    thread: service("thread"),
    message: service("message"),
    collect(pluginId: string) {
      return [...(registrations.get(pluginId) ?? [])]
        .filter((item) => item.caller.committed)
        .map((item) => item.append);
    },
  };
}
