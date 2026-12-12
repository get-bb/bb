import type { BbNavigate } from "@get-bb/plugin-sdk";
import type { Navigation } from "../surface.js";
export type Surface = { navigate: BbNavigate };
type Resolve = () => Surface;
const bindings = new WeakMap<object, (read: Resolve) => object>();
function command<T extends object>(read: Resolve, make: (read: Resolve) => T) {
  const service = make(read);
  bindings.set(service, make);
  return service;
}
export function appActions(signal: AbortSignal, read: Resolve) {
  return {
    "@bb/navigate": command(read, (current): Navigation => {
      const nav = () => {
        signal.throwIfAborted();
        return current().navigate;
      };
      return {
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
