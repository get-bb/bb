/** Test helpers for event connections and raw requests, read with Node's own http. */
import {
  request as httpRequest,
  type ClientRequest,
  type IncomingMessage,
} from "node:http";

export interface Events {
  readonly connection: string;
  /** Every `data:` message so far, parsed. */
  readonly messages: Array<Record<string, any>>;
  /** How many `: ping` keep-alives have arrived. */
  readonly pings: () => number;
  readonly ended: () => boolean;
  readonly waitFor: (
    check: (messages: Array<Record<string, any>>) => boolean,
    ms?: number,
  ) => Promise<void>;
  readonly whenEnded: Promise<void>;
  readonly response: IncomingMessage;
  readonly close: () => void;
}

/** Opens `POST /api/w/<ws>/events` and collects what arrives. */
export const openEvents = (
  port: number,
  ws: string,
  token: string | undefined,
) =>
  new Promise<Events | { status: number; body: any }>((resolve, reject) => {
    const request: ClientRequest = httpRequest({
      host: "127.0.0.1",
      port,
      method: "POST",
      path: `/api/w/${ws}/events`,
      headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
    });
    request.on("error", reject);
    request.on("response", (response) => {
      if (response.statusCode !== 200) {
        let text = "";
        response.on("data", (chunk) => (text += chunk));
        response.on("end", () =>
          resolve({ status: response.statusCode!, body: JSON.parse(text) }),
        );
        return;
      }
      const messages: Array<Record<string, any>> = [];
      let pings = 0;
      let ended = false;
      let buffered = "";
      const listeners = new Set<() => void>();
      let finish!: () => void;
      const whenEnded = new Promise<void>((done) => (finish = done));
      const end = () => {
        ended = true;
        finish();
        for (const listener of listeners) listener();
      };
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        buffered += chunk;
        let at: number;
        while ((at = buffered.indexOf("\n\n")) >= 0) {
          const frame = buffered.slice(0, at);
          buffered = buffered.slice(at + 2);
          if (frame.startsWith(":")) pings++;
          else messages.push(JSON.parse(frame.slice("data: ".length)));
        }
        if (messages[0]?.["type"] === "open" && !opened) {
          opened = true;
          resolve(events);
        }
        for (const listener of listeners) listener();
      });
      response.on("end", end);
      response.on("close", end);
      response.on("error", end);
      let opened = false;
      const events: Events = {
        get connection() {
          return messages[0]!["connection"] as string;
        },
        messages,
        pings: () => pings,
        ended: () => ended,
        whenEnded,
        response,
        close: () => request.destroy(),
        waitFor: (check, ms = 5000) =>
          new Promise<void>((done, fail) => {
            const test = () => {
              if (!check(messages)) return false;
              listeners.delete(test);
              clearTimeout(timer);
              done();
              return true;
            };
            const timer = setTimeout(() => {
              listeners.delete(test);
              fail(
                new Error(
                  `Timed out; messages: ${JSON.stringify(messages).slice(0, 2000)}`,
                ),
              );
            }, ms);
            if (!test()) listeners.add(test);
          }),
      };
    });
    request.end();
  });

export const isOpen = (value: Events | { status: number }): value is Events =>
  "messages" in value;
