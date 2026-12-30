import type { AppWorkspace, AppWorkspaceThread } from "../workspace.js";
import type { BbNavigate } from "@get-bb/plugin-sdk";
import { activeComposer } from "./composer-api.js";
import { nativeTarget } from "./plain-names.js";
import type { Composer, Navigation, ThreadRequests } from "../surface.js";
export type Surface = {
  navigate: BbNavigate;
  composer?: import("@get-bb/plugin-sdk").PluginComposerApi | null;
  threadRequests?: Pick<ThreadRequests, "requestArchive" | "requestDelete"> &
    Partial<ThreadRequests>;
};
function nativeFile<T extends import("../surface.js").FilePreviewOptions>(
  options: T,
) {
  return { ...options, target: nativeTarget(options.target) };
}
type Resolve = () => Surface;
const bindings = new WeakMap<object, (read: Resolve) => object>();
function command<T extends object>(read: Resolve, make: (read: Resolve) => T) {
  const service = make(read);
  bindings.set(service, make);
  return service;
}
/** Extend an action service, and keep the extension when a surface rebinds it. */
export function wrapAppAction<T extends object>(
  service: T,
  wrap: (service: T) => T,
): T {
  const make = bindings.get(service) as ((read: Resolve) => T) | undefined;
  const wrapped = wrap(service);
  if (make) bindings.set(wrapped, (read) => wrap(make(read)));
  return wrapped;
}
export type WorkspaceSources = {
  observe: AppWorkspace["observe"];
  tabs(id: string): AppWorkspaceThread["tabs"];
};
export function appActions(
  signal: AbortSignal,
  read: Resolve,
  sources?: WorkspaceSources,
) {
  return {
    "@bb/workspace": command(read, (current): AppWorkspace => {
      function state() {
        if (!sources) throw new Error("Missing workspace snapshots");
        return sources;
      }
      return {
        observe: () => state().observe(),
        thread(id) {
          if (typeof id !== "string" || !id.trim())
            throw new TypeError("Expected a thread id");
          const open: AppWorkspaceThread["open"] = (options) => {
            signal.throwIfAborted();
            const nav = current().navigate;
            if (options === undefined) nav.toThread(id);
            else nav.toThread(id, options);
          };
          return {
            id,
            open,
            focus: () => open({ split: true }),
            tabs: { observe: () => state().tabs(id).observe() },
          };
        },
      };
    }),
    "@bb/composer": command(read, (current): Composer => {
      const active = () => {
        signal.throwIfAborted();
        return current().composer;
      };
      return {
        active: () => activeComposer(active() ?? null),
        open(options) {
          signal.throwIfAborted();
          const { replacePrompt, ...rest } = options ?? {};
          current().navigate.toCompose(
            options === undefined
              ? undefined
              : replacePrompt === undefined
                ? rest
                : { ...rest, experimental_replacePrompt: replacePrompt },
          );
        },
        insert(...args) {
          const composer = active();
          if (!composer) return false;
          composer.insert(...args);
          return true;
        },
        focus() {
          const composer = active();
          if (!composer) return false;
          composer.focus();
          return true;
        },
      };
    }),
    "@bb/threadsView": command(read, (current): ThreadRequests => {
      const requests = () => {
        signal.throwIfAborted();
        const { threadRequests } = current();
        if (!threadRequests)
          throw new Error("Missing test thread requests: pass threadRequests");
        return threadRequests;
      };
      return {
        requestArchive: async (ids) => requests().requestArchive(ids),
        requestDelete: async (ids) => requests().requestDelete(ids),
        async requestArchiveEnvironment(id) {
          const archive = requests().requestArchiveEnvironment;
          if (!archive) throw new Error("Not available here");
          await archive(id);
        },
      };
    }),
    "@bb/navigate": command(read, (current): Navigation => {
      const nav = () => {
        signal.throwIfAborted();
        return current().navigate;
      };
      return {
        openFilePreview: (options) =>
          nav().experimental_openFilePreview(nativeFile(options)),
        openFileExternally: (options) =>
          nav().experimental_openFileExternally(nativeFile(options)),
        openTerminal: async (options) =>
          nav().experimental_openTerminal(options),
        toThread: (...args) => nav().toThread(...args),
        toProject: (id) => nav().toProject(id),
        toPluginPanel(path, options) {
          const { search, ...rest } = options ?? {};
          nav().toPluginPanel(
            path,
            search === undefined
              ? options
              : { ...rest, experimental_search: search },
          );
        },
        openUrl: (url) => nav().openUrl(url),
        toSettings: (target) => nav().experimental_toSettings(target),
        toPluginManagement: (id) => nav().experimental_toPluginManagement(id),
        threadHref: (...args) => nav().experimental_threadHref(...args),
        settingsHref: (target) => nav().experimental_settingsHref(target),
      };
    }),
  };
}
export function scopeAppActions(context: object | undefined, read: Resolve) {
  if (!context) return;
  let scoped: object | undefined;
  for (const [alias, service] of Object.entries(context)) {
    const factory = bindings.get(service);
    if (!factory) continue;
    scoped ??= { ...context };
    Object.defineProperty(scoped, alias, {
      value: factory(read),
      enumerable: true,
    });
  }
  return scoped ?? context;
}
