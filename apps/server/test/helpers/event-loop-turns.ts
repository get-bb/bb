import { performance } from "node:perf_hooks";
import { setImmediate } from "node:timers";

export function blockFor(ms: number): void {
  const until = performance.now() + ms;
  while (performance.now() < until);
}

export async function countEventLoopTurns(
  work: () => Promise<unknown>,
): Promise<number> {
  let turns = 0;
  let running = true;
  const turn = () => {
    if (!running) return;
    turns += 1;
    setImmediate(turn);
  };
  setImmediate(turn);
  try {
    await work();
  } finally {
    running = false;
  }
  return turns;
}
