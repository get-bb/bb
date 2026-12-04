/**
 * The servant fixture's backend: says who called (`whoami`, `people`, `admin`), holds a call as
 * long as asked, counting how many are held at once (`wait`), publishes on `jobs/<key>` (`poke`) and on `news` (`say`), and ends
 * itself (`exit`), so the platform starts it again.
 */
import {
  type AppCaller,
  BbError,
  type Caller,
  call,
  publish,
  serve,
} from "@bb-box/app-kit";
import { clientApi } from "../client/api.ts";
import { servantApi } from "./api.ts";

const seen = (caller: Caller | AppCaller) =>
  caller.id === undefined
    ? { app: caller.app, via: caller.via }
    : {
        id: caller.id,
        name: caller.name,
        role: caller.role,
        app: caller.app,
        via: caller.via,
      };
let pokes = 0;
let says = 0;
/** Calls to `wait` held now, and the most held at once. */
let holding = 0;
let peak = 0;

serve(
  servantApi,
  {
    whoami: (_, caller) => seen(caller),
    wait: async ({ ms }) => {
      if (ms === 30_000) console.log("servant: long call is held");
      peak = Math.max(peak, ++holding);
      try {
        await new Promise((resolve) => setTimeout(resolve, ms));
        return { peak };
      } finally {
        holding--;
      }
    },
    poke: async ({ key }) => ({
      position: await publish(servantApi, "jobs", key, {
        type: "poked",
        n: ++pokes,
      }),
    }),
    say: async () => {
      await publish(servantApi, "news", undefined, { type: "said", n: ++says });
      return {};
    },
    bounce: async ({ depth }) => {
      try {
        return await call(clientApi, "bounce", { depth: depth + 1 });
      } catch (error) {
        return {
          depth,
          ended: error instanceof BbError ? error.name : String(error),
        };
      }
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
      jobs: (key, caller) =>
        caller.id === undefined && key.startsWith(`${caller.app}.`),
    },
  },
);
