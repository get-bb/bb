import { bindImplementation } from "./context.js";
import type { Service } from "./contract.js";
import type {
  Caller,
  UserCaller,
  Implementation,
  ServiceClient,
} from "./surface.js";

type ServerService = Service<string, Service["members"], "server">;
type UserClient<S extends ServerService> = Pick<
  ServiceClient<S>,
  {
    [K in keyof ServiceClient<S> & string]: S["members"][K] extends {
      user: true;
      kind: "method" | "state";
    }
      ? K
      : never;
  }[keyof ServiceClient<S> & string]
>;

export function testProvider<S extends ServerService>(
  service: S,
  implementation: Implementation<NoInfer<S>>,
  caller: UserCaller,
): UserClient<S>;
export function testProvider<S extends ServerService>(
  service: S,
  implementation: Implementation<NoInfer<S>>,
  caller: Caller,
): ServiceClient<S>;
export function testProvider<S extends ServerService>(
  service: S,
  implementation: Implementation<NoInfer<S>>,
  caller: Caller | UserCaller,
): object {
  if (service.runtime !== "server") throw Error("Expected a server provider");
  const user = "userId" in caller;
  const plugin = "pluginId" in caller;
  if (user === plugin) throw Error("Expected one test identity");
  const identity = user
    ? { userId: caller.userId, signal: caller.signal }
    : { pluginId: caller.pluginId, signal: caller.signal };
  const id = user ? caller.userId : caller.pluginId;
  if (
    typeof id !== "string" ||
    !id.trim() ||
    !(caller.signal instanceof AbortSignal)
  )
    throw Error("Expected a test caller and signal");
  const methods = bindImplementation(service, implementation);
  const client: Record<string, unknown> = {};
  for (const [key, operation] of Object.entries(service.members)) {
    if (
      operation.kind !== "method" &&
      operation.kind !== "state" &&
      operation.kind !== "local"
    )
      continue;
    if (!Object.hasOwn(methods, key))
      throw Error("Missing implementation: " + key);
    if (user && (operation.kind === "local" || operation.user !== true))
      continue;
    const invoke = methods[key]!;
    client[key] = (...args: unknown[]) => {
      if (operation.kind === "local") identity.signal.throwIfAborted();
      return invoke(identity, ...args);
    };
  }
  return Object.freeze(client);
}
