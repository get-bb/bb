import { performance } from "node:perf_hooks";
import { setImmediate } from "node:timers";

const TURN_BUDGET_MS = 8;

let turnStartedAt: number | null = null;

export function eventLoopTurnIsSpent(): boolean {
  if (turnStartedAt === null) {
    turnStartedAt = performance.now();
    setImmediate(() => {
      turnStartedAt = null;
    });
  }
  return performance.now() - turnStartedAt >= TURN_BUDGET_MS;
}

export function nextEventLoopTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export async function waitForUnspentEventLoopTurn(): Promise<void> {
  while (eventLoopTurnIsSpent()) await nextEventLoopTurn();
}
