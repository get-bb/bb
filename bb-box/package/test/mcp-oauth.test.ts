/**
 * Sign-in for MCP clients through the installed package (docs/protocol/2-calls.md, "Signing in
 * an MCP client"): what a client finds, registers, is sent to and turns in, as plain HTTP, and the
 * person's page served by the package's shell. Proves the routes, the page and the tables are in
 * the package; the rules are platform/test/mcp-oauth.test.ts.
 */
import { afterAll, expect, test } from "vitest";
import {
  answer,
  askId,
  authorize,
  authorizeUrl,
  exchange,
  mcp,
  refresh,
  register,
  send,
} from "../../platform/test/oauth.ts";
import { cleanUp, packageDir, withTwo } from "../../platform/test/platform.ts";

if (packageDir === undefined)
  throw new Error("Run these with pnpm check:package.");

afterAll(cleanUp);

test("the installed package signs an MCP client in: discovery, registration, the person's page, tokens, /mcp, refresh", async () => {
  const { platform, ada, workspace } = await withTwo();
  const refused = await mcp(platform, undefined, "tools/list");
  expect(refused.status).toBe(401);
  const metadataAt = /resource_metadata="([^"]+)"/.exec(
    refused.response.headers.get("www-authenticate") ?? "",
  )?.[1];
  expect(metadataAt).toBe(
    `${platform.url}/.well-known/oauth-protected-resource/mcp`,
  );
  const resource = await send(metadataAt!);
  expect(resource.body.resource).toBe(`${platform.url}/mcp`);
  const server = await send(
    `${resource.body.authorization_servers[0]}/.well-known/oauth-authorization-server`,
  );
  expect(server.body.registration_endpoint).toBe(
    `${platform.url}/oauth/register`,
  );

  const clientId = await register(platform, ["http://127.0.0.1/callback"]);
  const { url, asked } = authorizeUrl(
    platform,
    clientId,
    "http://127.0.0.1:43210/callback",
  );
  const page = await authorize(url);
  // The shell's page, from the package.
  const html = await fetch(page, { headers: { accept: "text/html" } });
  expect(html.status).toBe(200);
  expect(await html.text()).toContain('<div id="root">');
  expect(
    (await ada.call("GET", `/shell/approvals/${askId(page)}`)).body.client,
  ).toEqual({ name: "Test client" });
  const back = new URL(await answer(ada, page));
  const made = await exchange(platform, asked, back.searchParams.get("code")!);
  expect(made.status).toBe(200);

  const listed = await mcp(platform, made.body.access_token, "tools/list");
  expect(listed.status).toBe(200);
  expect(
    listed.body.result.tools.map((tool: { name: string }) => tool.name),
  ).toEqual(["list_apis", "describe_api", "call_operation"]);
  // On /mcp only.
  const api = await send(`${platform.url}/api/w/${workspace}/apis`, {
    headers: { authorization: `Bearer ${made.body.access_token}` },
  });
  expect(api.status).toBe(401);

  const next = await refresh(platform, clientId, made.body.refresh_token);
  expect(next.status).toBe(200);
  expect(
    (await mcp(platform, next.body.access_token, "tools/list")).status,
  ).toBe(200);
  const clients = (await ada.call("GET", "/shell/clients")).body.clients;
  expect(clients).toHaveLength(1);
  expect(
    (await ada.call("DELETE", `/shell/clients/${clients[0].id}`)).status,
  ).toBe(200);
  expect(
    (await mcp(platform, next.body.access_token, "tools/list")).status,
  ).toBe(401);
});
