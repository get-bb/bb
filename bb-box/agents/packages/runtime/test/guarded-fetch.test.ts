import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BlockedAddressError,
  guardedFetch,
  type ResolvedAddress,
} from "../src/guarded-fetch.ts";

// A server on this machine's loopback, standing in for every backend the platform keeps there.
let server: Server;
let port: number;
let reached = 0;
beforeAll(async () => {
  server = createServer((_request, response) => {
    reached += 1;
    response.end("inside");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

/** Names of the test's own, so nothing asks public DNS. */
const names: Record<string, ResolvedAddress[]> = {
  // As `127.0.0.1.nip.io` or `localtest.me` resolve: a public name for loopback.
  "loopback.example.com": [{ address: "127.0.0.1", family: 4 }],
  "mapped.example.com": [{ address: "::ffff:127.0.0.1", family: 6 }],
  "metadata.example.com": [{ address: "169.254.169.254", family: 4 }],
  // One public answer does not make up for a private one beside it.
  "both.example.com": [
    { address: "93.184.215.14", family: 4 },
    { address: "127.0.0.1", family: 4 },
  ],
};
const lookup = async (hostname: string) => names[hostname] ?? [];

describe("guardedFetch: where it connects", () => {
  it("refuses a public name that resolves to this machine or a private network, with the runtime's own fetch", async () => {
    const guarded = guardedFetch(fetch, false, { allowHttp: true, lookup });
    // Reachable as such: the server is there.
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe(
      "inside",
    );
    const before = reached;
    for (const name of Object.keys(names)) {
      await expect(
        guarded(`http://${name}:${port}/bb/health`),
        name,
      ).rejects.toThrow(BlockedAddressError);
    }
    expect(reached).toBe(before);
  });

  it("checks where a redirect goes the same way", async () => {
    const seen: string[] = [];
    // A public page that redirects to a public name for loopback; the second hop is a real one.
    const inner = (input: string | URL, init?: RequestInit) => {
      seen.push(String(input));
      return new URL(String(input)).hostname === "public.example.com"
        ? Promise.resolve(
            new Response(null, {
              status: 302,
              headers: { location: `http://loopback.example.com:${port}/` },
            }),
          )
        : fetch(input, init);
    };
    const before = reached;
    const guarded = guardedFetch(inner, false, { allowHttp: true, lookup });
    await expect(guarded("https://public.example.com/go")).rejects.toThrow(
      BlockedAddressError,
    );
    expect(seen).toEqual([
      "https://public.example.com/go",
      `http://loopback.example.com:${port}/`,
    ]);
    expect(reached).toBe(before);
  });

  it("still refuses a private address written as such before anything is sent", async () => {
    const seen: string[] = [];
    const guarded = guardedFetch(
      async (input) => {
        seen.push(String(input));
        return new Response("no");
      },
      false,
      { allowHttp: true, lookup },
    );
    for (const address of [
      `http://127.0.0.1:${port}/`,
      "http://[::1]/",
      "http://10.0.0.4/",
    ]) {
      await expect(guarded(address)).rejects.toThrow(BlockedAddressError);
    }
    expect(seen).toEqual([]);
  });
});
