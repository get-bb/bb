// do-code: what Do Code's backend serves here. What the web app offers a person is what is
// served: an action whose operation is not served is not drawn, and a page or panel that is all
// unserved says so (`NOT_AVAILABLE_YET`), so that nothing a person does is refused for it.
import { inFrame } from "./frame";
import { operationOf } from "./lib/doCodeCalls";
import { thisPage } from "./page";

/**
 * Whether the backend serves `op` here. Outside the frame (a component's own test, with no
 * shell to say) everything is.
 */
export function serves(op: string): boolean {
  return inFrame() ? thisPage().serves(op) : true;
}

/** Whether the backend serves the operation of an old REST door (`components/docode/api.ts`). */
export function servesDoor(method: string, path: string): boolean {
  const named = operationOf(method, path);
  return named !== undefined && serves(named.op);
}

/** Whether the backend serves every one of `ops` here. */
export function servesAll(...ops: string[]): boolean {
  return ops.every(serves);
}
