/**
 * A backend that keeps asking the platform for things (a publish, the members, a call of its
 * own API, a revoke) every 20 ms once it is routed (its first publish, held until then, is
 * answered), and goes on for 300 ms after it is told to stop, as an app
 * finishing its work does. What fails is said, unless it is app-kit's `PlatformStopping`, which
 * is counted; the counts are said as it ends.
 */
import {
  call,
  members,
  PlatformStopping,
  publish,
  revoke,
  serve,
} from "@bb-box/app-kit";
import { tellerApi } from "./api.ts";

serve(tellerApi, { ping: () => ({}) });

const asks = {
  publish: () =>
    publish(tellerApi, "ticks", undefined, { type: "tick", n: n++ }),
  members: () => members(),
  call: () => call(tellerApi, "ping", {}),
  revoke: () => revoke(tellerApi, "ticks", undefined),
};
let n = 0;
const stoppingAnswers: Record<string, number> = {
  publish: 0,
  members: 0,
  call: 0,
  revoke: 0,
};
const tick = () => {
  for (const [name, ask] of Object.entries(asks)) {
    ask().catch((error: unknown) => {
      if (error instanceof PlatformStopping) stoppingAnswers[name]!++;
      else console.log(`teller: ${name} failed: ${String(error)}`);
    });
  }
};
let timer: NodeJS.Timeout | undefined;
asks.publish().then(
  () => {
    console.log("teller: ticking");
    timer = setInterval(tick, 20);
  },
  (error: unknown) =>
    console.log(`teller: the first publish failed: ${String(error)}`),
);

process.on("SIGTERM", () => {
  setTimeout(() => {
    clearInterval(timer);
    // What is still in flight is answered, or not, within a moment.
    setTimeout(() => {
      console.log(
        `teller: told the platform is stopping ${JSON.stringify(stoppingAnswers)}`,
      );
      process.exit(0);
    }, 100);
  }, 300);
});
