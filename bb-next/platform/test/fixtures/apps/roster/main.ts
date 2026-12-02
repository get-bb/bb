/**
 * A backend for the tests of a backend learning the members (docs/protocol/2-calls.md, "A
 * backend calling the platform"): the list, and removals followed from a cursor it keeps, so
 * that what happened while it was not following is still learned.
 */
import { followRemovals, members, serve } from "@bb-next/app-kit";
import { rosterApi } from "./api.ts";

const removed: string[] = [];
let cursor = "0";
let stop: (() => void) | undefined;

serve(rosterApi, {
  members: async () => ({ members: await members() }),
  follow: ({ after, stop: stopping }) => {
    stop?.();
    stop = undefined;
    if (stopping === true) return {};
    stop = followRemovals({
      after: after ?? cursor,
      onRemoved: (batch, next) => {
        removed.push(...batch.map((member) => member.id));
        cursor = next;
      },
    });
    return {};
  },
  seen: () => ({ removed, cursor }),
});
