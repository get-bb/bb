import type {
  ServerBridgeHost,
  ServerBridgeFactory,
  ServerBridge,
} from "@get-bb/plugin/server-providers";
import type { experimental_PluginServerBridgeFactory as Bind } from "@get-bb/plugin-sdk";

export function stageServerBridge(
  lifetime: AbortSignal,
  report: (error: unknown) => void,
) {
  let runtime: ServerBridgeHost | undefined;
  let candidate: ServerBridge | undefined;
  function active() {
    lifetime.throwIfAborted();
    if (!runtime) throw Error("Provider bridge not active");
    return runtime;
  }
  async function call<T>(run: () => Promise<T>) {
    active();
    const value = await run();
    active();
    return value;
  }
  const host: ServerBridgeHost = {
    emit: (id, deltas) => active().emit(id, deltas),
    requestInteraction: (request) =>
      call(() => active().requestInteraction(request)),
    callTool: (request) => call(() => active().callTool(request)),
    readAttachment: (request) => call(() => active().readAttachment(request)),
    writeAttachment: (request) => call(() => active().writeAttachment(request)),
    modelsChanged: () => active().modelsChanged(),
  };
  async function dispose() {
    const bridge = candidate;
    candidate = undefined;
    runtime = undefined;
    await bridge?.dispose?.();
  }
  function discard() {
    void dispose().catch(report);
  }
  let prepared: ReturnType<Bind> | undefined;
  function guard(bridge: ServerBridge): ReturnType<Bind> {
    function wrap<P extends unknown[], R>(method: (...args: P) => Promise<R>) {
      if (typeof method !== "function") throw Error("Expected a bridge method");
      return (...args: P) => call(() => method.apply(bridge, args));
    }
    function optional<P extends unknown[], R>(
      method: ((...args: P) => Promise<R>) | undefined,
    ) {
      return method === undefined ? undefined : wrap(method);
    }
    return {
      threadStart: wrap(bridge.threadStart),
      threadResume: wrap(bridge.threadResume),
      turnStart: wrap(bridge.turnStart),
      threadStop: wrap(bridge.threadStop),
      turnSteer: optional(bridge.turnSteer),
      experimental_backgroundScriptStop: optional(bridge.backgroundScriptStop),
      recoverThreads: optional(bridge.recoverThreads),
      get listModels() {
        active();
        return optional(bridge.listModels);
      },
      dispose,
    };
  }
  function prepare(factory: ServerBridgeFactory) {
    lifetime.throwIfAborted();
    const bridge = factory(host);
    candidate = bridge;
    try {
      if (bridge.dispose !== undefined && typeof bridge.dispose !== "function")
        throw Error("Invalid bridge disposal");
      const catalog = bridge.listModels;
      if (catalog !== undefined && typeof catalog !== "function")
        throw Error("Invalid bridge catalog");
      prepared = guard(bridge);
      lifetime.throwIfAborted();
      lifetime.addEventListener("abort", discard, { once: true });
    } catch (error) {
      discard();
      throw error;
    }
  }
  const bind: Bind = (value) => {
    if (!prepared || runtime) throw Error("Expected an unbound bridge");
    runtime = value;
    lifetime.removeEventListener("abort", discard);
    return prepared;
  };
  return { prepare, bind };
}
