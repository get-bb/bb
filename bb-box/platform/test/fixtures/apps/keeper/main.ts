/**
 * A backend for the tests of who may subscribe to which key (docs/protocol/3-live.md): it says
 * who may read each key of `secret`, and ends a member's subscription when it stops letting them.
 */
import { AppError, publish, revoke, serve } from "@bb-box/app-kit";
import { keeperApi } from "./api.ts";

const allowed = new Set<string>();
let behaviour = { fail: false, hold: false };
/** Asks held until `release`. */
let held: Array<() => void> = [];
const topics = ["mine", "secret", "open"] as const;
const topicOf = (name: string) => {
  const found = topics.find((topic) => topic === name);
  if (found === undefined) throw new AppError("NoTopic", "No such topic.");
  return found;
};

serve(
  keeperApi,
  {
    allow: async ({ member, key, allowed: yes }) => {
      if (yes) {
        allowed.add(`${member}/${key}`);
        return { ended: 0 };
      }
      allowed.delete(`${member}/${key}`);
      // Ended before anything more is published, so nothing more reaches them.
      return {
        ended: await revoke(keeperApi, "secret", key, {
          member,
          message: "You may no longer read this.",
        }),
      };
    },
    say: async ({ topic, key, text }) => ({
      position: await publish(keeperApi, topicOf(topic), key, {
        type: "said",
        text,
      }),
    }),
    end: async ({ topic, key, member }) => ({
      ended: await revoke(
        keeperApi,
        topicOf(topic),
        key,
        member === undefined ? {} : { member },
      ),
    }),
    long: ({ text }) => ({ length: text.length }),
    behave: (input) => {
      behaviour = input;
      return {};
    },
    release: () => {
      const released = held;
      held = [];
      for (const answer of released) answer();
      return { released: released.length };
    },
  },
  {
    maySubscribe: {
      secret: async (key, caller) => {
        // Said, so a test knows the platform is waiting on this answer.
        console.log(`asked ${caller.id} ${key}`);
        if (behaviour.hold)
          await new Promise<void>((resolve) => held.push(resolve));
        if (behaviour.fail) throw new Error("This backend fails on purpose.");
        return allowed.has(`${caller.id}/${key}`);
      },
    },
  },
);
