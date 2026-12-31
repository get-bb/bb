import { expect, it, vi } from "vitest";
import { connector, approval, chatGPT } from "./connector";

const url = "https://test.getbb.app/mcp";
const redirect = "https://chatgpt.com/connector_platform_oauth_redirect";
const auth = {
  type: "OAUTH",
  authorization_url: "https://getbb.app/oauth/authorize",
  token_url: "https://getbb.app/oauth/token",
  authorization_server_base: "https://getbb.app",
  resource: url,
  pkce_required: true,
  pkce_methods: ["S256"],
  scopes_supported: ["bb"],
  default_scopes: ["bb"],
  client_id_metadata_document_supported: true,
};
const params = {
  client_id: chatGPT,
  resource: url,
  response_type: "code",
  redirect_uri: redirect,
  code_challenge: "a".repeat(43),
  code_challenge_method: "S256",
  state: "opaque",
};
const destination = auth.authorization_url + "?" + new URLSearchParams(params);
const existing = {
  scope: "USER",
  connector_id: "connector_bb",
  release: { display_name: "bb", description: "Control bb at " + url },
};
const link = {
  connector_name: "bb",
  auth_status: "ACTIVE",
  auth_type: "OAUTH",
  actions: ["read", "run", "search"],
  scopes: ["bb"],
};
const registered = { connector: { id: "connector_bb" } };
const discovered = { oauth_config: { ...auth, unrecognized: "omit" } };
const plugins = { plugins: [], pagination: {} };
const ready = { redirect_url: destination };
function fixture(...responses: unknown[]) {
  const raw = vi.fn(async (_path: string, _post?: object) => {
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return Response.json(next);
  });
  const verify = vi.fn(async () => {});
  const client = connector(raw);
  return { raw, verify, client, start: () => client.start(url, verify) };
}

it("discovers OAuth, registers once and requests the bb approval URL directly", async () => {
  const f = fixture(plugins, discovered, registered, ready);
  expect(await f.start()).toEqual({
    step: "approve",
    authorizationUrl: destination,
  });
  expect(f.verify).toHaveBeenCalledTimes(2);
  expect(f.raw.mock.calls).toEqual([
    ["ps/plugins/list?scope=USER&limit=200", undefined],
    ["aip/connectors/mcp/oauth_config", { mcp_url: url }],
    [
      "aip/connectors/mcp",
      {
        mcp_url: url,
        name: "bb",
        description: existing.release.description,
        logo_url: null,
        auth_request: {
          supported_auth: [auth],
          use_cimd: true,
          default_scopes: ["bb"],
        },
      },
    ],
    [
      "aip/connectors/links/oauth",
      {
        connector_id: "connector_bb",
        name: "bb",
        action_names: ["search", "read", "run"],
        requested_scopes: ["bb"],
        callback_url: redirect,
        post_auth_url: "https://chatgpt.com/plugins",
        install_attempt_id: expect.any(String),
      },
    ],
  ]);
});
it("resumes the bb plugin for this server instead of registering it twice", async () => {
  const f = fixture({ plugins: [existing], pagination: {} }, ready);
  expect(await f.start()).toEqual({
    step: "approve",
    authorizationUrl: destination,
  });
  expect(f.raw).toHaveBeenCalledTimes(2);
  expect(f.raw.mock.calls[1][0]).toBe("aip/connectors/links/oauth");
});
it("will not silently duplicate a similarly named plugin, incomplete catalog or uncertain creation", async () => {
  for (const response of [
    {
      plugins: [
        { ...existing, release: { display_name: "bb", description: "other" } },
      ],
      pagination: {},
    },
    { plugins: [existing, existing], pagination: {} },
    { plugins: [], pagination: { next_page_token: "more" } },
    new Error("private"),
    {},
  ]) {
    const f = fixture(response);
    expect(await f.start()).toEqual({ step: "review" });
    expect(f.raw).toHaveBeenCalledOnce();
  }
  for (const response of [
    new Error("private"),
    {},
    { connector: { id: "unsafe/../../id" } },
  ]) {
    const f = fixture(plugins, discovered, response);
    expect(await f.start()).toEqual({ step: "review" });
    expect(f.raw).toHaveBeenCalledTimes(3);
  }
});
it("checks the owner and room before each write and never retries a failed handoff", async () => {
  const f = fixture(plugins, discovered, registered);
  f.verify
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("changed"));
  await expect(f.start()).rejects.toThrow("changed");
  expect(f.raw).toHaveBeenCalledTimes(3);
  const failed = fixture(plugins, discovered, registered, new Error("private"));
  expect(await failed.start()).toEqual({ step: "review" });
  expect(failed.raw).toHaveBeenCalledTimes(4);
});
it("does not send a creation request on unsupported, untrusted or mismatched discovery", async () => {
  for (const change of [
    { resource: "https://other.getbb.app/mcp" },
    { authorization_url: "https://example.org/oauth" },
    { pkce_required: false },
    { type: "NONE" },
    { client_id_metadata_document_supported: false },
    { default_scopes: ["other"] },
    { pkce_methods: ["plain"] },
  ]) {
    const f = fixture(plugins, { oauth_config: { ...auth, ...change } });
    expect(await f.start()).toEqual({ step: "manual" });
    expect(f.raw).toHaveBeenCalledTimes(2);
  }
});
it("rejects wrong, redirected, ambiguous or incomplete approval URLs", () => {
  const invalid: Record<string, string>[] = [
    { resource: url + "2" },
    { client_id: "https://example.org" },
    { redirect_uri: redirect + "?next=evil" },
    { response_type: "token" },
    { scope: "other" },
    { code_challenge_method: "plain" },
    { state: "" },
  ];
  for (const change of invalid) {
    expect(() =>
      approval(
        auth.authorization_url +
          "?" +
          new URLSearchParams({ ...params, ...change }),
        url,
      ),
    ).toThrow();
  }
  for (const bad of [
    destination + "&resource=extra",
    destination + "#fragment",
    destination.replace("getbb.app", "getbb.app.example"),
    destination.replace("https:", "http:"),
    destination.replace("getbb.app", "name@getbb.app"),
  ])
    expect(() => approval(bad, url)).toThrow();
});
it("requires an active bb OAuth link with all three tools on this login", async () => {
  for (const change of [
    { auth_status: "REAUTH_REQUIRED" },
    { connector_name: "other" },
    { actions: ["search"] },
    { auth_type: "NONE" },
    { scopes: ["other"] },
  ]) {
    const f = fixture({ links: [{ ...link, ...change }] });
    expect(await f.client.linked()).toBe(false);
  }
  const f = fixture({ links: [link] });
  expect(await f.client.linked()).toBe(true);
  expect(f.raw).toHaveBeenCalledWith("aip/connectors/links/list_accessible", {
    principals: [],
    link_refresh_strategy: "BLOCKING",
  });
});
