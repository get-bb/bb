/**
 * The comment lines after the last event of a burst (src/live/hub.ts, `trailersMs`) when their
 * timer runs late, as on a busy machine: each still goes out, and no timer is given a negative
 * delay (Node warns `TimeoutNegativeWarning` for one, in every server's log). The timers are
 * real, so that Node would warn; the clock is the test's, so the lateness is exact.
 */
import { Effect } from "effect";
import { EventEmitter } from "node:events";
import type { ServerResponse } from "node:http";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Hub, trailersMs } from "../src/live/hub.ts";

const warnings: string[] = [];
const onWarning = (warning: Error) =>
  warnings.push(`${warning.name}: ${warning.message}`);
beforeEach(() => {
  warnings.length = 0;
  process.on("warning", onWarning);
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  process.off("warning", onWarning);
  vi.useRealTimers();
});

test("a trailer whose timer runs late goes out, and so do the rest, with no negative delay", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const hub = yield* Hub;
      yield* Effect.promise(async () => {
        const written: string[] = [];
        let wrote = () => undefined as void;
        const response = Object.assign(new EventEmitter(), {
          destroyed: false,
          writableLength: 0,
          socket: { setNoDelay: () => undefined },
          writeHead: () => response,
          flushHeaders: () => undefined,
          write: (text: string) => {
            written.push(text);
            wrote();
            return true;
          },
          end: () => undefined,
          destroy: () => undefined,
        });
        const connection = hub.open(
          response as unknown as ServerResponse,
          { memberId: "m", sessionId: "s", appId: "a" },
          {},
        );
        hub.subscribe(connection, "api/x");
        const trailers = () =>
          written.filter((text) => text === ":\n\n").length;
        const allOut = new Promise<void>((resolve) => {
          wrote = () => {
            if (trailers() === trailersMs.length) resolve();
          };
        });
        hub.publish("api/x", { type: "m" });
        // The first trailer's timer (10 ms) runs when 567 ms have passed: past the second
        // mark (100) and the third (500).
        vi.setSystemTime(Date.now() + 567);
        await allOut;
        expect(written.slice(-trailersMs.length)).toEqual(
          trailersMs.map(() => ":\n\n"),
        );
        expect(warnings).toEqual([]);
        connection.close();
      });
    }).pipe(Effect.provide(Hub.layer), Effect.scoped),
  ));
