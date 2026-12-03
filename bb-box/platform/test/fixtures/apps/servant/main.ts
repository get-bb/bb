/**
 * The servant fixture's backend: says who called (`whoami`, `people`, `admin`), holds a call as
 * long as asked (`wait`), publishes on `jobs/<key>` (`poke`), and ends itself (`exit`), so the
 * platform starts it again.
 */
import { type AppCaller, type Caller, publish, serve } from "@bb-box/app-kit";
import { servantApi } from "./api.ts";

const seen = (caller: Caller | AppCaller) =>
  caller.id === undefined
    ? { app: caller.app, via: caller.via }
    : { id: caller.id, name: caller.name, role: caller.role, app: caller.app, via: caller.via };
let pokes = 0;

serve(
  servantApi,
  {
    whoami: (_, caller) => seen(caller),
    wait: async ({ ms }) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      return {};
    },
    poke: async ({ key }) => {
      await publish(servantApi, "jobs", key, { type: "poked", n: ++pokes });
      return {};
    },
    exit: () => {
      setTimeout(() => process.exit(1), 50);
      return {};
    },
    people: (_, caller) => seen(caller),
    admin: (_, caller) => seen(caller),
    secret: () => ({}),
  },
  {
    maySubscribe: {
      // Only the app the key names, as itself: as Machines answers for its `jobs`.
      jobs: (key, caller) => caller.id === undefined && key.startsWith(`${caller.app}.`),
    },
  },
);
