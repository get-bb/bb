import { describe, expect, it } from "vitest";
import { sayClientAddress, trustedProxies, unshared } from "../src/behind-proxy.ts";

describe("who a request is from", () => {
  const trusted = trustedProxies("127.0.0.1, ::1");

  it("is the proxy's word when the connection is from a proxy this server was told of", () => {
    const headers = new Headers({ "x-forwarded-for": "203.0.113.9" });
    sayClientAddress(headers, "::ffff:127.0.0.1", trusted);
    expect(headers.get("x-forwarded-for")).toBe("203.0.113.9");
    const bare = new Headers();
    sayClientAddress(bare, "::1", trusted);
    expect(bare.get("x-forwarded-for")).toBe("::1");
  });

  it("is where the connection came from when it is not, whatever the request claims", () => {
    const headers = new Headers({
      "x-forwarded-for": "10.0.0.1",
      "cf-connecting-ip": "10.0.0.2",
      "x-real-ip": "10.0.0.3",
      forwarded: "for=10.0.0.4",
    });
    sayClientAddress(headers, "198.51.100.7", trusted);
    expect(headers.get("x-forwarded-for")).toBe("198.51.100.7");
    expect(headers.get("cf-connecting-ip")).toBeNull();
    expect(headers.get("x-real-ip")).toBeNull();
    expect(headers.get("forwarded")).toBeNull();
    // With no proxy named, loopback is a client like any other.
    const local = new Headers({ "x-forwarded-for": "10.0.0.1" });
    sayClientAddress(local, "127.0.0.1", trustedProxies(undefined));
    expect(local.get("x-forwarded-for")).toBe("127.0.0.1");
  });
});

describe("what a shared cache may keep of the API", () => {
  it("is nothing: an answer that says nothing, or would let one keep it, is no-store", () => {
    expect(unshared(null)).toBe("no-store");
    expect(unshared("no-cache")).toBe("no-store");
    expect(unshared("public, max-age=60")).toBe("no-store");
    expect(unshared("max-age=60")).toBe("no-store");
  });

  it("leaves an answer that is already private to its reader", () => {
    expect(unshared("private, max-age=300")).toBe("private, max-age=300");
    expect(unshared("no-store")).toBe("no-store");
  });
});
