// agents: a query over the page's panels as an atom family: read when first shown, kept for a
// while, and read again when shown after it went stale (stale-while-revalidate). A read that says
// the same as the last one keeps the last one's value, so what reads it does not draw again.
import type { Panels } from "@bb-box/agents-client/panels";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { withThreadPanels } from "./panels";

export function panelQueryFamily<Input, A>(options: {
  readonly label: string;
  readonly staleTimeMs: number;
  readonly idleTtlMs?: number;
  readonly run: (panels: Panels, input: Input) => Promise<A>;
}): (input: Input) => Atom.Atom<AsyncResult.AsyncResult<A, Error>> {
  const family = Atom.family((key: string) => {
    const input = JSON.parse(key) as Input;
    return Atom.make((get) => {
      const previous = Option.getOrUndefined(
        Option.flatMap(
          get.self<AsyncResult.AsyncResult<A, Error>>(),
          AsyncResult.value,
        ),
      );
      return withThreadPanels((panels) => options.run(panels, input)).pipe(
        Effect.map((value) =>
          previous !== undefined &&
          JSON.stringify(previous) === JSON.stringify(value)
            ? previous
            : value,
        ),
      );
    }).pipe(
      Atom.swr({ staleTime: options.staleTimeMs, revalidateOnMount: true }),
      Atom.setIdleTTL(options.idleTtlMs ?? 5 * 60_000),
      Atom.withLabel(`${options.label}:${key}`),
    );
  });
  return (input) => family(JSON.stringify(input));
}
