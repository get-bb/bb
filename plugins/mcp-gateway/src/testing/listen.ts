import { serve } from "@hono/node-server";
import type { AddressInfo } from "node:net";

export interface Listener {
  origin: string;
  handle(handler: typeof fetch): void;
  close(): Promise<void>;
}

export async function listen(): Promise<Listener> {
  let handler: typeof fetch = async () =>
    new Response("not ready", { status: 503 });
  const server = serve({
    fetch: (request) => handler(request),
    port: 0,
    hostname: "127.0.0.1",
  });
  await new Promise((resolve) => server.once("listening", resolve));
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("the test server has no port");
  const { port }: AddressInfo = address;
  return {
    origin: `http://127.0.0.1:${port}`,
    handle(next) {
      handler = next;
    },
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      }),
  };
}
