import { describeServices, type Settings } from "./contract.js";
import type { ServiceClient } from "./surface.js";
import {
  context,
  snapshot,
  type Base,
  type ReadBase,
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
      return apply(context(scope, entry) as unknown as Context<I, O, P, D>);
    },
  });
}
