/**
 * The client fixture's backend: calls the servant through the platform with app-kit's `call`,
 * follows its `jobs` topic with `follow`, and says what it got (backend-calls.test.ts).
 */
import { request } from "node:http";
import {
  appToken,
  BbError,
  call,
  follow,
  onBackend,
  serve,
  type BackendState,
} from "@bb-box/app-kit";
import { servantApi } from "../servant/api.ts";
import { clientApi } from "./api.ts";

const failed = (error: unknown) =>
  error instanceof BbError
    ? {
        error: {
          name: error.name,
          message: error.message,
          status: error.status,
        },
      }
    : { error: { name: "Thrown", message: String(error), status: 0 } };

const heard = {
  events: [] as Array<{ type: string; n: number }>,
  gone: 0,
  states: [] as string[],
};
let watching = false;

/** The call `slowStart` began: the rest of its body, and its answer. */
let slow:
  | {
      readonly end: () => void;
      readonly answer: Promise<{
        status: number;
        name: string;
        message: string;
      }>;
    }
  | undefined;

/** A raw request to the platform with this backend's token, answered with its status and name. */
const raw = (path: string, headers: Record<string, string>, body: string) =>
  new Promise<{ status: number; name: string }>((resolve, reject) => {
    const url = new URL(process.env["BB_PLATFORM_URL"]!);
    const sent = request(
      {
        host: "127.0.0.1",
        port: Number(url.port),
        method: "POST",
        path,
        headers: {
          authorization: `Bearer ${appToken()}`,
          "content-type": "application/json",
          ...headers,
        },
      },
      (response) => {
        let text = "";
        response.on("data", (chunk) => (text += chunk));
        response.on("end", () => {
          let name = "";
          try {
            name = JSON.parse(text).error?.name ?? "";
          } catch {
            // Not JSON.
          }
          resolve({ status: response.statusCode!, name });
        });
      },
    );
    sent.on("error", reject);
    sent.end(body);
  });

serve(clientApi, {
  token: () => ({ token: appToken() }),
  bounce: async ({ depth }) => {
    try {
      return await call(servantApi, "bounce", { depth: depth + 1 });
    } catch (error) {
      return {
        depth,
        ended: error instanceof BbError ? error.name : String(error),
      };
    }
  },
  slowStart: async ({ member }) => {
    const url = new URL(process.env["BB_PLATFORM_URL"]!);
    const ws = process.env["BB_WORKSPACE"]!;
    let answer!: (value: {
      status: number;
      name: string;
      message: string;
    }) => void;
    const answered = new Promise<{
      status: number;
      name: string;
      message: string;
    }>((resolve) => (answer = resolve));
    const sent = request(
      {
        host: "127.0.0.1",
        port: Number(url.port),
        method: "POST",
        path: `/api/w/${ws}/test.bb.servant/whoami`,
        headers: {
          authorization: `Bearer ${appToken()}`,
          "bb-member": member,
          "content-type": "application/json",
          "content-length": "2",
        },
      },
      (response) => {
        let text = "";
        response.on("data", (chunk) => (text += chunk));
        response.on("end", () => {
          const error = JSON.parse(text).error ?? {};
          answer({
            status: response.statusCode!,
            name: error.name ?? "",
            message: error.message ?? "",
          });
        });
      },
    );
    sent.on("error", (error) =>
      answer({ status: 0, name: "Thrown", message: String(error) }),
    );
    // The head and the first byte are written, and the platform has them, before this answers.
    await new Promise<void>((resolve) => sent.write("{", () => resolve()));
    await new Promise((resolve) => setTimeout(resolve, 200));
    slow = { end: () => sent.end("}"), answer: answered };
    return {};
  },
  slowEnd: async () => {
    slow!.end();
    return await slow!.answer;
  },
  relay: async ({ op, input, as, member }, caller) => {
    try {
      const output = await call(
        servantApi,
        op as never,
        input as never,
        as === "caller"
          ? { member: caller.id }
          : as === "member"
            ? { member: member! }
            : {},
      );
      return { output: JSON.stringify(output) };
    } catch (error) {
      return failed(error);
    }
  },
  cost: async ({ n }) => {
    const times: number[] = [];
    for (let i = 0; i < n; i++) {
      const started = performance.now();
      await call(servantApi, "whoami", {});
      times.push(performance.now() - started);
    }
    times.sort((a, b) => a - b);
    return {
      median: times[Math.floor(n / 2)]!,
      p95: times[Math.floor(n * 0.95)]!,
    };
  },
  together: async ({ n, ms }) => {
    const results = await Promise.allSettled(
      Array.from({ length: n }, () => call(servantApi, "wait", { ms })),
    );
    return {
      peak: Math.max(
        0,
        ...results.map((result) =>
          result.status === "fulfilled" ? result.value.peak : 0,
        ),
      ),
      failed: results.filter((result) => result.status === "rejected").length,
    };
  },
  follow: async ({ topic, key }) => {
    try {
      if (!watching) {
        watching = true;
        onBackend(servantApi.name, (state: BackendState) =>
          heard.states.push(state),
        );
      }
      await follow(
        servantApi,
        topic as "jobs",
        key,
        (event) => heard.events.push(event as { type: string; n: number }),
        { onGone: () => heard.gone++ },
      );
      return {};
    } catch (error) {
      return failed(error);
    }
  },
  heard: () => heard,
  probe: async ({ what, member }) => {
    const ws = process.env["BB_WORKSPACE"]!;
    const port = new URL(process.env["BB_PLATFORM_URL"]!).port;
    const whoami = `/api/w/${ws}/test.bb.servant/whoami`;
    if (what === "host")
      return raw(whoami, { host: `localhost:${port}` }, "{}");
    if (what === "forwarded")
      return raw(whoami, { "x-forwarded-for": "198.51.100.1" }, "{}");
    if (what === "call-member")
      return raw(whoami, { "bb-member": member ?? "" }, "{}");
    if (what === "events-member")
      return raw(`/api/w/${ws}/events`, { "bb-member": member ?? "" }, "");
    if (what === "subscribe-member") {
      return raw(
        `/api/w/${ws}/subscribe`,
        { "bb-member": member ?? "", "content-type": "application/json" },
        JSON.stringify({ connection: "c_none", topic: "test.bb.servant/news" }),
      );
    }
    return { status: 0, name: "Unknown probe" };
  },
});
