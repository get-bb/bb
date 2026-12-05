// agents: one question of the backend about what is beside a thread (the `pages` operations,
// once `GET /api/v1/pages/...`). The lists that are asked for here are asked for when something
// says they changed and never by the clock, so an answer lost to a backend that was restarting
// would stay lost until the next change: one that the backend did not give is asked for again,
// twice at most.
import { CallError } from "@bb-box/agents-client/page";

import { callDoor } from "../../lib/agentsCalls";

const AGAIN_AFTER_MS = [1_000, 4_000];

/** The answer; null where the backend refused (the thread is gone, or not theirs). */
export async function getAgentsJson<T>(
  path: string,
  wait: (ms: number) => Promise<void> = (ms) =>
    new Promise((done) => setTimeout(done, ms)),
): Promise<T | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await callDoor<T>("GET", path);
    } catch (error) {
      if (error instanceof CallError && error.status < 500) return null;
    }
    const after = AGAIN_AFTER_MS[attempt];
    if (after === undefined) throw new Error(`${path} was not answered`);
    await wait(after);
  }
}
