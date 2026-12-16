import { execute } from "./execute.js";
import {
  defineService,
  local,
  describeServices,
  type Settings,
  type Service,
} from "./contract.js";
import type { ServiceClient } from "./surface.js";
import {
  context,
  snapshot,
  type Base,
  type ReadBase,
  type Reader,
  type List,
  type Alias,
  type Cleanup,
  type Activation,
  type Definition,
} from "./context.js";
export type { Definition } from "./context.js";

type ReadContext<I extends List> = {
  readonly [S in I[number] as Alias<S["id"]>]: ServiceClient<S, "server">;
} & ReadBase<I>;

export type Context<
  I extends List,
  O extends List,
  P extends List,
  D extends Settings = {},
> = ReadContext<I> &
  Base<P, D> & {
    inject<const T extends readonly O[number][]>(
      services: T,
      start: (child: ReadContext<T>) => void | Cleanup,
    ): void;
  };

function serverProjection(scope: Reader, service: Service) {
  const client = scope.get(service.id);
  if (service.runtime !== "host") return client;
  const methods = Object.entries(service.members).flatMap(([key, member]) => {
    if (member.kind !== "method" && member.kind !== "state") return [];
    const count = Number(Boolean(member.id)) + Number(Boolean(member.input));
    const invoke = Reflect.get(client, key);
    if (typeof invoke !== "function")
      throw Error("Missing machine operation: " + key);
    return [
      [
        key,
        async (hostId: string, ...args: unknown[]) => {
          if (typeof hostId !== "string" || !hostId.trim())
            throw Error("Expected a host ID");
          const options = args.length === count + 1 ? args.pop() : undefined;
          return execute(
            member,
            args,
            () => invoke(hostId, args, options),
            scope.signal,
          );
        },
      ] as const,
    ];
  });
  return Object.freeze(Object.fromEntries(methods));
}

export function definePlugin<
  const I extends List = readonly [],
  const O extends List = readonly [],
  const P extends List = readonly [],
  const D extends Settings = {},
>(definition: {
  readonly settings?: D;
  readonly inject?: I;
  readonly optional?: O;
  readonly provides?: P;
  apply(ctx: Context<I, O, P, D>): void | Promise<void>;
}): Definition {
  const entry = snapshot(definition);
  const { apply } = definition;
  return Object.freeze({
    services: describeServices(entry),
    apply(scope: Activation) {
      return apply(
        context(scope, entry, serverProjection) as unknown as Context<
          I,
          O,
          P,
          D
        >,
      );
    },
  });
}

export const ServerUrls = defineService("system/urls", {
  app: local<() => string | null>(),
  loopback: local<() => string>(),
});
