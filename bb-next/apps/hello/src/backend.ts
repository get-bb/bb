/**
 * Hello's backend: who is calling, one greeting and one counter kept in the app's data
 * directory, the counter published live, and a raw route `/echo`.
 */
import { AppError, publish, serve } from "@bb-next/app-kit";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { helloApi } from "./api.ts";

const file = join(process.env["BB_DATA_DIR"] ?? ".", "hello.json");
const state: { greeting: string; count: number } = (() => {
  try {
    return { greeting: "Hello", count: 0, ...JSON.parse(readFileSync(file, "utf8")) };
  } catch {
    return { greeting: "Hello", count: 0 };
  }
})();
const save = () => writeFileSync(file, JSON.stringify(state));

/** Every call this backend has received, so a test can see that one never arrived. */
const calls = { whoami: 0, greeting: 0, greet: 0, count: 0, increment: 0, "internal.stats": 0 };
/** Raw connections (ticks responses and sockets) open now, and closed so far. */
const raw = { open: 0, closed: 0 };
const opened = (onClose: (done: () => void) => void) => {
  raw.open++;
  onClose(() => {
    raw.open--;
    raw.closed++;
  });
};

serve(
  helloApi,
  {
    whoami: (_, caller) => {
      calls.whoami++;
      return { name: caller.name, role: caller.role };
    },
    greeting: () => {
      calls.greeting++;
      return { greeting: state.greeting };
    },
    greet: ({ greeting }) => {
      calls.greet++;
      if (greeting.toLowerCase().includes("shut up")) {
        throw new AppError("TooRude", "That greeting is too rude.");
      }
      state.greeting = greeting;
      save();
      return { greeting };
    },
    count: () => {
      calls.count++;
      return { value: state.count };
    },
    increment: async () => {
      calls.increment++;
      state.count++;
      save();
      await publish(helloApi, "counter", undefined, { type: "count", value: state.count });
      return { value: state.count };
    },
    "internal.stats": () => {
      calls["internal.stats"]++;
      return { pid: process.pid, calls, raw };
    },
  },
  {
    raw: {
      "/echo": {
        http: async (request, response, caller, path) => {
          if (path === "/ticks" && request.method === "GET") {
            response.writeHead(200, {
              "content-type": "text/event-stream",
              "cache-control": "no-store",
            });
            let tick = 0;
            const send = () => response.write(`data: ${JSON.stringify({ tick: ++tick })}\n\n`);
            send();
            const timer = setInterval(send, 1000);
            opened((done) =>
              response.on("close", () => {
                clearInterval(timer);
                done();
              }),
            );
            return;
          }
          if (path === "/request") {
            const chunks: Buffer[] = [];
            for await (const chunk of request) chunks.push(chunk as Buffer);
            const url = new URL(request.url ?? "/", "http://backend");
            response.writeHead(200, { "content-type": "application/json", "x-hello": "yes" });
            response.end(
              JSON.stringify({
                method: request.method,
                path: url.pathname,
                query: url.search,
                headers: request.headers,
                body: Buffer.concat(chunks).toString("utf8"),
                caller: caller.name,
              }),
            );
            return;
          }
          response.writeHead(404, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: { name: "NotFound", message: "Nothing here." } }));
        },
        websocket: (socket) => {
          opened((done) => socket.on("close", done));
          socket.on("message", (data, binary) => socket.send(data, { binary }));
        },
      },
    },
  },
);
