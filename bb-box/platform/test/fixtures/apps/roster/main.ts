/**
 * A backend for the tests of a backend learning the members (docs/protocol/2-calls.md, "A
 * backend calling the platform"): the list, and removals followed from a cursor it keeps, so
 * that what happened while it was not following is still learned.
 */
import { followJoins, followRemovals, members, serve } from "@bb-box/app-kit";
import { rosterApi } from "./api.ts";

const removed: string[] = [];
let cursor = "0";
let stop: (() => void) | undefined;
const joined: string[] = [];
let joinedCursor = "0";
let stopJoins: (() => void) | undefined;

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
  joins: ({ after, stop: stopping }) => {
    stopJoins?.();
    stopJoins = undefined;
    if (stopping === true) return {};
    stopJoins = followJoins({
      after: after ?? joinedCursor,
      onJoined: (batch, next) => {
        joined.push(...batch.map((member) => member.id));
        joinedCursor = next;
      },
    });
    return {};
  },
  seen: () => ({ removed, cursor, joined, joinedCursor }),
});
