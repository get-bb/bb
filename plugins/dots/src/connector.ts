import { randomUUID } from "node:crypto";
import { z } from "zod";

export const chatGPT = "https://chatgpt.com/oauth/client.json";
const callback = "https://chatgpt.com/connector_platform_oauth_redirect";
const authorize = "https://getbb.app/oauth/authorize";
const tools = ["search", "read", "run"];
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/);
const config = z.object({
  type: z.literal("OAUTH"),
  authorization_url: z.literal(authorize),
  token_url: z.literal("https://getbb.app/oauth/token"),
  authorization_server_base: z.literal("https://getbb.app"),
  resource: z.url(),
  pkce_required: z.literal(true),
  pkce_methods: z.array(z.string()).refine((values) => values.includes("S256")),
  client_id_metadata_document_supported: z.literal(true),
  scopes_supported: z
    .array(z.string())
    .refine((values) => values.includes("bb")),
  default_scopes: z.tuple([z.literal("bb")]),
  token_endpoint_auth_methods_supported: z.array(z.string()).nullish(),
  authorization_response_iss_parameter_supported: z.boolean().nullish(),
});
const catalog = z.object({
  plugins: z.array(
    z.object({
      scope: z.string(),
      connector_id: z.string().nullish(),
      release: z
        .object({
          display_name: z.string().nullish(),
          description: z.string().nullish(),
        })
        .nullish(),
    }),
  ),
  pagination: z.object({ next_page_token: z.string().nullish() }),
});
const accessible = z.object({
  links: z.array(
    z.object({
      connector_name: z.string().nullish(),
      auth_status: z.string().nullish(),
      auth_type: z.string().nullish(),
      scopes: z.array(z.string()).nullish(),
      actions: z.array(z.string()).nullish(),
    }),
  ),
});

export function approval(value: string, resource: string) {
  const url = new URL(value);
  const q = url.searchParams;
  function field(name: string) {
    return q.getAll(name).length === 1 ? q.get(name) : null;
  }
  if (
    url.origin + url.pathname !== authorize ||
    url.username ||
    url.password ||
    url.hash ||
    field("client_id") !== chatGPT ||
    field("redirect_uri") !== callback ||
    field("resource") !== resource ||
    field("response_type") !== "code" ||
    field("code_challenge_method") !== "S256" ||
    !/^[a-zA-Z0-9_-]{43}$/u.test(field("code_challenge") ?? "") ||
    !field("state") ||
    (q.has("scope") && field("scope") !== "bb")
  )
    throw Error("Invalid bb approval destination");
  return url.href;
}

export type Handoff =
  | { step: "approve"; authorizationUrl: string }
  | { step: "manual" | "review" };

export function connector(
  raw: (path: string, post?: object) => Promise<Response>,
) {
  async function request<T>(schema: z.ZodType<T>, path: string, body?: object) {
    const response = await raw(path, body);
    return schema.parse(await response.json());
  }
  async function linked() {
    const { links } = await request(
      accessible,
      "aip/connectors/links/list_accessible",
      { principals: [], link_refresh_strategy: "BLOCKING" },
    );
    return links.some(
      (link) =>
        link.connector_name === "bb" &&
        link.auth_status === "ACTIVE" &&
        link.auth_type === "OAUTH" &&
        link.scopes?.includes("bb") &&
        tools.every((name) => link.actions?.includes(name)),
    );
  }
  async function start(
    url: string,
    verify: () => Promise<void>,
  ): Promise<Handoff> {
    const description = "Control bb at " + url;
    const list = await request(
      catalog,
      "ps/plugins/list?scope=USER&limit=200",
    ).catch(() => null);
    if (!list || list.pagination.next_page_token) return { step: "review" };
    const existing = list.plugins.filter(
      (p) =>
        p.scope === "USER" &&
        p.release?.display_name?.trim().toLowerCase() === "bb",
    );
    if (
      existing.length > 1 ||
      existing.some((p) => p.release?.description !== description)
    )
      return { step: "review" };
    let connectorId = existing[0]?.connector_id;
    if (!existing.length) {
      const discovery = await request(
        z.object({ oauth_config: config }),
        "aip/connectors/mcp/oauth_config",
        { mcp_url: url },
      ).catch(() => null);
      if (!discovery || discovery.oauth_config.resource !== url)
        return { step: "manual" };
      await verify();
      const created = await request(
        z.object({ connector: z.object({ id }) }),
        "aip/connectors/mcp",
        {
          name: "bb",
          description,
          mcp_url: url,
          logo_url: null,
          auth_request: {
            supported_auth: [discovery.oauth_config],
            use_cimd: true,
            default_scopes: ["bb"],
          },
        },
      ).catch(() => null);
      connectorId = created?.connector.id;
    }
    if (!id.safeParse(connectorId).success) return { step: "review" };
    await verify();
    try {
      const result = await request(
        z.object({ redirect_url: z.url() }),
        "aip/connectors/links/oauth",
        {
          connector_id: connectorId,
          name: "bb",
          action_names: tools,
          requested_scopes: ["bb"],
          callback_url: callback,
          post_auth_url: "https://chatgpt.com/plugins",
          install_attempt_id: randomUUID(),
        },
      );
      return {
        step: "approve",
        authorizationUrl: approval(result.redirect_url, url),
      };
    } catch {
      return { step: "review" };
    }
  }
  return { linked, start };
}
