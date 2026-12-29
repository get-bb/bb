import { createFakePluginHost } from "@get-bb/plugin/bb-only/testing";
import { describe, expect, it } from "vitest";
import { SignInError } from "./errors.js";
import { createOrigins } from "./origins.js";

const BASE = "/api/v1/plugins/bb--mcp-gateway/http";

function origins(input: {
  appUrl?: string;
  served?: (url: string) => Response;
  address?: string;
}) {
  const host = createFakePluginHost({
    pluginId: "bb--mcp-gateway",
    loopbackBaseUrl: "http://127.0.0.1:4000",
    ...(input.appUrl === undefined ? {} : { appUrl: input.appUrl }),
  });
  const fetched: string[] = [];
  return {
    fetched,
    origins: createOrigins(
      {
        pluginId: host.bb.pluginId,
        server: {
          appUrl: host.bb.server.experimental_appUrl,
          loopbackBaseUrl: host.bb.server.loopbackBaseUrl,
        },
        system: { config: () => host.bb.sdk.system.config() },
      },
      {
        resolve: async () => [input.address ?? "93.184.216.34"],
        fetch: async (resource) => {
          fetched.push(String(resource));
          return (
            input.served?.(String(resource)) ??
            new Response("no", { status: 404 })
          );
        },
      },
    ),
  };
}

async function refusal(run: Promise<unknown>): Promise<SignInError> {
  try {
    await run;
  } catch (error) {
    if (error instanceof SignInError) return error;
    throw error;
  }
  throw new Error("the origin was accepted");
}

describe("where a sign-in may come back to", () => {
  it("comes back to this machine unless bb has a public https address", async () => {
    expect(await origins({}).origins.pick(undefined)).toBe(
      "http://127.0.0.1:4000",
    );
    expect(
      await origins({ appUrl: "http://10.0.0.11:38886" }).origins.pick(
        undefined,
      ),
    ).toBe("http://127.0.0.1:4000");
    expect(
      await origins({ appUrl: "https://bb.example/" }).origins.pick(undefined),
    ).toBe("https://bb.example");
  });

  it("accepts bb's own addresses and this machine, and nothing else", async () => {
    const { origins: made } = origins({ appUrl: "https://bb.example" });
    expect(await made.pick("https://bb.example")).toBe("https://bb.example");
    expect(await made.pick("http://localhost:5173")).toBe(
      "http://localhost:5173",
    );
    expect(await made.pick("http://bb.localhost:4000")).toBe(
      "http://bb.localhost:4000",
    );
    expect(await made.pick("http://[::1]:4000")).toBe("http://[::1]:4000");
    expect(made.callbackUrl("https://bb.example")).toBe(
      `https://bb.example${BASE}/oauth/callback`,
    );
    for (const origin of [
      "https://evil.example",
      "https://bb.example.evil.example",
      "https://bb.example/elsewhere",
      "https://bb.example@evil.example",
      "javascript:alert(1)",
      "not an address",
    ]) {
      expect((await refusal(made.pick(origin))).code).toBe("bad_origin");
    }
  });

  it("refuses a plain http address that is not this machine, even if bb answers there", async () => {
    const { origins: made } = origins({ appUrl: "http://bb.lan:4000" });
    const refused = await refusal(made.pick("http://bb.lan:4000"));
    expect(refused.code).toBe("bad_origin");
    expect(refused.message).toContain("https");
    expect(refused.message).toContain("http://127.0.0.1:4000");

    const unknown = await refusal(made.pick("https://evil.example"));
    expect(unknown.code).toBe("bad_origin");
    expect(unknown.message).toContain("http://127.0.0.1:4000");
    expect(unknown.message).not.toContain("http://bb.lan:4000");
  });

  it("names its client document only when the outside world can read it", async () => {
    const url = `https://bb.example${BASE}/oauth/client.json`;
    const reachable = origins({
      appUrl: "https://bb.example",
      served: () =>
        Response.json(
          origins({ appUrl: "https://bb.example" }).origins.clientDocument(
            "https://bb.example",
          ),
        ),
    });
    expect(
      await reachable.origins.reachableClientDocument("https://bb.example"),
    ).toBe(url);
    await reachable.origins.reachableClientDocument("https://bb.example");
    expect(reachable.fetched).toEqual([url]);

    const gated = origins({
      appUrl: "https://bb.example",
      served: () => new Response("sign in first", { status: 401 }),
    });
    expect(
      await gated.origins.reachableClientDocument("https://bb.example"),
    ).toBeNull();

    const inside = origins({
      appUrl: "https://bb.example",
      address: "10.0.0.4",
    });
    expect(
      await inside.origins.reachableClientDocument("https://bb.example"),
    ).toBeNull();
    expect(inside.fetched).toEqual([]);
    expect(
      await origins({}).origins.reachableClientDocument(
        "http://127.0.0.1:4000",
      ),
    ).toBeNull();
  });

  it("describes bb as a public client with exactly one redirect address", () => {
    expect(origins({}).origins.clientDocument("https://bb.example")).toEqual({
      client_id: `https://bb.example${BASE}/oauth/client.json`,
      client_name: "bb",
      client_uri: "https://bb.example",
      redirect_uris: [`https://bb.example${BASE}/oauth/callback`],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      token_endpoint_auth_methods_supported: ["none"],
    });
  });

  it("names itself with a client address that meets the client document draft", () => {
    for (const origin of ["https://bb.example", "https://bb.example:8443"]) {
      const document = origins({}).origins.clientDocument(origin);
      const url = new URL(document.client_id);
      expect(url.href).toBe(document.client_id);
      expect(url.protocol).toBe("https:");
      expect(url.username + url.password).toBe("");
      expect(url.pathname).not.toBe("/");
      expect(url.pathname.split("/")).not.toContain(".");
      expect(url.pathname.split("/")).not.toContain("..");
      expect(url.search + url.hash).toBe("");
      expect(document).not.toHaveProperty("client_secret");
      expect(document.token_endpoint_auth_methods_supported).toContain(
        document.token_endpoint_auth_method,
      );
    }
  });
});
